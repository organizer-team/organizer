import type { Occurrence } from '@organizer/shared';
import { addDays, atMinutes, minutesBetween, minutesOf, toLocal } from './time.ts';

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
}

export interface Placed extends Segment {
  /** Column inside its overlap group, and the group's column count. */
  col: number;
  cols: number;
}

export const occurrenceId = (o: Pick<Occurrence, 'eventId' | 'key'>) => `${o.eventId}|${o.key}`;

/**
 * Whether an occurrence goes to the top band: all-day, or timed and longer than one local day (it
 * covers more than one date; an end at midnight belongs to the day before).
 */
export function isBandOccurrence(o: Occurrence, zone?: string): boolean {
  if (o.allDay) return true;
  const start = toLocal(o.startsAt, zone);
  const end = toLocal(o.endsAt, zone);
  const lastDay =
    minutesOf(end) === 0 && end > start ? addDays(end.slice(0, 10), -1) : end.slice(0, 10);
  return lastDay > start.slice(0, 10);
}

/** The timed segments of one-day occurrences on `days` (device zone). */
export function timedSegments(events: Occurrence[], days: string[], zone?: string): Segment[] {
  const out: Segment[] = [];
  for (const o of events) {
    if (isBandOccurrence(o, zone)) continue;
    const start = toLocal(o.startsAt, zone);
    const end = toLocal(o.endsAt, zone);
    const date = start.slice(0, 10);
    if (!days.includes(date)) continue;
    const startMin = minutesOf(start);
    const endMin = Math.min(startMin + Math.max(minutesBetween(start, end), 0), 1440);
    out.push({ id: occurrenceId(o), occurrence: o, date, startMin, endMin, start, end });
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
}

/** The band entries of `days`: all-day and multi-day occurrences clipped to the range. */
export function bandItems(events: Occurrence[], days: string[], zone?: string): BandItem[] {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return [];
  const out: BandItem[] = [];
  for (const o of events) {
    if (!isBandOccurrence(o, zone)) continue;
    let from: string;
    let to: string;
    if (o.allDay) {
      from = o.startDate ?? o.startsAt.slice(0, 10);
      to = o.endDate ?? from;
    } else {
      const start = toLocal(o.startsAt, zone);
      const end = toLocal(o.endsAt, zone);
      from = start.slice(0, 10);
      to = minutesOf(end) === 0 ? addDays(end.slice(0, 10), -1) : end.slice(0, 10);
    }
    if (to < first || from > last) continue;
    out.push({
      id: occurrenceId(o),
      occurrence: o,
      from: from < first ? first : from,
      to: to > last ? last : to,
    });
  }
  return out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.id < b.id ? -1 : 1));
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
