/**
 * The repeat-rule grammar (para-model f.1, the date-only subset used by tasks, e.1). Dependency-free:
 * `@organizer/shared` imports this file (`@organizer/rules/grammar`) for its Zod schemas without
 * pulling in `rrule` or `luxon`. The database has the same check (`is_valid_rrule`, grammar only).
 *
 * One line, no `RRULE:` prefix, `KEY=VALUE` parts joined by `;`, keys upper case, unique, in any order;
 * no spaces, no empty part.
 * - `FREQ` (required): `DAILY | WEEKLY | MONTHLY | YEARLY`.
 * - `INTERVAL`: 1–999 (digits, no sign, no leading zero).
 * - `BYDAY`: WEEKLY: a comma list of `MO`…`SU` without ordinals or duplicates; MONTHLY: exactly one
 *   ordinal weekday `1MO`…`4MO` or `-1MO` (no `+`); not allowed with DAILY or YEARLY.
 * - `BYMONTHDAY`: 1–31, MONTHLY only, one value, not together with `BYDAY`.
 * - At most one of `UNTIL` and `COUNT` (1–1000). `UNTIL` is a real date `YYYYMMDD` (tasks, all-day
 *   events) or a local date-time `YYYYMMDDTHHMMSS` without `Z` (timed events, para-model f.1); which form
 *   a rule needs is checked by its user (`isValidDateRule`, `isValidTimedRule`), not by the grammar.
 * Anything else (another key, `BYSETPOS`, `WKST`, a `Z` in `UNTIL`, …) is rejected.
 */

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

export const WEEKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** A parsed rule. Dates are `YYYY-MM-DD`. */
export interface Rule {
  freq: Freq;
  interval: number;
  /** WEEKLY: the weekdays (in the order given). */
  byDay?: Weekday[];
  /** MONTHLY: the Nth weekday of the month (`n` 1–4, or -1 for the last). */
  byNthDay?: { n: number; day: Weekday };
  /** MONTHLY: the day of the month (months without it are skipped, RFC 5545). */
  byMonthDay?: number;
  /** The last allowed date (inclusive). */
  until?: string;
  /** Set when `UNTIL` is a local date-time: its time `HH:MM:SS` (on `until`, inclusive). */
  untilTime?: string;
  /** The number of completions (tasks) after which the routine ends. */
  count?: number;
}

export type ParseResult = { ok: true; rule: Rule } | { ok: false; error: string };

const KEYS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'UNTIL', 'COUNT']);
const FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const MAX_LENGTH = 200;

/** A real calendar date from `YYYYMMDD`, as `YYYY-MM-DD`, or null. */
function untilDate(v: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return null;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const lastOf = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!;
  if (d > lastOf) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** A real time of day from `HHMMSS`, as `HH:MM:SS`, or null. */
function untilTime(v: string): string | null {
  const m = /^([01][0-9]|2[0-3])([0-5][0-9])([0-5][0-9])$/.exec(v);
  return m ? `${m[1]}:${m[2]}:${m[3]}` : null;
}

const fail = (error: string): ParseResult => ({ ok: false, error });

/** Parses a rule; any deviation from the grammar above is an error. */
export function parseRule(text: string): ParseResult {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_LENGTH) {
    return fail('empty or too long');
  }
  const parts = new Map<string, string>();
  for (const part of text.split(';')) {
    const m = /^([A-Z]+)=([0-9A-Z,-]+)$/.exec(part);
    if (!m) return fail(`malformed part "${part}"`);
    const [, key, value] = m as unknown as [string, string, string];
    if (!KEYS.has(key)) return fail(`unsupported key ${key}`);
    if (parts.has(key)) return fail(`duplicate key ${key}`);
    parts.set(key, value);
  }
  const freq = parts.get('FREQ');
  if (freq === undefined || !FREQS.has(freq)) return fail('FREQ missing or invalid');
  const rule: Rule = { freq: freq as Freq, interval: 1 };

  const interval = parts.get('INTERVAL');
  if (interval !== undefined) {
    if (!/^[1-9][0-9]{0,2}$/.test(interval)) return fail('INTERVAL must be 1–999');
    rule.interval = Number(interval);
  }

  const byDay = parts.get('BYDAY');
  const byMonthDay = parts.get('BYMONTHDAY');
  if (byDay !== undefined) {
    if (rule.freq === 'WEEKLY') {
      const days = byDay.split(',');
      if (days.some((d) => !(WEEKDAYS as readonly string[]).includes(d))) {
        return fail('BYDAY (weekly) must list MO…SU');
      }
      if (new Set(days).size !== days.length) return fail('BYDAY has duplicates');
      rule.byDay = days as Weekday[];
    } else if (rule.freq === 'MONTHLY') {
      const m = /^(-1|[1-4])(MO|TU|WE|TH|FR|SA|SU)$/.exec(byDay);
      if (!m) return fail('BYDAY (monthly) must be one of 1MO…4MO or -1MO');
      rule.byNthDay = { n: Number(m[1]), day: m[2] as Weekday };
    } else {
      return fail('BYDAY is only for WEEKLY and MONTHLY');
    }
  }
  if (byMonthDay !== undefined) {
    if (rule.freq !== 'MONTHLY') return fail('BYMONTHDAY is only for MONTHLY');
    if (byDay !== undefined) return fail('BYMONTHDAY and BYDAY together');
    if (!/^[1-9][0-9]?$/.test(byMonthDay) || Number(byMonthDay) > 31) {
      return fail('BYMONTHDAY must be 1–31');
    }
    rule.byMonthDay = Number(byMonthDay);
  }

  const until = parts.get('UNTIL');
  const count = parts.get('COUNT');
  if (until !== undefined && count !== undefined) return fail('UNTIL and COUNT together');
  if (until !== undefined) {
    const [datePart, timePart, ...rest] = until.split('T');
    const d = untilDate(datePart!);
    if (d === null || rest.length > 0) return fail('UNTIL must be YYYYMMDD or YYYYMMDDTHHMMSS');
    rule.until = d;
    if (timePart !== undefined) {
      const t = untilTime(timePart);
      if (t === null) return fail('UNTIL must be YYYYMMDD or YYYYMMDDTHHMMSS');
      rule.untilTime = t;
    }
  }
  if (count !== undefined) {
    if (!/^[1-9][0-9]{0,3}$/.test(count) || Number(count) > 1000) {
      return fail('COUNT must be 1–1000');
    }
    rule.count = Number(count);
  }
  return { ok: true, rule };
}

/** True if `text` follows the grammar. */
export function isValidRule(text: string): boolean {
  return parseRule(text).ok;
}

/** True if `text` follows the grammar and its `UNTIL`, if any, is a date (tasks, all-day events). */
export function isValidDateRule(text: string): boolean {
  const parsed = parseRule(text);
  return parsed.ok && parsed.rule.untilTime === undefined;
}

/** True if `text` follows the grammar and its `UNTIL`, if any, is a local date-time (timed events). */
export function isValidTimedRule(text: string): boolean {
  const parsed = parseRule(text);
  return parsed.ok && (parsed.rule.until === undefined || parsed.rule.untilTime !== undefined);
}
