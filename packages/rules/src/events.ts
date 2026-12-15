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
}

/** One occurrence of a series. */
export interface Occurrence {
  /** Original local start: `YYYY-MM-DDTHH:mm` (timed) or `YYYY-MM-DD` (all-day). */
  key: string;
  startsAt: Date;
  endsAt: Date;
  /** All-day only: its dates (inclusive). */
  startDate?: string;
  endDate?: string;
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

/**
 * The occurrences of a series overlapping the range (f.5): timed ones whose instants overlap
 * `[from, to)` (a zero-length one at `from` counts), all-day ones whose dates overlap
 * `[fromDate, toDate)`. In start order. More than `max` (1000): `RangeTooLargeError`.
 */
export function expandSeries(s: Series, range: ExpandRange, max = MAX_PER_SERIES): Occurrence[] {
  const n = normalize(s);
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
  const out: Occurrence[] = [];
  for (const st of startsBetween(n, lo, hi)) {
    const o = occurrenceAt(n, st);
    const keep = n.allDay
      ? o.startDate! < range.toDate && o.endDate! >= range.fromDate
      : o.startsAt < range.to && (o.endsAt > range.from || o.startsAt >= range.from);
    if (!keep) continue;
    out.push(o);
    if (out.length > max) throw new RangeTooLargeError(`more than ${max} occurrences in a series`);
  }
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
