import { parseRule, WEEKDAYS } from '@organizer/rules';
import { nthOf, weekdayOf } from './repeat.ts';

// A recurring event's occurrence moved to another day with "All events" or "This and following":
// the rule's day must follow, else the moved occurrence is no longer an occurrence of the rule.

/** The rule cannot follow the move (an Nth weekday that would become a fifth one). */
export class RuleShiftRefused extends Error {
  constructor() {
    super('rule_shift_refused');
  }
}

/**
 * The rule after moving an occurrence from date `from` to date `to` (event zone, `YYYY-MM-DD`):
 * WEEKLY with BYDAY: the moved weekday is replaced (the others kept); MONTHLY BYMONTHDAY: the new day;
 * MONTHLY Nth weekday: the new weekday; N kept while the week of the month is the same, else the new
 * N; -1 kept only when the target is the last of its weekday in the month (a fifth week: -1 only when
 * the rule already said -1, else `RuleShiftRefused`). Other rules, or
 * the same date: unchanged (null).
 */
export function shiftRule(rule: string, from: string, to: string): string | null {
  if (from === to) return null;
  const parsed = parseRule(rule);
  if (!parsed.ok) return null;
  const r = parsed.rule;
  const parts = rule.split(';');
  const set = (key: string, value: string) =>
    parts.map((p) => (p.startsWith(`${key}=`) ? `${key}=${value}` : p)).join(';');
  if (r.freq === 'WEEKLY' && r.byDay) {
    const fromDay = weekdayOf(from);
    const toDay = weekdayOf(to);
    if (fromDay === toDay) return null;
    const days = new Set(r.byDay.filter((d) => d !== fromDay));
    days.add(toDay);
    return set('BYDAY', WEEKDAYS.filter((d) => days.has(d)).join(','));
  }
  if (r.freq === 'MONTHLY' && r.byMonthDay !== undefined) {
    const day = Number(to.slice(8, 10));
    return day === r.byMonthDay ? null : set('BYMONTHDAY', String(day));
  }
  if (r.freq === 'MONTHLY' && r.byNthDay) {
    const week = (d: string) => Math.ceil(Number(d.slice(8, 10)) / 7);
    const isLast = (d: string) => {
      const [y, m] = [Number(d.slice(0, 4)), Number(d.slice(5, 7))];
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return Number(d.slice(8, 10)) + 7 > daysInMonth;
    };
    let n = r.byNthDay.n;
    if (n === -1 && isLast(to)) {
      // still the last of its weekday
    } else if (n === -1 || week(from) !== week(to)) {
      const next = nthOf(to);
      if (next === -1 && n !== -1) throw new RuleShiftRefused();
      n = next;
    }
    const value = `${n}${weekdayOf(to)}`;
    return value === `${r.byNthDay.n}${r.byNthDay.day}` ? null : set('BYDAY', value);
  }
  return null;
}
