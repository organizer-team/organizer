import { DateTime, IANAZone } from 'luxon';
import type { Options, RRule as RRuleType } from 'rrule';
import { parseRule, type Rule } from './grammar.js';
import { anchor, FREQ, hasOccurrences, RRule, weekday, type Anchor } from './core.js';

/**
 * Events: time zones, recurrence and expansion (para-model f, ADR-023). The one zone code of the
 * project: the API computes an event's derived instants (`start_at`, `end_at`, `recurrence_end_at`)
 * and the calendar's occurrences with it, so one DST rule applies everywhere.
 *
 * - A timed event keeps its wall clock (`startLocal`, `endLocal`, `YYYY-MM-DDTHH:mm`) in its IANA zone;
 *   an all-day event has plain dates (`startDate`, `endDate`, end inclusive), the same for every viewer.
 * - A rule is expanded in floating local time (the wall clock read as if it were UTC, so rrule's
 *   arithmetic never sees a zone); each local start is then converted with the event's zone, and the
 *   local duration is kept (the end is the local start plus `endLocal - startLocal`, converted too).
 * - DST, pinned whatever luxon or rrule would do ("compatible", as Temporal): a local time in a
 *   spring-forward gap moves forward by the gap (02:30 → 03:30); an ambiguous one (fall-back overlap)
 *   takes the earlier instant.
 * - All-day instants are the dates at 00:00 UTC: `startsAt` = the first date, `endsAt` = the day after
 *   the last date (an exclusive end), so callers widen instant ranges by one day for them.
 * - Keys (f.3): the occurrence's original local start, `YYYY-MM-DDTHH:mm` (timed) or `YYYY-MM-DD`.
 * - UNTIL (f.1) is a local date-time for timed events (`YYYYMMDDTHHMMSS`, inclusive) and a date for
 *   all-day events; UNTIL before the start, the wrong UNTIL form or a rule without any date is an
 *   `InvalidSeriesError` (the API's 400 invalid_request).
 */

const MINUTE = 60_000;
const DAY = 86_400_000;

/** At most this many occurrences of one series in one expansion (else `RangeTooLargeError`). */
export const MAX_PER_SERIES = 1000;
/** At most this many occurrences in one request (`expandAll`). */
export const MAX_PER_REQUEST = 5000;
/** A safety stop while walking a rule through a (widened) window, before filtering. */
const MAX_WALK = 100_000;

/** The event fields the expansion reads (the API's names). */
export interface Series {
  allDay: boolean;
  /** Timed: the wall-clock start and end, `YYYY-MM-DDTHH:mm` (seconds `:ss` accepted). */
  startLocal: string | null;
  endLocal: string | null;
  /** All-day: the first and last date (inclusive), `YYYY-MM-DD`. */
  startDate: string | null;
  endDate: string | null;
  /** IANA zone (all-day events keep one too; it does not affect their dates). */
  timezone: string;
  /** The RRULE subset (para-model f.1), or null: a single event. */
  rrule: string | null;
  /** Per-occurrence exceptions (f.3), keyed by the original local start; ignored without a rule. */
  exceptions?: Exceptions | null;
}

/**
 * The fields an "only this event" override may change (f.3): `title`, `description`, and the time
 * fields of the event's kind (`startLocal` / `endLocal` timed, `startDate` / `endDate` all-day).
 */
export interface OverrideFields {
  title?: string;
  description?: string;
  startLocal?: string;
  endLocal?: string;
  startDate?: string;
  endDate?: string;
}

/** One exception: the occurrence is skipped, or some of its fields are overridden. */
export type ExceptionValue = { cancelled: true } | { fields: OverrideFields };

/** `events.exceptions`: original local start (`YYYY-MM-DDTHH:mm` or `YYYY-MM-DD`) → exception. */
export type Exceptions = Record<string, ExceptionValue>;

/** One occurrence of a series. */
export interface Occurrence {
  /** Original local start: `YYYY-MM-DDTHH:mm` (timed) or `YYYY-MM-DD` (all-day). */
  key: string;
  startsAt: Date;
  endsAt: Date;
  /** All-day only: its dates (inclusive). */
  startDate?: string;
  endDate?: string;
  /** True if an override applies to it (f.3); its `title` / `description` if overridden. */
  modified?: boolean;
  title?: string;
  description?: string;
}

