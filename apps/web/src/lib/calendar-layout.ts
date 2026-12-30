import type { Occurrence } from '@organizer/shared';
import { addDays, atMinutes, daysBetween, minutesBetween, minutesOf, toLocal } from './time.ts';

// The Calendar's pure layout (plan section 5, step 5): timed occurrences cut into per-day segments
// in the device zone, overlaps side by side, all-day and multi-day occurrences in the top band.

export interface Segment {
  /** `eventId|key`: one occurrence. */
  id: string;
  occurrence: Occurrence;
  /** The day the segment is drawn on. */
  date: string;
  /** Minutes since that day's midnight (0–1440). */
  startMin: number;
  endMin: number;
  /** The occurrence's whole local start and end (device zone). */
  start: string;
  end: string;
  /** The segment's index among the occurrence's days (0: the first day) and their count. */
  part: number;
  parts: number;
}

export interface Placed extends Segment {
  /** Column inside its overlap group, and the group's column count. */
  col: number;
  cols: number;
}

export const occurrenceId = (o: Pick<Occurrence, 'eventId' | 'key'>) => `${o.eventId}|${o.key}`;

/**
 * Whether an occurrence goes to the top band (the All day row): all-day occurrences only. A timed
 * occurrence longer than one local day is split into one time-grid segment per day (2026-12-30).
 */
export function isBandOccurrence(o: Occurrence): boolean {
  return o.allDay;
}

/** The last local day a timed range covers (an end at midnight belongs to the day before). */
export function lastDayOf(start: string, end: string): string {
  return minutesOf(end) === 0 && end > start ? addDays(end.slice(0, 10), -1) : end.slice(0, 10);
}

/**
 * The per-day segments of one timed range (device-local `start` and `end`) on `days`: the first
 * day from its start, the days between whole, the last until its end (Tue 17:45 – Wed 00:45:
 * Tue 17:45–24:00 and Wed 00:00–00:45).
 */
export function splitRange(
  o: Occurrence,
  start: string,
  end: string,
  days: string[],
  id = occurrenceId(o),
): Segment[] {
  const first = start.slice(0, 10);
  const last = end > start ? lastDayOf(start, end) : first;
  const count = daysBetween(first, last) + 1;
  const out: Segment[] = [];
  for (let i = 0; i < count; i += 1) {
    const date = addDays(first, i);
    if (!days.includes(date)) continue;
    const startMin = i === 0 ? minutesOf(start) : 0;
    const endMin =
      i === count - 1
        ? count === 1
          ? Math.min(startMin + Math.max(minutesBetween(start, end), 0), 1440)
          : minutesOf(end) === 0
            ? 1440
            : minutesOf(end)
        : 1440;
    out.push({ id, occurrence: o, date, startMin, endMin, start, end, part: i, parts: count });
  }
  return out;
}

/** The timed segments of `days` (device zone): one per covered day of each timed occurrence. */
export function timedSegments(events: Occurrence[], days: string[], zone?: string): Segment[] {
  const out: Segment[] = [];
  for (const o of events) {
    if (o.allDay) continue;
    out.push(...splitRange(o, toLocal(o.startsAt, zone), toLocal(o.endsAt, zone), days));
  }
  return out;
}

/**
 * Side-by-side layout of one day's segments: overlapping segments (transitively) form a group whose
 * width is split into as many columns as needed; each segment takes the first free column.
 * A zero-length segment counts as 15 minutes.
 */
export function layoutDay(segments: Segment[]): Placed[] {
  const sorted = [...segments].sort(
    (a, b) => a.startMin - b.startMin || b.endMin - a.endMin || (a.id < b.id ? -1 : 1),
  );
  const out: Placed[] = [];
  let group: Placed[] = [];
  let columns: number[] = [];
  let groupEnd = -1;
  const flush = () => {
    for (const p of group) p.cols = columns.length;
    group = [];
    columns = [];
  };
  for (const s of sorted) {
    const end = Math.max(s.endMin, s.startMin + 15);
    if (s.startMin >= groupEnd) {
      flush();
      groupEnd = -1;
    }
    let col = columns.findIndex((e) => e <= s.startMin);
    if (col === -1) {
      col = columns.length;
      columns.push(end);
    } else columns[col] = end;
    const placed: Placed = { ...s, col, cols: 1 };
    group.push(placed);
    out.push(placed);
    groupEnd = Math.max(groupEnd, end);
  }
  flush();
  return out;
}

export interface BandItem {
  id: string;
  occurrence: Occurrence;
  /** First and last shown date within the range. */
  from: string;
  to: string;
  /** The occurrence starts before / ends after the shown days (the bar continues). */
  startsBefore?: boolean;
  endsAfter?: boolean;
}

/** The band entries of `days`: all-day occurrences clipped to the range. */
export function bandItems(events: Occurrence[], days: string[]): BandItem[] {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return [];
  const out: BandItem[] = [];
  for (const o of events) {
    if (!o.allDay) continue;
    const from = o.startDate ?? o.startsAt.slice(0, 10);
    const to = o.endDate ?? from;
    if (to < first || from > last) continue;
    out.push({
      id: occurrenceId(o),
      occurrence: o,
      from: from < first ? first : from,
      to: to > last ? last : to,
      startsBefore: from < first,
      endsAfter: to > last,
    });
  }
  return out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.id < b.id ? -1 : 1));
}

export interface LanedBar extends BandItem {
  /** The bar's row inside its week (0: the top lane). */
  lane: number;
}

/**
 * The bars of one week (Month, the All day row): all-day occurrences clipped to `days`, each in the
 * first lane free over its days, so a multi-day bar spans its columns and continues on the next
 * week's row.
 */
export function lanedBars(events: Occurrence[], days: string[]): LanedBar[] {
  const lanes: string[][] = [];
  return bandItems(events, days).map((b) => {
    let lane = lanes.findIndex((l) => l.every((d) => d < b.from || d > b.to));
    if (lane === -1) {
      lane = lanes.length;
      lanes.push([]);
    }
    for (let d = b.from; d <= b.to; d = addDays(d, 1)) lanes[lane]!.push(d);
    return { ...b, lane };
  });
}

/** The dates of `n` days from `start`. */
export function daysFrom(start: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addDays(start, i));
}

/** A segment moved by whole days and minutes (floating, device zone): its new start and end. */
export function movedRange(
  seg: Pick<Segment, 'start' | 'end'>,
  deltaMinutes: number,
  resize = false,
): { start: string; end: string } {
  const startMin = minutesOf(seg.start) + (resize ? 0 : deltaMinutes);
  const start = atMinutes(seg.start.slice(0, 10), startMin);
  const length = minutesBetween(seg.start, seg.end) + (resize ? deltaMinutes : 0);
  return { start, end: atMinutes(start.slice(0, 10), minutesOf(start) + Math.max(length, 15)) };
}
