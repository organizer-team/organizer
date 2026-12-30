import type { Occurrence } from '@organizer/shared';
import { describe, expect, it } from 'vitest';
import { viewRange } from '../pages/CalendarPage.tsx';
import {
  bandItems,
  daysFrom,
  isBandOccurrence,
  lanedBars,
  layoutDay,
  movedRange,
  timedSegments,
  type Segment,
} from './calendar-layout.ts';
import { addMonths, convertLocal, nextHourRange, startOfWeek, toInstant, toLocal } from './time.ts';

const BERLIN = 'Europe/Berlin';

function occ(n: number, start: string, end: string, over: Partial<Occurrence> = {}): Occurrence {
  return {
    eventId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    key: start.slice(0, 16),
    title: `Event ${n}`,
    startsAt: toInstant(start, BERLIN).toISOString(),
    endsAt: toInstant(end, BERLIN).toISOString(),
    allDay: false,
    timezone: BERLIN,
    recurring: false,
    modified: false,
    location: null,
    home: 'calendar',
    ...over,
  };
}

const seg = (id: string, startMin: number, endMin: number): Segment => ({
  id,
  occurrence: occ(1, '2026-12-28T00:00', '2026-12-28T01:00'),
  date: '2026-12-28',
  startMin,
  endMin,
  start: '',
  part: 0,
  parts: 1,
  end: '',
});

describe('overlap layout', () => {
  it('a lone event takes the whole width', () => {
    expect(layoutDay([seg('a', 60, 120)]).map((p) => [p.id, p.col, p.cols])).toEqual([['a', 0, 1]]);
  });

  it('overlapping events sit side by side; a later free slot is reused', () => {
    const placed = layoutDay([
      seg('a', 540, 600), // 9:00–10:00
      seg('b', 570, 660), // 9:30–11:00
      seg('c', 600, 630), // 10:00–10:30 (a's column is free again)
      seg('d', 720, 780), // 12:00 alone
    ]);
    const by = Object.fromEntries(placed.map((p) => [p.id, [p.col, p.cols]]));
    expect(by).toEqual({ a: [0, 2], b: [1, 2], c: [0, 2], d: [0, 1] });
  });

  it('three at once: three columns; touching events do not overlap', () => {
    const placed = layoutDay([
      seg('a', 600, 660),
      seg('b', 600, 660),
      seg('c', 630, 700),
      seg('e', 700, 760),
    ]);
    const by = Object.fromEntries(placed.map((p) => [p.id, [p.col, p.cols]]));
    expect(by).toEqual({ a: [0, 3], b: [1, 3], c: [2, 3], e: [0, 1] });
  });
});

