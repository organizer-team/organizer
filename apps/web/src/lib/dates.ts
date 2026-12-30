import { nb } from './format.ts';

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
 * `2027-03-04` → "4 Mar" (the mockups' day-month order; month name in the device locale; the year
 * added when it is not this year: "4 Mar 2028").
 */
export function formatDate(date: string, now = new Date()): string {
  const value = fromDate(date);
  const p = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).formatToParts(
    value,
  );
  const get = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? '';
  const base = `${get('day')} ${strip(get('month'))}`;
  return nb(value.getFullYear() === now.getFullYear() ? base : `${base} ${value.getFullYear()}`);
}

/** Short weekday of a date in the device locale: "Sat". */
export function weekdayShort(date: string): string {
  return strip(new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(fromDate(date)));
}

/** `2026-12-18` → "Thu 18 Dec" (the date button text of the task sheet). */
export function formatWeekdayDate(date: string, now = new Date()): string {
  return nb(`${weekdayShort(date)} ${formatDate(date, now)}`);
}

/**
 * A due date as the lists show it: "Today", "Tomorrow", the weekday within the coming week ("Sat"),
 * else "19 Dec" (past dates too).
 */
export function formatDue(date: string, now = new Date()): string {
  const n = daysFromToday(date, now);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n > 1 && n < 7) return weekdayShort(date);
  return formatDate(date, now);
}

/** The local time of an instant (device zone) as "14:05": 24-hour, as everywhere in the app. */
export function formatTime24(at: Date | string | number): string {
  const d = at instanceof Date ? at : new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