/** The derived columns of an event (f.2). `recurrenceEndAt` null: the series never ends. */
export interface SeriesBounds {
  startAt: Date;
  endAt: Date;
  recurrenceEndAt: Date | null;
}

/** The range of an expansion: instants `[from, to)` for timed events, dates `[fromDate, toDate)` for all-day ones. */
export interface ExpandRange {
  from: Date;
  to: Date;
  fromDate: string;
  toDate: string;
}

export class InvalidSeriesError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSeriesError';
  }
}

export class RangeTooLargeError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'RangeTooLargeError';
  }
}

/** Zones checked so far (luxon's validity check builds an `Intl.DateTimeFormat` every time). */
const ZONES = new Map<string, IANAZone | null>();

function cachedZone(name: string): IANAZone | null {
  let z = ZONES.get(name);
  if (z === undefined) {
    z =
      typeof name === 'string' && name.length > 0 && IANAZone.isValidZone(name)
        ? IANAZone.create(name)
        : null;
    if (ZONES.size < 1000) ZONES.set(name, z);
  }
  return z;
}

/** True if `name` is an IANA zone the runtime knows (luxon, through `Intl`). */
export function isKnownZone(name: string): boolean {
  return cachedZone(name) !== null;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Floating milliseconds of a wall-clock time (read as if it were UTC); throws if not a real one. */
export function floating(local: string): number {
  const m = LOCAL.exec(local) ?? null;
  const d = m === null ? DATE_ONLY.exec(local) : null;
  if (m === null && d === null) throw new InvalidSeriesError(`not a local date-time: ${local}`);
  const p = (m ?? d)!;
  const dt = DateTime.fromObject(
    {
      year: Number(p[1]),
      month: Number(p[2]),
      day: Number(p[3]),
      hour: m ? Number(m[4]) : 0,
      minute: m ? Number(m[5]) : 0,
      second: m?.[6] !== undefined ? Number(m[6]) : 0,
    },
    { zone: 'utc' },
  );
  if (!dt.isValid) throw new InvalidSeriesError(`not a local date-time: ${local}`);
  return dt.toMillis();
}

/** `YYYY-MM-DDTHH:mm` of floating milliseconds. */
export const localKey = (ms: number): string => new Date(ms).toISOString().slice(0, 16);
/** `YYYY-MM-DD` of floating milliseconds. */
const dateKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function zoneOf(name: string): IANAZone {
  const z = cachedZone(name);
  if (z === null) throw new InvalidSeriesError(`unknown time zone: ${name}`);
  return z;
}

/** Offsets at bucket boundaries, per zone (a memo: `Intl` lookups dominate the expansion's cost). */
const BOUNDARIES = new Map<string, Map<number, number>>();
const BUCKET = 6 * 60 * MINUTE;

function boundaryOffset(z: IANAZone, ms: number): number {
  let memo = BOUNDARIES.get(z.name);
  if (memo === undefined) {
    memo = new Map();
    if (BOUNDARIES.size >= 1000) BOUNDARIES.clear();
    BOUNDARIES.set(z.name, memo);
  }
  let v = memo.get(ms);
  if (v === undefined) {
    v = z.offset(ms);
    if (memo.size >= 100_000) memo.clear();
    memo.set(ms, v);
  }
  return v;
}

/**
 * The zone's offset (minutes) at instant `ms`. Assumption: no zone changes its offset A → B → A within
 * one 6-hour UTC bucket (true of the tz database in practice). So a bucket whose two ends have the same
 * offset has no transition inside, and the memoized boundary value is used; otherwise the exact lookup.
 */
function offsetAt(z: IANAZone, ms: number): number {
  const b = Math.floor(ms / BUCKET) * BUCKET;
  const lo = boundaryOffset(z, b);
  return lo === boundaryOffset(z, b + BUCKET) ? lo : z.offset(ms);
}

/**
 * The instant of a wall-clock time in `zone` (a `YYYY-MM-DDTHH:mm[:ss]` string or floating ms), by the
 * "compatible" rule: a time that exists once maps to it; an ambiguous one (fall-back overlap) to the
 * earlier instant; a nonexistent one (spring-forward gap) moves forward by the gap, i.e. it is read
 * with the offset in force before the transition (Amsterdam 02:30 on the spring day → 03:30 CEST).
 * Offsets are taken one day before and after, so any real transition (at most one per day) is seen.
 */
export function localToInstant(local: string | number, zone: string): Date {
  const ms = typeof local === 'number' ? local : floating(local);
  const z = zoneOf(zone);
  const before = offsetAt(z, ms - DAY);
  const after = offsetAt(z, ms + DAY);
  let best: number | null = null;
  for (const o of before === after ? [before] : [before, after]) {
    const t = ms - o * MINUTE;
    if (offsetAt(z, t) === o && (best === null || t < best)) best = t;
  }
  return new Date(best ?? ms - before * MINUTE);
}

/** The wall-clock time `YYYY-MM-DDTHH:mm` of an instant in `zone` (the inverse, for tests and the API). */
export function instantToLocal(at: Date, zone: string): string {
  return localKey(at.getTime() + offsetAt(zoneOf(zone), at.getTime()) * MINUTE);
}

/** A series checked and in floating form. */
interface Normal {
  allDay: boolean;
  /** Floating start (all-day: the first date at 00:00). */
  start: number;
  /** Local duration in ms (all-day: the extra days of the span, 0 for a one-day event). */
  span: number;
  zone: string;
  rule: Rule | null;
  /** Floating UNTIL (inclusive), or null. */
  until: number | null;
}

function normalize(s: Series): Normal {
  zoneOf(s.timezone);
  let start: number;
  let end: number;
  if (s.allDay) {
    if (
      s.startDate === null ||
      s.endDate === null ||
      s.startLocal !== null ||
      s.endLocal !== null
    ) {
      throw new InvalidSeriesError('an all-day event has startDate and endDate only');
    }
    if (!DATE_ONLY.test(s.startDate) || !DATE_ONLY.test(s.endDate)) {
      throw new InvalidSeriesError('not a date');
    }
    start = floating(s.startDate);
    end = floating(s.endDate);
  } else {
    if (
      s.startLocal === null ||
      s.endLocal === null ||
      s.startDate !== null ||
      s.endDate !== null
    ) {
      throw new InvalidSeriesError('a timed event has startLocal and endLocal only');
    }
    if (!LOCAL.test(s.startLocal) || !LOCAL.test(s.endLocal)) {
      throw new InvalidSeriesError('not a local date-time');
    }
    start = floating(s.startLocal);
    end = floating(s.endLocal);
  }
  if (end < start) throw new InvalidSeriesError('the end is before the start');
  let rule: Rule | null = null;
  let until: number | null = null;
  if (s.rrule !== null) {
    const parsed = parseRule(s.rrule);
    if (!parsed.ok) throw new InvalidSeriesError(`invalid rule: ${parsed.error}`);
    rule = parsed.rule;
    if (rule.until !== undefined) {
      // f.1: a local date-time for timed events, a date for all-day events
      if (s.allDay !== (rule.untilTime === undefined)) {
        throw new InvalidSeriesError(
          s.allDay ? 'UNTIL must be a date' : 'UNTIL must be a local date-time',
        );
      }
      until = floating(
        rule.untilTime === undefined ? rule.until : `${rule.until}T${rule.untilTime}`,
      );
      if (until < start) throw new InvalidSeriesError('UNTIL is before the start');
    }
  }
  return { allDay: s.allDay, start, span: end - start, zone: s.timezone, rule, until };
}

/** The occurrence starting at floating `st`. */
function occurrenceAt(n: Normal, st: number): Occurrence {
  if (n.allDay) {
    return {
      key: dateKey(st),
      startsAt: new Date(st),
      endsAt: new Date(st + n.span + DAY),
      startDate: dateKey(st),
      endDate: dateKey(st + n.span),
    };
  }
  const startsAt = localToInstant(st, n.zone);
  const endsAt = localToInstant(st + n.span, n.zone);
  return {
    key: localKey(st),
    startsAt,
    endsAt: endsAt < startsAt ? startsAt : endsAt,
  };
}

/**
 * The rrule object of a series in floating time. `ref` (floating): fast-forward the start towards it
 * (same occurrences from `ref` on; `@organizer/rules` `anchor`), so the cost does not depend on the
 * series' age; never with COUNT (it counts from the real start, at most 1000 occurrences).
 */
function rruleFor(n: Normal, ref: number | null): RRuleType {
  const rule = n.rule!;
  const startDate = dateKey(n.start);
  const timeOfDay = n.start - floating(startDate);
  const a: Anchor =
    ref === null || rule.count !== undefined
      ? { start: startDate }
      : anchor(rule, startDate, dateKey(Math.max(ref, n.start)));
  const options: Partial<Options> = {
    freq: FREQ[rule.freq],
    interval: rule.interval,
    dtstart: new Date(floating(a.start) + timeOfDay),
    wkst: RRule.MO,
  };
  if (rule.byDay) options.byweekday = rule.byDay.map(weekday);
  if (rule.byNthDay) options.byweekday = [weekday(rule.byNthDay.day).nth(rule.byNthDay.n)];
  if (rule.byMonthDay !== undefined) options.bymonthday = [rule.byMonthDay];
  if (a.byMonthDay !== undefined) options.bymonthday = [a.byMonthDay];
  if (a.byMonth !== undefined) options.bymonth = [a.byMonth];
  if (n.until !== null) options.until = new Date(n.until);
  if (rule.count !== undefined) options.count = rule.count;
  return new RRule(options);
}

/** Floating starts of the series in `[lo, hi]` (both floating ms). */
function startsBetween(n: Normal, lo: number, hi: number): number[] {
  if (n.rule === null) return n.start >= lo && n.start <= hi ? [n.start] : [];
  if (!hasOccurrences(n.rule, dateKey(n.start))) return [];
  const out: number[] = [];
  rruleFor(n, lo).between(new Date(lo), new Date(hi), true, (d) => {
    out.push(d.getTime());
    return out.length <= MAX_WALK;
  });
  if (out.length > MAX_WALK) throw new RangeTooLargeError('too many occurrences');
  return out;
}

/** Rough length of one rule period, for the search window of `lastStart`. */
function periodMs(rule: Rule): number {
  const days = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[rule.freq];
  return days * DAY * rule.interval;
}

/** The floating start of the last occurrence on or before UNTIL (the series is known not to be empty). */
function lastStart(n: Normal): number | null {
  // Any rule of the grammar that matches at all matches again within 400 periods (`hasOccurrences`),
  // so the walk starts at most that far before UNTIL.
  const ref = Math.max(n.start, n.until! - 400 * periodMs(n.rule!));
  const d = rruleFor(n, ref).before(new Date(n.until!), true);
  return d === null ? null : d.getTime();
}

/**
 * Checks a series and computes its derived columns (f.2): the first occurrence's instants (a start that
 * does not match the rule is skipped: rrule.js behaviour, RFC 5545 would count DTSTART) and the end
 * of the last occurrence (`recurrenceEndAt`; with COUNT by expansion, with UNTIL the last occurrence
 * on or before it; null without either). A single event's `recurrenceEndAt` is its own end, so one
 * range condition selects every candidate. Throws `InvalidSeriesError` for an unknown zone, wrong
 * fields, the wrong UNTIL form, UNTIL before the start, or a rule without any date.
 */
export function seriesBounds(s: Series): SeriesBounds {
  const n = normalize(s);
  if (n.rule === null) {
    const o = occurrenceAt(n, n.start);
    return { startAt: o.startsAt, endAt: o.endsAt, recurrenceEndAt: o.endsAt };
  }
  if (!hasOccurrences(n.rule, dateKey(n.start))) {
    throw new InvalidSeriesError('the rule has no date');
  }
  const rr = rruleFor(n, null);
  const firstD = rr.after(new Date(n.start), true);
  if (firstD === null) throw new InvalidSeriesError('the rule has no date');
  const first = occurrenceAt(n, firstD.getTime());
  let last: number | null = null;
  if (n.rule.count !== undefined) {
    const all = rr.all();
    last = all[all.length - 1]!.getTime();
  } else if (n.until !== null) {
    last = lastStart(n) ?? firstD.getTime();
  }
  return {
    startAt: first.startsAt,
    endAt: first.endsAt,
    recurrenceEndAt: last === null ? null : occurrenceAt(n, last).endsAt,
  };
}

/** The time fields of an override, if it moves the occurrence (start or end). */
function movesTime(v: ExceptionValue | undefined): boolean {
  if (v === undefined || !('fields' in v)) return false;
  const f = v.fields;
  return (
    f.startLocal !== undefined ||
    f.endLocal !== undefined ||
    f.startDate !== undefined ||
    f.endDate !== undefined
  );
}

/**
 * The occurrence with original floating start `st` and the override's fields applied (f.3): the start
 * is the override's start or the original one; the end is the override's end, else the (possibly
 * moved) start plus the series' duration; an end before the start is clamped to the start.
 */
function overridden(n: Normal, st: number, f: OverrideFields): Occurrence {
  const key = n.allDay ? dateKey(st) : localKey(st);
  const startS = n.allDay ? f.startDate : f.startLocal;
  const endS = n.allDay ? f.endDate : f.endLocal;
  const s0 = startS !== undefined ? floating(startS) : st;
  const e0 = Math.max(s0, endS !== undefined ? floating(endS) : s0 + n.span);
  const o = occurrenceAt({ ...n, span: e0 - s0 }, s0);
  o.key = key;
  o.modified = true;
  if (f.title !== undefined) o.title = f.title;
  if (f.description !== undefined) o.description = f.description;
  return o;
}

/** True if floating start `st` is an occurrence of the series' rule (exceptions ignored). */
function isOccurrenceStart(n: Normal, st: number): boolean {
  if (n.rule === null) return false;
  return startsBetween(n, st, st).includes(st);
}

/**
 * True if `key` is the original local start of an occurrence of the series' rule (exceptions
 * ignored): `YYYY-MM-DDTHH:mm` for timed events, `YYYY-MM-DD` for all-day ones. A series without a
 * rule has no occurrence keys. Throws `InvalidSeriesError` for an invalid series.
 */
export function isOccurrenceKey(s: Series, key: string): boolean {
  const n = normalize(s);
  const shape = n.allDay ? DATE_ONLY : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  if (!shape.test(key)) return false;
  let st: number;
  try {
    st = floating(key);
  } catch {
    return false;
  }
  if ((n.allDay ? dateKey(st) : localKey(st)) !== key) return false;
  return isOccurrenceStart(n, st);
}

/**
 * The original end of the occurrence `key` (`YYYY-MM-DDTHH:mm` timed, `YYYY-MM-DD` all-day): the
 * key plus the series' duration.
 */
export function originalEnd(s: Series, key: string): string {
  const n = normalize(s);
  const end = floating(key) + n.span;
  return n.allDay ? dateKey(end) : localKey(end);
}

/**
 * The exceptions whose key is still an occurrence of the series' rule (f.3: a rule or start change
 * clears the others). Without a rule: none.
 */
export function pruneExceptions(s: Series, exceptions: Exceptions): Exceptions {
  const out: Exceptions = {};
  if (s.rrule === null) return out;
  for (const [k, v] of Object.entries(exceptions)) if (isOccurrenceKey(s, k)) out[k] = v;
  return out;
}

/**
 * The occurrences of a series overlapping the range (f.5): timed ones whose instants overlap
 * `[from, to)` (a zero-length one at `from` counts), all-day ones whose dates overlap
 * `[fromDate, toDate)`. Exceptions (f.3, step 2): a cancelled key is dropped; an override applies its
 * fields (`modified: true`, the key stays the original start). An override that moves the start or
 * end is checked on its own (its original start may lie anywhere): it is kept if the moved
 * occurrence overlaps the range and its key is an occurrence of the rule, so a move into the range
 * shows and a move out of it hides. In start order (then key). More than `max` (1000):
 * `RangeTooLargeError`.
 */
export function expandSeries(s: Series, range: ExpandRange, max = MAX_PER_SERIES): Occurrence[] {
  const n = normalize(s);
  const ex: Exceptions = n.rule === null ? {} : (s.exceptions ?? {});
  let lo: number;
  let hi: number;
  if (n.allDay) {
    lo = floating(range.fromDate) - n.span;
    hi = floating(range.toDate) - 1;
  } else {
    // a zone's offset is within ±1 day of UTC (±14 h plus a DST shift)
    lo = range.from.getTime() - DAY - n.span;
    hi = range.to.getTime() + DAY;
  }
  const keep = (o: Occurrence): boolean =>
    n.allDay
      ? o.startDate! < range.toDate && o.endDate! >= range.fromDate
      : o.startsAt < range.to && (o.endsAt > range.from || o.startsAt >= range.from);
  const out: Occurrence[] = [];
  const push = (o: Occurrence) => {
    out.push(o);
    if (out.length > max) throw new RangeTooLargeError(`more than ${max} occurrences in a series`);
  };
  const walked = new Set<number>();
  for (const st of startsBetween(n, lo, hi)) {
    walked.add(st);
    const key = n.allDay ? dateKey(st) : localKey(st);
    const v = ex[key];
    if (v !== undefined && 'cancelled' in v) continue;
    if (movesTime(v)) continue; // below
    const o = occurrenceAt(n, st);
    if (!keep(o)) continue;
    if (v !== undefined && 'fields' in v) {
      o.modified = true;
      if (v.fields.title !== undefined) o.title = v.fields.title;
      if (v.fields.description !== undefined) o.description = v.fields.description;
    }
    push(o);
  }
  for (const [key, v] of Object.entries(ex)) {
    if (!movesTime(v)) continue;
    let st: number;
    let o: Occurrence;
    try {
      st = floating(key);
      o = overridden(n, st, (v as { fields: OverrideFields }).fields);
    } catch {
      continue; // a malformed stored key or field (the database CHECK prevents it)
    }
    if (!keep(o)) continue;
    if (!walked.has(st) && !isOccurrenceStart(n, st)) continue;
    push(o);
  }
  out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || (a.key < b.key ? -1 : 1));
  return out;
}

