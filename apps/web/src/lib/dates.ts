import type { DateFormat, TimeFormat } from '@organizer/shared';
import { useSyncExternalStore } from 'react';
import { nb } from './format.ts';

export interface DateTimeFormatPrefs {
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

let currentPrefs: DateTimeFormatPrefs = { dateFormat: 'dmy', timeFormat: '24h' };
const listeners = new Set<() => void>();

/** Returns the active user date/time format preferences. */
export function getDateTimeFormat(): DateTimeFormatPrefs {
  return currentPrefs;
}

/** Updates the active date/time format preferences and notifies subscribers. */
export function setDateTimeFormat(next: Partial<DateTimeFormatPrefs>): void {
  const dateFormat = next.dateFormat ?? currentPrefs.dateFormat;
  const timeFormat = next.timeFormat ?? currentPrefs.timeFormat;
  if (dateFormat === currentPrefs.dateFormat && timeFormat === currentPrefs.timeFormat) return;
  currentPrefs = { dateFormat, timeFormat };
  for (const l of listeners) l();
}

/** Subscribes to the active date/time format preferences. */
export function useDateTimeFormat(): DateTimeFormatPrefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getDateTimeFormat,
    getDateTimeFormat,
  );
}

/** The device's IANA zone (sent as `tz`). */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Today's local date `YYYY-MM-DD`. */
export function todayLocal(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const strip = (s: string) => s.replace(/\.$/, '');

function fromDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** Whole local days from `now`'s date to `date` (negative in the past). */
export function daysFromToday(date: string, now = new Date()): number {
  const a = fromDate(date);
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round(
    (Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) -
      Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) /
      86_400_000,
  );
}

/**
 * Formats a `YYYY-MM-DD` date according to `fmt` (defaults to the user's `dateFormat` preference):
 * - `dmy`: "4 Mar" (or "4 Mar 2028" when not this year)
 * - `mdy`: "Mar 4" (or "Mar 4, 2028" when not this year)
 * - `iso`: "2027-03-04"
 */
export function formatDate(
  date: string,
  now = new Date(),
  fmt: DateFormat = currentPrefs.dateFormat,
): string {
  if (fmt === 'iso') return date;
  const value = fromDate(date);
  const p = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).formatToParts(
    value,
  );
  const get = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? '';
  const day = get('day');
  const month = strip(get('month'));
  const sameYear = value.getFullYear() === now.getFullYear();
  if (fmt === 'mdy') {
    const base = `${month} ${day}`;
    return nb(sameYear ? base : `${base}, ${value.getFullYear()}`);
  }
  const base = `${day} ${month}`;
  return nb(sameYear ? base : `${base} ${value.getFullYear()}`);
}

/**
 * Formats a `YYYY-MM-DD` date without year (for compact headings/lists):
 * - `dmy`: "4 Mar"
 * - `mdy`: "Mar 4"
 * - `iso`: "2027-03-04"
 */
export function formatDateShort(date: string, fmt: DateFormat = currentPrefs.dateFormat): string {
  if (fmt === 'iso') return date;
  const value = fromDate(date);
  const p = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).formatToParts(
    value,
  );
  const get = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? '';
  const day = get('day');
  const month = strip(get('month'));
  if (fmt === 'mdy') return nb(`${month} ${day}`);
  return nb(`${day} ${month}`);
}

/** `2026-12-18` → "Thu 18 Dec" (dmy), "Thu Dec 18" (mdy), or "Thu 2026-12-18" (iso) without year. */
export function formatWeekdayDateShort(
  date: string,
  fmt: DateFormat = currentPrefs.dateFormat,
): string {
  return nb(`${weekdayShort(date)} ${formatDateShort(date, fmt)}`);
}

/** Short weekday of a date in the device locale: "Sat". */
export function weekdayShort(date: string): string {
  return strip(new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(fromDate(date)));
}

/** `2026-12-18` → "Thu 18 Dec" (or "Thu Dec 18" / "Thu 2026-12-18"). */
export function formatWeekdayDate(
  date: string,
  now = new Date(),
  fmt: DateFormat = currentPrefs.dateFormat,
): string {
  return nb(`${weekdayShort(date)} ${formatDate(date, now, fmt)}`);
}

/**
 * A due date as the lists show it: "Today", "Tomorrow", the weekday within the coming week ("Sat"),
 * else formatted via `formatDate`.
 */
export function formatDue(
  date: string,
  now = new Date(),
  fmt: DateFormat = currentPrefs.dateFormat,
): string {
  const n = daysFromToday(date, now);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n > 1 && n < 7) return weekdayShort(date);
  return formatDate(date, now, fmt);
}

/**
 * Formats a `YYYY-MM-DD` date with the year always included:
 * - `dmy`: "4 Mar 2027"
 * - `mdy`: "Mar 4, 2027"
 * - `iso`: "2027-03-04"
 */
export function formatDateFull(date: string, fmt: DateFormat = currentPrefs.dateFormat): string {
  if (fmt === 'iso') return date;
  const value = fromDate(date);
  const p = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).formatToParts(
    value,
  );
  const get = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? '';
  const day = get('day');
  const month = strip(get('month'));
  if (fmt === 'mdy') return nb(`${month} ${day}, ${value.getFullYear()}`);
  return nb(`${day} ${month} ${value.getFullYear()}`);
}

/** Formats an instant as date + time in the device zone, respecting `dateFormat` and `timeFormat`. */
export function formatDateTime(
  at: Date | string | number,
  prefs: DateTimeFormatPrefs = currentPrefs,
): string {
  const d = at instanceof Date ? at : new Date(at);
  return nb(
    `${formatDateFull(todayLocal(d), prefs.dateFormat)}, ${formatTime24(d, prefs.timeFormat)}`,
  );
}

/** The local time of an instant (device zone), respecting `timeFormat` (`24h` "14:05" or `12h` "2:05 PM"). */
export function formatTime24(
  at: Date | string | number,
  fmt: TimeFormat = currentPrefs.timeFormat,
): string {
  const d = at instanceof Date ? at : new Date(at);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  if (fmt === '12h') {
    const hour = h % 12 === 0 ? 12 : h % 12;
    return nb(`${hour}:${m} ${h < 12 ? 'AM' : 'PM'}`);
  }
  return `${String(h).padStart(2, '0')}:${m}`;
}
