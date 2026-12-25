import type { RepeatMode } from '@organizer/shared';
import {
  firstOnOrAfter,
  nextAfter,
  nextFromCompletion,
  parseRule,
  WEEKDAYS,
  type Weekday,
} from '@organizer/rules';

// The repeat editor's model (TK-09–TK-11): a draft edited in the panel, turned into the RRULE subset
// of tasks (`@organizer/rules` grammar, dates only) when "Done" is pressed.

export type Frequency = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';
export type CustomUnit = 'days' | 'weeks' | 'months' | 'years';
export type MonthlyBy = 'day' | 'nth';
export type EndKind = 'never' | 'date' | 'count';

export interface RepeatDraft {
  frequency: Frequency;
  /** Weekly (and custom weeks): the weekdays. */
  weekdays: Weekday[];
  /** Monthly: "On day 18" (`day`) or "On the third Friday" (`nth`), both from the anchor date. */
  monthlyBy: MonthlyBy;
  /** Custom: every `interval` `unit`. */
  interval: number;
  unit: CustomUnit;
  mode: RepeatMode;
  end: EndKind;
  /** End on date `YYYY-MM-DD`. */
  until: string;
  /** End after N times. */
  count: number;
}

export const weekdayLabels: Record<Weekday, string> = {
  MO: 'Mon',
  TU: 'Tue',
  WE: 'Wed',
  TH: 'Thu',
  FR: 'Fri',
  SA: 'Sat',
  SU: 'Sun',
};

export const modeLabels: Record<RepeatMode, string> = {
  by_schedule: 'By schedule',
  from_completion: 'From completion',
  ask: 'Ask me',
};

const ordinals = ['first', 'second', 'third', 'fourth'];

function parts(date: string): { y: number; m: number; d: number } {
  const [y, m, d] = date.split('-').map(Number);
  return { y: y ?? 1970, m: m ?? 1, d: d ?? 1 };
}

/** The weekday of a date `YYYY-MM-DD`. */
export function weekdayOf(date: string): Weekday {
  const { y, m, d } = parts(date);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return WEEKDAYS[(js + 6) % 7]!;
}

/** Which occurrence of its weekday in the month the date is: 1–4, or -1 for a fifth (the last). */
export function nthOf(date: string): number {
  const n = Math.ceil(parts(date).d / 7);
  return n > 4 ? -1 : n;
}

export function monthlyLabels(anchor: string): { day: string; nth: string } {
  const n = nthOf(anchor);
  const day = new Date(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(weekdayOf(anchor))));
  const name = day.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return {
    day: `On day ${parts(anchor).d}`,
    nth: `On the ${n === -1 ? 'last' : ordinals[n - 1]} ${name}`,
  };
}

/** The editor's starting state for a task (its stored rule, or none). */
export function draftFromTask(
  task: { repeatRule: string | null; repeatMode: RepeatMode },
  anchor: string,
): RepeatDraft {
  const base: RepeatDraft = {
    frequency: 'none',
    weekdays: [weekdayOf(anchor)],
    monthlyBy: 'day',
    interval: 2,
    unit: 'days',
    mode: task.repeatMode,
    end: 'never',
    until: '',
    count: 5,
  };
  if (!task.repeatRule) return base;
  const parsed = parseRule(task.repeatRule);
  if (!parsed.ok) return base;
  const r = parsed.rule;
  const end: Pick<RepeatDraft, 'end' | 'until' | 'count'> =
    r.until !== undefined
      ? { end: 'date', until: r.until, count: base.count }
      : r.count !== undefined
        ? { end: 'count', until: '', count: r.count }
        : { end: 'never', until: '', count: base.count };
  const unit: Record<string, CustomUnit> = {
    DAILY: 'days',
    WEEKLY: 'weeks',
    MONTHLY: 'months',
    YEARLY: 'years',
  };
  const weekdays = r.byDay ?? base.weekdays;
  const monthlyBy: MonthlyBy = r.byNthDay ? 'nth' : 'day';
  if (r.interval > 1)
    return {
      ...base,
      ...end,
      frequency: 'custom',
      interval: r.interval,
      unit: unit[r.freq]!,
      weekdays,
      monthlyBy,
    };
  const frequency: Record<string, Frequency> = {
    DAILY: 'daily',
    WEEKLY: 'weekly',
    MONTHLY: 'monthly',
    YEARLY: 'yearly',
  };
  return { ...base, ...end, frequency: frequency[r.freq]!, weekdays, monthlyBy };
}