/**
 * `expandSeries` for several series, with the per-request limit (`MAX_PER_REQUEST`, 5000 occurrences
 * in total; `RangeTooLargeError` above it). Results in input order.
 */
export function expandAll<T extends Series>(
  list: readonly T[],
  range: ExpandRange,
  limits: { perSeries?: number; perRequest?: number } = {},
): { series: T; occurrences: Occurrence[] }[] {
  const perRequest = limits.perRequest ?? MAX_PER_REQUEST;
  let total = 0;
  return list.map((series) => {
    const occurrences = expandSeries(series, range, limits.perSeries ?? MAX_PER_SERIES);
    total += occurrences.length;
    if (total > perRequest) {
      throw new RangeTooLargeError(`more than ${perRequest} occurrences in a request`);
    }
    return { series, occurrences };
  });
}

// ------------------------------------------------------------------ series edits (step 8c)

/** The series' title and description (the 8b rule drops override values equal to them). */
export interface SeriesText {
  title: string;
  description: string;
}

/** The override fields, in the order they are checked. */
export const OVERRIDE_FIELDS = [
  'title',
  'description',
  'startLocal',
  'endLocal',
  'startDate',
  'endDate',
] as const;
export type OverrideField = (typeof OVERRIDE_FIELDS)[number];

const TIME_FIELDS: readonly OverrideField[] = ['startLocal', 'endLocal', 'startDate', 'endDate'];

