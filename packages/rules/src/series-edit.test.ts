import { describe, expect, it } from 'vitest';
import {
  editExceptions,
  firstOccurrenceKey,
  isOccurrenceKey,
  partitionExceptions,
  rekeyShift,
  sameRulePattern,
  seriesBounds,
  splitSeries,
  type Exceptions,
  type OverrideField,
  type Series,
  type SeriesText,
} from './index.js';

const TEXT: SeriesText = { title: 'Meet', description: '' };

const timed = (start: string, end: string, rrule: string | null, tz = 'UTC'): Series => ({
  allDay: false,
  startLocal: start,
  endLocal: end,
  startDate: null,
  endDate: null,
  timezone: tz,
  rrule,
});
const allDay = (start: string, end: string, rrule: string | null): Series => ({
  allDay: true,
  startLocal: null,
  endLocal: null,
  startDate: start,
  endDate: end,
  timezone: 'UTC',
  rrule,
});

describe('sameRulePattern', () => {
  it.each([
    ['FREQ=WEEKLY', 'FREQ=WEEKLY', true],
    ['FREQ=WEEKLY;BYDAY=MO,TU', 'FREQ=WEEKLY;BYDAY=TU,MO', true],
    ['FREQ=DAILY;COUNT=5', 'FREQ=DAILY;COUNT=9', true],
    ['FREQ=DAILY;UNTIL=20270101', 'FREQ=DAILY;UNTIL=20280101', true],
    ['FREQ=DAILY;COUNT=5', 'FREQ=DAILY', false],
    ['FREQ=DAILY;COUNT=5', 'FREQ=DAILY;UNTIL=20270101', false],
    ['FREQ=WEEKLY', 'FREQ=WEEKLY;INTERVAL=2', false],
    ['FREQ=WEEKLY', 'FREQ=DAILY', false],
    ['FREQ=MONTHLY;BYDAY=1MO', 'FREQ=MONTHLY;BYDAY=2MO', false],
    ['FREQ=MONTHLY;BYMONTHDAY=3', 'FREQ=MONTHLY;BYMONTHDAY=4', false],
    ['FREQ=WEEKLY', 'BAD', false],
  ])('%s vs %s → %s', (a, b, same) => {
    expect(sameRulePattern(a, b)).toBe(same);
  });
});

