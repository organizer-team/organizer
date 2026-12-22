import { instantToLocal, localToInstant } from '@organizer/rules';

/**
 * The local days of a viewer (NV-13 c12, EV-04): today's date in `tz` at `now` and the instants of
 * local midnight of today, tomorrow and the day after, by the expansion's zone code
 * (`@organizer/rules`, never `at time zone`). Used by the Agenda and the list cards.
 */
export interface LocalDay {
  now: Date;
  today: string;
  tomorrow: string;
  todayStart: Date;
  tomorrowStart: Date;
  dayAfterStart: Date;
}

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` plus `n` days. */
export const addDays = (d: string, n: number): string =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Whole days from date `a` to date `b` (`YYYY-MM-DD`). */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

export function localDay(tz: string, nowMs = Date.now()): LocalDay {
  const now = new Date(nowMs);
  const today = instantToLocal(now, tz).slice(0, 10);
  const tomorrow = addDays(today, 1);
  return {
    now,
    today,
    tomorrow,
    todayStart: localToInstant(`${today}T00:00`, tz),
    tomorrowStart: localToInstant(`${tomorrow}T00:00`, tz),
    dayAfterStart: localToInstant(`${addDays(today, 2)}T00:00`, tz),
  };
}
