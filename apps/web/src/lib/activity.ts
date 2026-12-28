import type { ActivityEntry, ActivityKind } from '@organizer/shared';
import { formatWeekdayDate, todayLocal } from './dates.ts';
import { addDays } from './time.ts';

// Activity (ADR-028, AC-01 to AC-05): the per-device filters, the query they make and the grouping of
// the feed by local day.

export type ActivityPeriod = 'any' | 'today' | 'week' | 'month' | 'custom';

export interface ActivityFilters {
  /** `space`: the current space; `all`: every space I am a member of. */
  scope: 'space' | 'all';
  /** `me`, `everyone` or a list of user ids (members and former members). */
  who: 'me' | 'everyone' | string[];
  types: ActivityKind[];
  period: ActivityPeriod;
  /** Custom period: `from` and `to` inclusive local dates. */
  from: string | null;
  to: string | null;
}

export const ACTIVITY_KINDS: { value: ActivityKind; label: string }[] = [
  { value: 'completion', label: 'Completions' },
  { value: 'created', label: 'Created' },
  { value: 'edited', label: 'Edits' },
  { value: 'link', label: 'Links' },
  { value: 'trash', label: 'Trash and restore' },
  { value: 'archive', label: 'Archive and unarchive' },
];

export const DEFAULT_ACTIVITY_FILTERS: ActivityFilters = {
  scope: 'space',
  who: 'me',
  types: ['completion'],
  period: 'any',
  from: null,
  to: null,
};

export const ACTIVITY_PREFS_KEY = 'organizer.activity.filters';

const KINDS = ACTIVITY_KINDS.map((k) => k.value);
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A stored value as filters (anything unknown falls back to the default of that filter). */
export function parseActivityFilters(raw: unknown): ActivityFilters {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_ACTIVITY_FILTERS;
  const types = Array.isArray(r.types)
    ? KINDS.filter((k) => (r.types as unknown[]).includes(k))
    : d.types;
  const who =
    r.who === 'me' || r.who === 'everyone'
      ? r.who
      : Array.isArray(r.who) &&
          r.who.length > 0 &&
          r.who.every((x) => typeof x === 'string' && UUID.test(x))
        ? (r.who as string[])
        : d.who;
  const period = (['any', 'today', 'week', 'month', 'custom'] as const).find((p) => p === r.period);
  const from = isDate(r.from) ? r.from : null;
  const to = isDate(r.to) ? r.to : null;
  const custom = period === 'custom' && from !== null && to !== null && from <= to;
  return {
    scope: r.scope === 'all' ? 'all' : 'space',
    who,
    types: types.length > 0 ? types : d.types,
    period: period === undefined || (period === 'custom' && !custom) ? 'any' : period,
    from: custom ? from : null,
    to: custom ? to : null,
  };
}

/** Whether the filters differ from the defaults ("Reset to default" is shown). */
export function isDefaultActivityFilters(f: ActivityFilters): boolean {
  const d = DEFAULT_ACTIVITY_FILTERS;
  return (
    f.scope === d.scope &&
    f.who === d.who &&
    f.period === d.period &&
    f.types.length === d.types.length &&
    f.types.every((t) => d.types.includes(t))
  );
}

/** The local date range `[from, to)` of a period (null: any time). */
export function periodRange(
  f: Pick<ActivityFilters, 'period' | 'from' | 'to'>,
  now = new Date(),
): { from: string; to: string } | null {
  const today = todayLocal(now);
  const tomorrow = addDays(today, 1);
  switch (f.period) {
    case 'today':
      return { from: today, to: tomorrow };
    case 'week':
      return { from: addDays(today, -6), to: tomorrow };
    case 'month':
      return { from: addDays(today, -29), to: tomorrow };
    case 'custom':
      return f.from && f.to ? { from: f.from, to: addDays(f.to, 1) } : null;
    default:
      return null;
  }
}

/** The query string of `GET /api/activity` (without limit and cursor). */
export function activityParams(
  f: ActivityFilters,
  spaceId: string,
  tz: string,
  now = new Date(),
): URLSearchParams {
  const p = new URLSearchParams();
  if (f.scope === 'all') p.set('allSpaces', 'true');
  else p.set('spaceId', spaceId);
  if (f.who === 'me') p.set('who', 'me');
  else if (Array.isArray(f.who)) p.set('who', f.who.join(','));
  if (f.types.length < KINDS.length) p.set('types', f.types.join(','));
  const range = periodRange(f, now);
  if (range) {
    p.set('from', range.from);
    p.set('to', range.to);
    p.set('tz', tz);
  }
  return p;
}

export interface ActivityDay {
  date: string;
  label: string;
  today: boolean;
  entries: ActivityEntry[];
}

/**
 * The entries of every loaded page (newest first) grouped by local day: a day that continues on the
 * next page stays one group. Labels "Today · Sun 27 Dec", "Yesterday · Sat 26 Dec", "Thu 24 Dec".
 */
export function groupByDay(entries: readonly ActivityEntry[], now = new Date()): ActivityDay[] {
  const today = todayLocal(now);
  const yesterday = addDays(today, -1);
  const days: ActivityDay[] = [];
  for (const e of entries) {
    const date = todayLocal(new Date(e.at));
    let day = days.at(-1);
    if (day?.date !== date) {
      const text = formatWeekdayDate(date, now);
      day = {
        date,
        today: date === today,
        label:
          date === today ? `Today · ${text}` : date === yesterday ? `Yesterday · ${text}` : text,
        entries: [],
      };
      days.push(day);
    }
    day.entries.push(e);
  }
  return days;
}