describe('editExceptions: re-keying on a series time change (f.3, 2026-12-15)', () => {
  const W = 'FREQ=WEEKLY';
  const cases: {
    name: string;
    before: Series;
    after: Series;
    ex: Exceptions;
    strip?: OverrideField[];
    want: Exceptions;
  }[] = [
    {
      name: 'weekly 09:00 → 10:00 keeps a cancellation and a renamed occurrence',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: timed('2027-03-01T10:00', '2027-03-01T11:00', W),
      ex: {
        '2027-03-08T09:00': { cancelled: true },
        '2027-03-15T09:00': { fields: { title: 'Renamed' } },
      },
      strip: ['startLocal', 'endLocal'],
      want: {
        '2027-03-08T10:00': { cancelled: true },
        '2027-03-15T10:00': { fields: { title: 'Renamed' } },
      },
    },
    {
      name: 'an override with its own time keeps its offset',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: timed('2027-03-01T10:00', '2027-03-01T11:00', W),
      ex: {
        '2027-03-08T09:00': {
          fields: { startLocal: '2027-03-09T08:00', endLocal: '2027-03-09T12:00' },
        },
      },
      strip: ['startLocal', 'endLocal'],
      want: {
        '2027-03-08T10:00': {
          fields: { startLocal: '2027-03-09T09:00', endLocal: '2027-03-09T13:00' },
        },
      },
    },
    {
      name: 'a shift across a DST change keeps the wall clock',
      before: timed('2027-03-22T09:00', '2027-03-22T10:00', W, 'Europe/Amsterdam'),
      after: timed('2027-03-22T08:30', '2027-03-22T09:30', W, 'Europe/Amsterdam'),
      ex: {
        '2027-03-22T09:00': { fields: { title: 'Before' } },
        '2027-03-29T09:00': { cancelled: true },
      },
      strip: ['startLocal', 'endLocal'],
      want: {
        '2027-03-22T08:30': { fields: { title: 'Before' } },
        '2027-03-29T08:30': { cancelled: true },
      },
    },
    {
      name: 'an all-day series moved by one day',
      before: allDay('2027-03-01', '2027-03-02', W),
      after: allDay('2027-03-02', '2027-03-03', W),
      ex: {
        '2027-03-08': { cancelled: true },
        '2027-03-15': { fields: { startDate: '2027-03-17', title: 'x' } },
      },
      strip: ['startDate', 'endDate'],
      want: {
        '2027-03-09': { cancelled: true },
        '2027-03-16': { fields: { startDate: '2027-03-18', title: 'x' } },
      },
    },
    {
      name: 'BYDAY: a start-date move Mon → Wed keeps the keys (dates come from BYDAY)',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=WEEKLY;BYDAY=MO,WE'),
      after: timed('2027-03-03T09:00', '2027-03-03T10:00', 'FREQ=WEEKLY;BYDAY=MO,WE'),
      ex: {
        '2027-03-08T09:00': { cancelled: true },
        '2027-03-10T09:00': { fields: { title: 'Wed' } },
      },
      strip: ['startLocal', 'endLocal'],
      want: {
        '2027-03-08T09:00': { cancelled: true },
        '2027-03-10T09:00': { fields: { title: 'Wed' } },
      },
    },
    {
      name: 'BYDAY: a time-only move still re-keys (time of day)',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=WEEKLY;BYDAY=MO,WE'),
      after: timed('2027-03-03T11:00', '2027-03-03T12:00', 'FREQ=WEEKLY;BYDAY=MO,WE'),
      ex: {
        '2027-03-08T09:00': { cancelled: true },
        '2027-03-10T09:00': { fields: { startLocal: '2027-03-10T09:30' } },
      },
      strip: ['startLocal', 'endLocal'],
      want: {
        '2027-03-08T11:00': { cancelled: true },
        '2027-03-10T11:00': { fields: { startLocal: '2027-03-10T11:30' } },
      },
    },
    {
      name: 'BYMONTHDAY: a start-date move keeps the keys',
      before: timed('2027-01-15T09:00', '2027-01-15T10:00', 'FREQ=MONTHLY;BYMONTHDAY=15'),
      after: timed('2027-01-16T09:00', '2027-01-16T10:00', 'FREQ=MONTHLY;BYMONTHDAY=15'),
      ex: { '2027-03-15T09:00': { cancelled: true } },
      strip: ['startLocal', 'endLocal'],
      want: { '2027-03-15T09:00': { cancelled: true } },
    },
    {
      name: 'BYDAY all-day: a start-date move does not shift',
      before: allDay('2027-03-01', '2027-03-01', 'FREQ=WEEKLY;BYDAY=MO,WE'),
      after: allDay('2027-03-03', '2027-03-03', 'FREQ=WEEKLY;BYDAY=MO,WE'),
      ex: { '2027-03-08': { cancelled: true } },
      strip: ['startDate', 'endDate'],
      want: { '2027-03-08': { cancelled: true } },
    },
    {
      name: 'a rule change still drops non-occurrences (no re-key)',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=WEEKLY;INTERVAL=2'),
      ex: {
        '2027-03-08T09:00': { cancelled: true },
        '2027-03-15T09:00': { fields: { title: 'kept' } },
      },
      want: { '2027-03-15T09:00': { fields: { title: 'kept' } } },
    },
    {
      name: 'a rule and start change together: no re-key, keys not occurrences dropped',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: timed('2027-03-01T10:00', '2027-03-01T11:00', 'FREQ=DAILY'),
      ex: { '2027-03-08T09:00': { cancelled: true } },
      strip: ['startLocal', 'endLocal'],
      want: {},
    },
    {
      name: 'a zone change keeps the keys',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: timed('2027-03-01T09:00', '2027-03-01T10:00', W, 'Europe/Amsterdam'),
      ex: { '2027-03-08T09:00': { cancelled: true } },
      want: { '2027-03-08T09:00': { cancelled: true } },
    },
    {
      name: 'a stripped title empties an override (removed); others shift',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: timed('2027-03-01T10:00', '2027-03-01T11:00', W),
      ex: {
        '2027-03-08T09:00': { fields: { title: 'Mine' } },
        '2027-03-15T09:00': { fields: { description: 'Meet' } },
      },
      strip: ['title'],
      want: { '2027-03-15T10:00': { fields: { description: 'Meet' } } },
    },
    {
      name: 'an allDay switch clears everything',
      before: timed('2027-03-01T09:00', '2027-03-01T10:00', W),
      after: allDay('2027-03-01', '2027-03-01', W),
      ex: { '2027-03-08T09:00': { cancelled: true } },
      want: {},
    },
  ];
  it.each(cases)('$name', ({ before, after, ex, strip, want }) => {
    expect(editExceptions(before, { ...after, ...TEXT }, ex, strip ?? [])).toEqual(want);
  });

  it('re-keys a 500-key series', () => {
    const before = timed('2027-01-01T09:00', '2027-01-01T10:00', 'FREQ=DAILY');
    const after = timed('2027-01-01T09:15', '2027-01-01T10:15', 'FREQ=DAILY');
    const ex: Exceptions = {};
    for (let i = 0; i < 500; i++) {
      const d = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
      ex[`${d}T09:00`] = i % 2 ? { cancelled: true } : { fields: { title: `t${i}` } };
    }
    const out = editExceptions(before, { ...after, ...TEXT }, ex, ['startLocal', 'endLocal']);
    const keys = Object.keys(out);
    expect(keys).toHaveLength(500);
    expect(keys.every((k) => k.endsWith('T09:15'))).toBe(true);
    expect(out['2027-01-02T09:15']).toEqual({ cancelled: true });
    expect(out['2027-01-01T09:15']).toEqual({ fields: { title: 't0' } });
  });

  it('rekeyShift: null without a change, a pattern change or a rule', () => {
    const a = timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=WEEKLY');
    expect(rekeyShift(a, a)).toBeNull();
    expect(rekeyShift(a, { ...a, rrule: null })).toBeNull();
    expect(rekeyShift(a, { ...a, startLocal: '2027-03-01T10:00' })).toBe(3_600_000);
  });
});