/** The key form of floating ms for a series kind. */
const keyOf = (allDay: boolean, ms: number): string => (allDay ? dateKey(ms) : localKey(ms));

/**
 * True if two rules have the same pattern (decided 2026-12-15): the same FREQ, INTERVAL, BYDAY (as a
 * set), BYMONTHDAY, the Nth weekday and end form (none, UNTIL or COUNT; the UNTIL date or COUNT value
 * may differ). Invalid rules are never the same.
 */
export function sameRulePattern(a: string, b: string): boolean {
  const pa = parseRule(a);
  const pb = parseRule(b);
  return pa.ok && pb.ok && samePattern(pa.rule, pb.rule);
}

/** `sameRulePattern` of two parsed rules. */
function samePattern(x: Rule, y: Rule): boolean {
  const days = (r: Rule) => (r.byDay ? [...new Set(r.byDay)].sort().join(',') : '');
  const end = (r: Rule) => (r.count !== undefined ? 'count' : r.until !== undefined ? 'until' : '');
  return (
    x.freq === y.freq &&
    x.interval === y.interval &&
    days(x) === days(y) &&
    x.byMonthDay === y.byMonthDay &&
    (x.byNthDay?.n ?? 0) === (y.byNthDay?.n ?? 0) &&
    (x.byNthDay?.day ?? '') === (y.byNthDay?.day ?? '') &&
    end(x) === end(y)
  );
}