describe('segments and band (device zone)', () => {
  const days = daysFrom('2026-12-28', 7);

  it('timed events become segments per day; only all-day events go to the band', () => {
    const timed = occ(1, '2026-12-28T09:30', '2026-12-28T10:45');
    const multi = occ(2, '2026-12-29T20:00', '2026-12-31T09:00');
    const allDay = occ(3, '2026-12-30T00:00', '2026-12-31T00:00', {
      allDay: true,
      startDate: '2026-12-30',
      endDate: '2027-01-05',
      startsAt: '2026-12-30T00:00:00.000Z',
      endsAt: '2027-01-06T00:00:00.000Z',
    });
    const midnight = occ(4, '2026-12-28T22:00', '2026-12-29T00:00');
    const segs = timedSegments([timed, multi, allDay, midnight], days, BERLIN);
    expect(
      segs.map((s) => [s.occurrence.title, s.date, s.startMin, s.endMin, s.part, s.parts]),
    ).toEqual([
      ['Event 1', '2026-12-28', 570, 645, 0, 1],
      // a timed multi-day event: one segment per covered day, never in the band
      ['Event 2', '2026-12-29', 1200, 1440, 0, 3],
      ['Event 2', '2026-12-30', 0, 1440, 1, 3],
      ['Event 2', '2026-12-31', 0, 540, 2, 3],
      ['Event 4', '2026-12-28', 1320, 1440, 0, 1],
    ]);
    expect(isBandOccurrence(midnight)).toBe(false);
    expect(isBandOccurrence(multi)).toBe(false);
    const band = bandItems([timed, multi, allDay], days);
    expect(band.map((b) => [b.occurrence.title, b.from, b.to, !!b.endsAfter])).toEqual([
      // clipped to the week
      ['Event 3', '2026-12-30', '2027-01-03', true],
    ]);
  });

  it('Tue 17:45 – Wed 00:45: two segments; a segment ending at midnight stays on its day', () => {
    const late = occ(5, '2026-12-29T17:45', '2026-12-30T00:45');
    expect(timedSegments([late], days, BERLIN).map((s) => [s.date, s.startMin, s.endMin])).toEqual([
      ['2026-12-29', 1065, 1440],
      ['2026-12-30', 0, 45],
    ]);
    const toMidnight = occ(6, '2026-12-29T17:45', '2026-12-31T00:00');
    expect(timedSegments([toMidnight], days, BERLIN).map((s) => s.date)).toEqual([
      '2026-12-29',
      '2026-12-30',
    ]);
  });

  it('lanedBars: overlapping all-day bars take separate lanes, clipped to the week', () => {
    const ad = (n: number, startDate: string, endDate: string) =>
      occ(n, `${startDate}T00:00`, `${endDate}T00:00`, {
        allDay: true,
        key: startDate,
        startDate,
        endDate,
      });
    const bars = lanedBars(
      [
        ad(1, '2026-12-26', '2026-12-29'),
        ad(2, '2026-12-29', '2026-12-30'),
        ad(3, '2026-12-31', '2026-12-31'),
      ],
      days,
    );
    expect(bars.map((b) => [b.occurrence.title, b.from, b.to, b.lane, !!b.startsBefore])).toEqual([
      ['Event 1', '2026-12-28', '2026-12-29', 0, true],
      ['Event 2', '2026-12-29', '2026-12-30', 1, false],
      ['Event 3', '2026-12-31', '2026-12-31', 0, false],
    ]);
  });

  it('a DST week (Europe/Berlin, 2026-03-29): wall clock kept on both sides', () => {
    const { days: week, from, to } = viewRange('week', '2026-03-26', 'monday');
    expect([from, to]).toEqual(['2026-03-23', '2026-03-30']);
    const before = occ(1, '2026-03-28T10:00', '2026-03-28T11:00'); // CET, UTC+1
    const after = occ(2, '2026-03-29T10:00', '2026-03-29T11:00'); // CEST, UTC+2
    expect(before.startsAt).toBe('2026-03-28T09:00:00.000Z');
    expect(after.startsAt).toBe('2026-03-29T08:00:00.000Z');
    const segs = timedSegments([before, after], week, BERLIN);
    expect(segs.map((s) => [s.date, s.startMin, s.endMin])).toEqual([
      ['2026-03-28', 600, 660],
      ['2026-03-29', 600, 660],
    ]);
    // the night of the change: 01:30 → 03:30 wall clock is one real hour, drawn by wall clock
    const night = occ(3, '2026-03-29T01:30', '2026-03-29T03:30');
    expect(new Date(night.endsAt).getTime() - new Date(night.startsAt).getTime()).toBe(3_600_000);
    expect(timedSegments([night], week, BERLIN).map((s) => [s.startMin, s.endMin])).toEqual([
      [90, 210],
    ]);
    // moving a Saturday 10:00 event by one day keeps 10:00 on Sunday
    const moved = movedRange({ start: '2026-03-29T10:00', end: '2026-03-29T11:00' }, 0);
    expect(toInstant(moved.start, BERLIN).toISOString()).toBe('2026-03-29T08:00:00.000Z');
    expect(convertLocal('2026-03-29T10:00', BERLIN, 'UTC')).toBe('2026-03-29T08:00');
    expect(toLocal('2026-03-28T09:00:00.000Z', BERLIN)).toBe('2026-03-28T10:00');
  });
});

describe('moves and ranges', () => {
  it('movedRange: move keeps the length, resize changes only the end (at least 15 min)', () => {
    const s = { start: '2026-12-28T09:00', end: '2026-12-28T10:00' };
    expect(movedRange(s, 30)).toEqual({ start: '2026-12-28T09:30', end: '2026-12-28T10:30' });
    expect(movedRange(s, -15, true)).toEqual({
      start: '2026-12-28T09:00',
      end: '2026-12-28T09:45',
    });
    expect(movedRange(s, -120, true)).toEqual({
      start: '2026-12-28T09:00',
      end: '2026-12-28T09:15',
    });
    expect(movedRange({ start: '2026-12-28T23:30', end: '2026-12-29T00:00' }, 60)).toEqual({
      start: '2026-12-29T00:30',
      end: '2026-12-29T01:00',
    });
  });

  it('view ranges: week by the week start, month as six weeks, day', () => {
    expect(startOfWeek('2026-12-25', 'monday')).toBe('2026-12-21');
    expect(startOfWeek('2026-12-25', 'sunday')).toBe('2026-12-20');
    expect(startOfWeek('2026-12-25', 'saturday')).toBe('2026-12-19');
    expect(viewRange('day', '2026-12-25', 'monday')).toMatchObject({
      from: '2026-12-25',
      to: '2026-12-26',
    });
    const month = viewRange('month', '2026-12-25', 'monday');
    expect([month.from, month.to, month.days.length]).toEqual(['2026-11-30', '2027-01-11', 42]);
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
  });

  it('a new event defaults to the next full hour, one hour long', () => {
    expect(nextHourRange(new Date(2026, 11, 25, 14, 20))).toEqual({
      start: '2026-12-25T15:00',
      end: '2026-12-25T16:00',
    });
    expect(nextHourRange(new Date(2026, 11, 25, 23, 5))).toEqual({
      start: '2026-12-26T00:00',
      end: '2026-12-26T01:00',
    });
    // in the given zone, not the device's
    expect(nextHourRange(new Date('2026-12-25T14:20:00Z'), 'Asia/Tokyo')).toEqual({
      start: '2026-12-26T00:00',
      end: '2026-12-26T01:00',
    });
  });
});