describe('splitSeries ("this and following", f.4)', () => {
  it('a timed rule with COUNT: UNTIL just before the key, the remaining COUNT', () => {
    const s = timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=WEEKLY;COUNT=5');
    const { oldRule, tail } = splitSeries(s, '2027-03-15T09:00');
    expect(oldRule).toBe('FREQ=WEEKLY;UNTIL=20270315T085959');
    expect(tail).toMatchObject({
      startLocal: '2027-03-15T09:00',
      endLocal: '2027-03-15T10:00',
      rrule: 'FREQ=WEEKLY;COUNT=3',
    });
    const old = seriesBounds({ ...s, rrule: oldRule });
    expect(old.recurrenceEndAt?.toISOString()).toBe('2027-03-08T10:00:00.000Z');
    expect(seriesBounds(tail).recurrenceEndAt?.toISOString()).toBe('2027-03-29T10:00:00.000Z');
  });

  it('a timed rule with UNTIL keeps it on the tail; no end stays open', () => {
    const s = timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=DAILY;UNTIL=20270320T090000');
    expect(splitSeries(s, '2027-03-05T09:00')).toMatchObject({
      oldRule: 'FREQ=DAILY;UNTIL=20270305T085959',
      tail: { rrule: 'FREQ=DAILY;UNTIL=20270320T090000' },
    });
    const open = timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=DAILY;INTERVAL=2');
    expect(splitSeries(open, '2027-03-05T09:00').tail.rrule).toBe('FREQ=DAILY;INTERVAL=2');
  });

  it('all-day: UNTIL is the day before; the span is kept', () => {
    const s = allDay('2027-03-01', '2027-03-02', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4');
    const { oldRule, tail } = splitSeries(s, '2027-03-08');
    expect(oldRule).toBe('FREQ=WEEKLY;BYDAY=MO;UNTIL=20270307');
    expect(tail).toMatchObject({
      startDate: '2027-03-08',
      endDate: '2027-03-09',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
    });
    expect(isOccurrenceKey({ ...s, rrule: oldRule }, '2027-03-01')).toBe(true);
    expect(isOccurrenceKey({ ...s, rrule: oldRule }, '2027-03-08')).toBe(false);
  });

  it('firstOccurrenceKey and partitionExceptions', () => {
    expect(
      firstOccurrenceKey(timed('2027-03-01T09:00', '2027-03-01T10:00', 'FREQ=WEEKLY;BYDAY=WE')),
    ).toBe('2027-03-03T09:00');
    expect(firstOccurrenceKey(timed('2027-03-01T09:00', '2027-03-01T10:00', null))).toBeNull();
    expect(
      partitionExceptions(
        { '2027-03-01T09:00': { cancelled: true }, '2027-03-08T09:00': { cancelled: true } },
        '2027-03-08T09:00',
      ),
    ).toEqual({
      before: { '2027-03-01T09:00': { cancelled: true } },
      from: { '2027-03-08T09:00': { cancelled: true } },
    });
  });
});