/**
 * The shift of a series' exception keys (floating ms) when they follow a time change (f.3, decided
 * 2026-12-15): both series have a rule of the same pattern (`sameRulePattern`), the same kind (timed /
 * all-day) and a different start. A rule whose dates come from the start (no BYDAY, BYMONTHDAY or Nth
 * weekday) shifts by the whole difference (wall clock; all-day in days). A rule with BYDAY, BYMONTHDAY
 * or an Nth weekday fixes the dates itself, so a start-date move does not move its occurrences: only
 * the time-of-day difference shifts (each key keeps its date; all-day: no shift). Otherwise null (a
 * zone change keeps the keys; a rule pattern change or a kind switch does not re-key).
 */
export function rekeyShift(before: Series, after: Series): number | null {
  if (before.allDay !== after.allDay || before.rrule === null || after.rrule === null) return null;
  const pb = parseRule(before.rrule);
  const pa = parseRule(after.rrule);
  if (!pb.ok || !pa.ok || !samePattern(pb.rule, pa.rule)) return null;
  const a = before.allDay ? before.startDate : before.startLocal;
  const b = after.allDay ? after.startDate : after.startLocal;
  if (a === null || b === null) return null;
  const r = pa.rule;
  const fixedDates =
    r.byDay !== undefined || r.byNthDay !== undefined || r.byMonthDay !== undefined;
  let d: number;
  if (fixedDates) {
    if (before.allDay) return null;
    const tod = (v: string) => floating(v) - floating(v.slice(0, 10));
    d = tod(b) - tod(a);
  } else {
    d = floating(b) - floating(a);
  }
  return d === 0 ? null : d;
}

