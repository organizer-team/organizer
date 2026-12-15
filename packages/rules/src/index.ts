import { DateTime } from 'luxon';
import * as rruleModule from 'rrule';
import type { Options, RRule as RRuleType, Weekday as RRuleWeekday } from 'rrule';
import { parseRule, type Rule, type Weekday } from './grammar.js';

/**
 * Repeat-rule arithmetic on dates (para-model e.3, f.4, f.5: tasks use the rule on dates only, no
 * zone). Dates are `YYYY-MM-DD` strings; internally they are midnight UTC, so no zone or DST is
 * involved. `rrule` does the rule arithmetic (RFC 5545: a monthly rule on day 31 skips shorter
 * months, a yearly rule on 29 February only hits leap years), `luxon` the plain date arithmetic.
 *
 * COUNT is not applied by `nextAfter` / `firstOnOrAfter`: for a routine it counts completions
 * (`repeat_count`), see `endsWithCompletion`. UNTIL is applied (inclusive).
 */

export * from './grammar.js';

// rrule ships CommonJS for Node (its named exports are not detectable there: they sit on the
// namespace's `default`) and ESM for bundlers (named exports). The key is computed so that bundlers do
// not warn about a `default` the ESM build does not have.
const CJS_DEFAULT = 'default';
const RRule: typeof RRuleType =
  (rruleModule as { RRule?: typeof RRuleType }).RRule ??
  (rruleModule as unknown as Record<string, { RRule: typeof RRuleType }>)[CJS_DEFAULT]!.RRule;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function toDate(iso: string): Date {
  const dt = DateTime.fromISO(iso, { zone: 'utc' });
  if (!DATE.test(iso) || !dt.isValid) throw new RangeError(`not a date: ${iso}`);
  return dt.toJSDate();
}

const fromDate = (d: Date): string => DateTime.fromJSDate(d, { zone: 'utc' }).toISODate()!;

function weekday(day: Weekday): RRuleWeekday {
  return RRule[day];
}

const FREQ = {
  DAILY: RRule.DAILY,
  WEEKLY: RRule.WEEKLY,
  MONTHLY: RRule.MONTHLY,
  YEARLY: RRule.YEARLY,
} as const;

interface Anchor {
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
function anchor(rule: Rule, start: string, ref: string): Anchor {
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

/** The rrule object for `rule` anchored on `start`, fast-forwarded towards `ref` (COUNT left out). */
function toRRule(rule: Rule, start: string, ref: string, fastForward = true): RRuleType {
  const a: Anchor = fastForward ? anchor(rule, start, ref) : { start };
  const options: Partial<Options> = {
    freq: FREQ[rule.freq],
    interval: rule.interval,
    dtstart: toDate(a.start),
    wkst: RRule.MO,
  };
  if (rule.byDay) options.byweekday = rule.byDay.map(weekday);
  if (rule.byNthDay) options.byweekday = [weekday(rule.byNthDay.day).nth(rule.byNthDay.n)];
  if (rule.byMonthDay !== undefined) options.bymonthday = [rule.byMonthDay];
  if (a.byMonthDay !== undefined) options.bymonthday = [a.byMonthDay];
  if (a.byMonth !== undefined) options.bymonth = [a.byMonth];
  if (rule.until !== undefined) options.until = toDate(rule.until);
  return new RRule(options);
}

/** A rule object or its text (parsed; an invalid text throws). */
export function toRule(rule: Rule | string): Rule {
  if (typeof rule !== 'string') return rule;
  const parsed = parseRule(rule);
  if (!parsed.ok) throw new RangeError(`invalid rule: ${parsed.error}`);
  return parsed.rule;
}

/**
 * The first occurrence of the rule anchored on `start` strictly after `after`, or null (UNTIL
 * passed). Occurrences are generated by the rule from `start`: `start` itself counts only if it
 * matches the rule (e.g. a weekly Monday rule started on a Wednesday begins the next Monday).
 */
export function nextAfter(rule: Rule | string, start: string, after: string): string | null {
  const next = toRRule(toRule(rule), start, after).after(toDate(after), false);
  return next === null ? null : fromDate(next);
}

/** The first occurrence of the rule anchored on `start` on or after `on`, or null (UNTIL passed). */
export function firstOnOrAfter(rule: Rule | string, start: string, on: string): string | null {
  const next = toRRule(toRule(rule), start, on).after(toDate(on), true);
  return next === null ? null : fromDate(next);
}

/**
 * The next due date of a `from_completion` routine completed on `completedOn` (para-model e.3), or
 * null if it is after UNTIL:
 * - DAILY: `completedOn` + INTERVAL days; WEEKLY without BYDAY: + 7 × INTERVAL days;
 * - WEEKLY with BYDAY: the rule anchored on `completedOn` (weeks start on Monday): the next listed
 *   weekday later in `completedOn`'s week, else the first listed weekday of the week INTERVAL weeks
 *   later (with INTERVAL 1: simply the next listed weekday after `completedOn`);
 * - MONTHLY without BYDAY / BYMONTHDAY: `completedOn` + INTERVAL months; a day the target month does
 *   not have becomes its last day (31 Jan + 1 month = 28/29 Feb; not RFC, a manager choice);
 * - MONTHLY with BYMONTHDAY or an Nth weekday: the first occurrence of the rule in the month INTERVAL
 *   months after `completedOn`'s month or later (BYMONTHDAY 31 skips shorter months, RFC);
 * - YEARLY: `completedOn` + INTERVAL years (29 February becomes 28 February in other years).
 */
export function nextFromCompletion(rule: Rule | string, completedOn: string): string | null {
  const r = toRule(rule);
  const done = DateTime.fromJSDate(toDate(completedOn), { zone: 'utc' });
  let next: string | null;
  if (r.freq === 'DAILY') {
    next = done.plus({ days: r.interval }).toISODate();
  } else if (r.freq === 'WEEKLY' && !r.byDay) {
    next = done.plus({ weeks: r.interval }).toISODate();
  } else if (r.freq === 'WEEKLY') {
    next = nextAfter({ ...r, until: undefined }, completedOn, completedOn);
  } else if (r.freq === 'MONTHLY' && r.byMonthDay === undefined && !r.byNthDay) {
    next = done.plus({ months: r.interval }).toISODate();
  } else if (r.freq === 'MONTHLY') {
    const monthStart = done.startOf('month').plus({ months: r.interval }).toISODate()!;
    const plain = { ...r, interval: 1, until: undefined };
    next = firstOnOrAfter(plain, monthStart, monthStart);
  } else {
    next = done.plus({ years: r.interval }).toISODate();
  }
  if (next === null) return null;
  return r.until !== undefined && next > r.until ? null : next;
}

/** True if the completion that makes `repeatCount + 1` completions reaches the rule's COUNT. */
export function endsWithCompletion(rule: Rule | string, repeatCount: number): boolean {
  const r = toRule(rule);
  return r.count !== undefined && repeatCount + 1 >= r.count;
}

/**
 * Tests only: `nextAfter` / `firstOnOrAfter` without the fast-forward (rrule walks from `start`), to check
 * that the fast-forward changes no result.
 */
export function naiveOccurrence(
  rule: Rule | string,
  start: string,
  ref: string,
  inclusive: boolean,
): string | null {
  const next = toRRule(toRule(rule), start, ref, false).after(toDate(ref), inclusive);
  return next === null ? null : fromDate(next);
}
