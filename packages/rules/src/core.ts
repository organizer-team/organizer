import { DateTime } from 'luxon';
import * as rruleModule from 'rrule';
import type { RRule as RRuleType, Weekday as RRuleWeekday } from 'rrule';
import { parseRule, type Rule, type Weekday } from './grammar.js';

/** Internals shared by the date rules (`index.ts`) and the event expansion (`events.ts`). */

// rrule ships CommonJS for Node (its named exports are not detectable there: they sit on the
// namespace's `default`) and ESM for bundlers (named exports). The key is computed so that bundlers do
// not warn about a `default` the ESM build does not have.
const CJS_DEFAULT = 'default';
export const RRule: typeof RRuleType =
  (rruleModule as { RRule?: typeof RRuleType }).RRule ??
  (rruleModule as unknown as Record<string, { RRule: typeof RRuleType }>)[CJS_DEFAULT]!.RRule;

export const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function toDate(iso: string): Date {
  const dt = DateTime.fromISO(iso, { zone: 'utc' });
  if (!DATE.test(iso) || !dt.isValid) throw new RangeError(`not a date: ${iso}`);
  return dt.toJSDate();
}

export const fromDate = (d: Date): string => DateTime.fromJSDate(d, { zone: 'utc' }).toISODate()!;

export function weekday(day: Weekday): RRuleWeekday {
  return RRule[day];
}

export const FREQ = {
  DAILY: RRule.DAILY,
  WEEKLY: RRule.WEEKLY,
  MONTHLY: RRule.MONTHLY,
  YEARLY: RRule.YEARLY,
} as const;

export interface Anchor {
  start: string;
  /** Set when the start moved to a month or year start: the occurrence's day (and month) it implied. */
  byMonthDay?: number;
  byMonth?: number;
}

/**
 * Fast-forward (cost independent of how old `start` is): the start moved to the last whole rule period
 * at or before `ref`, giving the same occurrences from there on. rrule walks every occurrence from
 * DTSTART, so a start years back would cost a step per day. Exact because:
 * - DAILY / WEEKLY: whole INTERVAL periods of days / weeks (same weekday, same week alignment); days a
 *   mid-week start leaves out of its first week are before the new start, so before `ref`;
 * - MONTHLY / YEARLY: whole INTERVAL periods, the start moved to the 1st of that month (Jan 1 of that
 *   year), with the day (and month) the old start implied made explicit (BYMONTHDAY, BYMONTH: a day 31
 *   still skips short months, 29 February still only hits leap years).
 */
export function anchor(rule: Rule, start: string, ref: string): Anchor {
  if (ref <= start) return { start };
  const s = DateTime.fromJSDate(toDate(start), { zone: 'utc' });
  const r = DateTime.fromJSDate(toDate(ref), { zone: 'utc' });
  const days = Math.floor(r.diff(s, 'days').days);
  const i = rule.interval;
  if (rule.freq === 'DAILY') {
    return { start: s.plus({ days: Math.floor(days / i) * i }).toISODate()! };
  }
  if (rule.freq === 'WEEKLY') {
    return { start: s.plus({ days: Math.floor(days / (7 * i)) * 7 * i }).toISODate()! };
  }
  if (rule.freq === 'MONTHLY') {
    const k = Math.floor((r.year * 12 + r.month - (s.year * 12 + s.month)) / i);
    if (k <= 0) return { start };
    const implicit = rule.byMonthDay === undefined && !rule.byNthDay;
    return {
      start: s
        .startOf('month')
        .plus({ months: k * i })
        .toISODate()!,
      ...(implicit ? { byMonthDay: s.day } : {}),
    };
  }
  const k = Math.floor((r.year - s.year) / i);
  if (k <= 0) return { start };
  return {
    start: s
      .startOf('year')
      .plus({ years: k * i })
      .toISODate()!,
    byMonth: s.month,
    byMonthDay: s.day,
  };
}

/** A rule object or its text (parsed; an invalid text throws). */
export function toRule(rule: Rule | string): Rule {
  if (typeof rule !== 'string') return rule;
  const parsed = parseRule(rule);
  if (!parsed.ok) throw new RangeError(`invalid rule: ${parsed.error}`);
  return parsed.rule;
}

/** Days in month `m` (1–12) of year `y`. */
function daysIn(y: number, m: number): number {
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

/**
 * The search limit for rules that may never match (para-model f.1, step 7 leftover): only a MONTHLY rule
 * on day 29–31 can miss every month it visits (e.g. `FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31` started in
 * April); every other rule of the grammar matches in its first period or the next. rrule would walk
 * every period up to year 9999 looking for one, so the months the rule visits from `start` are checked
 * here instead: at most 4800 periods (k = 0..4800 steps of INTERVAL months). Month k·INTERVAL repeats its
 * month length and leap state with period 4800 months (400 years), so 4800 steps cover every residue;
 * the walk also stops after year 9999 (rrule's limit). False: the rule has no date on or after `start`
 * (UNTIL and COUNT aside).
 */
export function hasOccurrences(rule: Rule, start: string): boolean {
  const day = rule.byMonthDay;
  if (rule.freq !== 'MONTHLY' || day === undefined || day <= 28) return true;
  const s = DateTime.fromJSDate(toDate(start), { zone: 'utc' });
  const first = s.year * 12 + (s.month - 1);
  for (let k = 0; k <= 4800; k++) {
    if (k === 0 && day < s.day) continue;
    const m = first + k * rule.interval;
    const y = Math.floor(m / 12);
    if (y > 9999) return false;
    if (daysIn(y, (m % 12) + 1) >= day) return true;
  }
  return false;
}