/** Every key and every override time field moved by `delta` floating ms (keys of the `allDay` form). */
export function shiftExceptions(ex: Exceptions, delta: number, allDay: boolean): Exceptions {
  const out: Exceptions = {};
  for (const [k, v] of Object.entries(ex)) {
    const key = keyOf(allDay, floating(k) + delta);
    if (!('fields' in v)) {
      out[key] = v;
      continue;
    }
    const fields: OverrideFields = { ...v.fields };
    for (const f of TIME_FIELDS) {
      const t = fields[f];
      if (t !== undefined) fields[f] = keyOf(allDay, floating(t) + delta);
    }
    out[key] = { fields };
  }
  return out;
}

/**
 * The 8b rule on every override: a title or description equal to the series', a start equal to the
 * key and an end equal to the original end while the start is not moved are dropped; an override
 * left empty is removed. Cancellations stay.
 */
export function dropSeriesValues(s: Series & SeriesText, ex: Exceptions): Exceptions {
  const out: Exceptions = {};
  const startF = s.allDay ? 'startDate' : 'startLocal';
  const endF = s.allDay ? 'endDate' : 'endLocal';
  for (const [k, v] of Object.entries(ex)) {
    if (!('fields' in v)) {
      out[k] = v;
      continue;
    }
    const fields: OverrideFields = { ...v.fields };
    if (fields.title === s.title) delete fields.title;
    if (fields.description === s.description) delete fields.description;
    if (fields[startF] === k) delete fields[startF];
    if (fields[startF] === undefined && fields[endF] === originalEnd(s, k)) delete fields[endF];
    if (Object.keys(fields).length > 0) out[k] = { fields };
  }
  return out;
}