/**
 * The RRULE of a draft (null: does not repeat). Monthly days come from `anchor`. `timedUntil`: the
 * end date is written as a local date-time at the end of that day (`YYYYMMDDT235959`, timed events).
 */
export function ruleFromDraft(
  draft: RepeatDraft,
  anchor: string,
  timedUntil = false,
): string | null {
  if (draft.frequency === 'none') return null;
  const freq =
    draft.frequency === 'custom'
      ? { days: 'DAILY', weeks: 'WEEKLY', months: 'MONTHLY', years: 'YEARLY' }[draft.unit]
      : { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' }[draft.frequency];
  const out = [`FREQ=${freq}`];
  if (draft.frequency === 'custom' && draft.interval > 1) out.push(`INTERVAL=${draft.interval}`);
  if (freq === 'WEEKLY' && draft.weekdays.length > 0) {
    const days = WEEKDAYS.filter((d) => draft.weekdays.includes(d));
    out.push(`BYDAY=${days.join(',')}`);
  }
  if (freq === 'MONTHLY') {
    if (draft.monthlyBy === 'nth') out.push(`BYDAY=${nthOf(anchor)}${weekdayOf(anchor)}`);
    else out.push(`BYMONTHDAY=${parts(anchor).d}`);
  }
  if (draft.end === 'date' && draft.until)
    out.push(`UNTIL=${draft.until.replaceAll('-', '')}${timedUntil ? 'T235959' : ''}`);
  if (draft.end === 'count') out.push(`COUNT=${Math.min(Math.max(draft.count, 1), 1000)}`);
  return out.join(';');
}

/**
 * The next `n` due dates of a rule (device time zone: "today" is the local date). By schedule (the
 * default): the first on or after the anchor (the due date, else today) and the following ones. From
 * completion: as if completed today, each next date one rule step after the previous one. Ask me has
 * no dates (the user picks each one): `[]`. COUNT limits the number.
 */
export function previewDates(
  rule: string,
  anchor: string,
  today: string,
  n = 3,
  mode: RepeatMode = 'by_schedule',
): string[] {
  const parsed = parseRule(rule);
  if (!parsed.ok || mode === 'ask') return [];
  const limit = Math.min(n, parsed.rule.count ?? n);
  if (mode === 'from_completion') {
    const out: string[] = [];
    let next = nextFromCompletion(rule, today);
    while (next !== null && out.length < limit) {
      out.push(next);
      next = nextFromCompletion(rule, next);
    }
    return out;
  }
  const from = anchor < today ? today : anchor;
  const out: string[] = [];
  let next = firstOnOrAfter(rule, anchor, from);
  while (next !== null && out.length < limit) {
    out.push(next);
    next = nextAfter(rule, anchor, next);
  }
  return out;
}

/** A short text of a rule for the panel ("Weekly on Mon, Wed", "Every 2 weeks", …). */
export function describeRule(rule: string | null): string {
  if (!rule) return 'Does not repeat';
  const parsed = parseRule(rule);
  if (!parsed.ok) return 'Repeats';
  const r = parsed.rule;
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[r.freq];
  let text =
    r.interval > 1
      ? `Every ${r.interval} ${unit}s`
      : { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' }[r.freq];
  if (r.byDay) text += ` on ${r.byDay.map((d) => weekdayLabels[d]).join(', ')}`;
  if (r.byMonthDay !== undefined) text += ` on day ${r.byMonthDay}`;
  if (r.byNthDay) {
    const which = r.byNthDay.n === -1 ? 'last' : ordinals[r.byNthDay.n - 1];
    text += ` on the ${which} ${weekdayLabels[r.byNthDay.day]}`;
  }
  if (r.until) text += `, until ${r.until}`;
  if (r.count !== undefined) text += `, ${r.count} times`;
  return text;
}
