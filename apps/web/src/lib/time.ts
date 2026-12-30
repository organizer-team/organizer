import { instantToLocal, localToInstant } from '@organizer/rules';
import { deviceTimeZone } from './dates.ts';
import { nb } from './format.ts';

// Date and wall-clock helpers of the Agenda, the Calendar and the event panel (plan section 5, step 5).
// Local date-times are `YYYY-MM-DDTHH:mm` strings in a named zone (the device's unless given); the
// arithmetic on them is floating (no zone), the zone code of `@organizer/rules` converts.

export type WeekStart = 'monday' | 'sunday' | 'saturday';

const pad = (n: number) => String(n).padStart(2, '0');

function utcDate(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** `date` plus `n` days (`YYYY-MM-DD`). */
export function addDays(date: string, n: number): string {
  const d = utcDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
}

/** Whole days from `a` to `b`. */
export function daysBetween(a: string, b: string): number {
  return Math.round((utcDate(b).getTime() - utcDate(a).getTime()) / 86_400_000);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayIndex(date: string): number {
  return utcDate(date).getUTCDay();
}

const startIndex: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

/** The first day of the week containing `date`. */
export function startOfWeek(date: string, weekStart: WeekStart = 'monday'): string {
  const back = (weekdayIndex(date) - startIndex[weekStart] + 7) % 7;
  return addDays(date, -back);
}

/** The first of the month of `date`. */
export function startOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** The same day `n` months later (clamped to the month's last day). */
export function addMonths(date: string, n: number): string {
  const d = utcDate(startOfMonth(date));
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(Number(date.slice(8, 10)), last);
  return `${isoDate(d).slice(0, 8)}${pad(day)}`;
}

/** Minutes since midnight of a local date-time. */
export function minutesOf(local: string): number {
  return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

/** The local date-time of `date` at `minutes` since midnight (may roll into the next days). */
export function atMinutes(date: string, minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const m = minutes - days * 1440;
  return `${addDays(date, days)}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** A local date-time plus `n` minutes (floating). */
export function addMinutes(local: string, n: number): string {
  return atMinutes(local.slice(0, 10), minutesOf(local) + n);
}

/** Minutes from local `a` to local `b` (floating). */
export function minutesBetween(a: string, b: string): number {
  return daysBetween(a.slice(0, 10), b.slice(0, 10)) * 1440 + minutesOf(b) - minutesOf(a);
}

/** The wall clock of an instant in `zone` (default: the device's). */
export function toLocal(at: string | Date, zone = deviceTimeZone()): string {
  return instantToLocal(typeof at === 'string' ? new Date(at) : at, zone);
}

/** The instant of a wall clock in `zone`. */
export function toInstant(local: string, zone = deviceTimeZone()): Date {
  return localToInstant(local, zone);
}

/** A wall clock in zone `from` as the wall clock of the same instant in zone `to`. */
export function convertLocal(local: string, from: string, to: string): string {
  return from === to ? local : toLocal(toInstant(local, from), to);
}

/** The next full hour after `now` (device clock) and one hour later: a new event's default. */
export function nextHourRange(
  now = new Date(),
  zone = deviceTimeZone(),
  today?: string,
): { start: string; end: string } {
  const local = toLocal(now, zone);
  let start = atMinutes(local.slice(0, 10), (Math.floor(minutesOf(local) / 60) + 1) * 60);
  // the caller's "today" wins when the clock's date differs (a day boundary between the two reads)
  if (today && start.slice(0, 10) !== today && local.slice(0, 10) !== today)
    start = `${today}T${start.slice(11)}`;
  return { start, end: addMinutes(start, 60) };
}

/** Rounds minutes to the nearest multiple of `step`. */
export function snap(minutes: number, step = 15): number {
  return Math.round(minutes / step) * step;
}

/** "9:30 AM" of a local date-time. */
export function formatTime(local: string): string {
  const h = Number(local.slice(11, 13));
  const m = local.slice(14, 16);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return nb(`${hour}:${m} ${h < 12 ? 'AM' : 'PM'}`);
}

/** "Mon, Dec 28" of a date. */
export function formatDay(date: string): string {
  return nb(
    utcDate(date).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  );
}

/** "December 2026" of a date. */
export function formatMonth(date: string): string {
  return nb(
    utcDate(date).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  );
}

/** Milliseconds from `now` until the next local midnight of the device. */
export function msUntilMidnight(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(next.getTime() - now.getTime(), 1000);
}

export const isDate = (v: string | null): v is string =>
  v !== null && /^\d{4}-\d{2}-\d{2}$/.test(v);