/**
 * The exceptions after a whole-series edit from `before` to `after` (f.3, EV-06 c4):
 * 1. the fields in `strip` (those the edit changes) are removed from every override, except the time
 *    fields when the keys are re-keyed (they shift with them);
 * 2. re-keying (`rekeyShift`): every key and override time field moves by the start's shift;
 * 3. keys that are not occurrences of `after` are dropped (no rule: all);
 * 4. values equal to the series are dropped (`dropSeriesValues`).
 */
export function editExceptions(
  before: Series,
  after: Series & SeriesText,
  ex: Exceptions,
  strip: readonly OverrideField[],
): Exceptions {
  if (Object.keys(ex).length === 0) return {};
  const delta = rekeyShift(before, after);
  const remove = delta === null ? strip : strip.filter((f) => !TIME_FIELDS.includes(f));
  let out: Exceptions = {};
  for (const [k, v] of Object.entries(ex)) {
    if (!('fields' in v)) {
      out[k] = v;
      continue;
    }
    const fields: OverrideFields = { ...v.fields };
    for (const f of remove) delete fields[f];
    if (Object.keys(fields).length > 0) out[k] = { fields };
  }
  if (delta !== null) out = shiftExceptions(out, delta, after.allDay);
  out = pruneExceptions(after, out);
  return dropSeriesValues(after, out);
}

/** The key of the series' first occurrence (null: none, or no rule). */
export function firstOccurrenceKey(s: Series): string | null {
  const n = normalize(s);
  if (n.rule === null || !hasOccurrences(n.rule, dateKey(n.start))) return null;
  const d = rruleFor(n, null).after(new Date(n.start), true);
  return d === null ? null : keyOf(n.allDay, d.getTime());
}

/** `YYYYMMDD` or `YYYYMMDDTHHMMSS` of floating ms. */
function untilText(allDay: boolean, ms: number): string {
  const iso = new Date(ms).toISOString();
  const date = iso.slice(0, 10).replaceAll('-', '');
  return allDay ? date : `${date}T${iso.slice(11, 19).replaceAll(':', '')}`;
}

/**
 * "This and following" (f.4) at occurrence `key` (an occurrence of the rule, not the first): the old
 * series' rule ends just before it (`UNTIL` = the key minus one second, all-day the day before; a
 * COUNT becomes that UNTIL), and the tail series (the same rule from the key, the remaining COUNT if
 * the old one had one, else the old UNTIL or none) with its start and end at the occurrence's
 * original times. Other rule parts are kept verbatim.
 */
export function splitSeries(s: Series, key: string): { oldRule: string; tail: Series } {
  const n = normalize(s);
  if (n.rule === null) throw new InvalidSeriesError('the event has no rule');
  const at = floating(key);
  const parts = s.rrule!.split(';').filter((p) => !/^(UNTIL|COUNT)=/.test(p));
  const cut = n.allDay ? at - DAY : at - 1000;
  const oldRule = [...parts, `UNTIL=${untilText(n.allDay, cut)}`].join(';');
  let tailRule = s.rrule!;
  if (n.rule.count !== undefined) {
    const before = rruleFor(n, null)
      .all()
      .filter((d) => d.getTime() < at).length;
    tailRule = [...parts, `COUNT=${Math.max(1, n.rule.count - before)}`].join(';');
  }
  const end = originalEnd(s, key);
  return {
    oldRule,
    tail: {
      allDay: n.allDay,
      startLocal: n.allDay ? null : key,
      endLocal: n.allDay ? null : end,
      startDate: n.allDay ? key : null,
      endDate: n.allDay ? end : null,
      timezone: s.timezone,
      rrule: tailRule,
    },
  };
}

/** The exceptions split at `key`: those before it (stay) and from it onward (move). */
export function partitionExceptions(
  ex: Exceptions,
  key: string,
): { before: Exceptions; from: Exceptions } {
  const before: Exceptions = {};
  const from: Exceptions = {};
  for (const [k, v] of Object.entries(ex)) (k < key ? before : from)[k] = v;
  return { before, from };
}
