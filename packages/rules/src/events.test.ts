import { describe, expect, it } from 'vitest';
import {
  expandAll,
  expandSeries,
  firstOnOrAfter,
  instantToLocal,
  InvalidSeriesError,
  isOccurrenceKey,
  isKnownZone,
  isValidDateRule,
  isValidRule,
  isValidTimedRule,
  localToInstant,
  nextAfter,
  originalEnd,
  parseRule,
  pruneExceptions,
  RangeTooLargeError,
  seriesBounds,
  type ExpandRange,
  type Series,
} from './index.js';

const timed = (
  startLocal: string,
  endLocal: string,
  timezone: string,
  rrule: string | null = null,
): Series => ({
  allDay: false,
  startLocal,
  endLocal,
  startDate: null,
  endDate: null,
  timezone,
  rrule,
});

const allDay = (startDate: string, endDate: string, rrule: string | null = null): Series => ({
  allDay: true,
  startLocal: null,
  endLocal: null,
  startDate,
  endDate,
  timezone: 'Europe/Amsterdam',
  rrule,
});

/** The calendar's range for dates `[from, to)` seen in `tz` (instants of local midnight). */
const range = (from: string, to: string, tz = 'UTC'): ExpandRange => ({
  from: localToInstant(`${from}T00:00`, tz),
  to: localToInstant(`${to}T00:00`, tz),
  fromDate: from,
  toDate: to,
});

const iso = (d: Date) => d.toISOString();

describe('grammar: UNTIL forms (f.1)', () => {
  it.each(['FREQ=DAILY;UNTIL=20271231T235959', 'FREQ=WEEKLY;UNTIL=20270101T000000'])(
    'accepts the local date-time %s',
    (text) => {
      expect(isValidRule(text)).toBe(true);
      expect(isValidTimedRule(text)).toBe(true);
      expect(isValidDateRule(text)).toBe(false);
    },
  );
  it.each([
    'FREQ=DAILY;UNTIL=20271231T240000',
    'FREQ=DAILY;UNTIL=20271231T236000',
    'FREQ=DAILY;UNTIL=20271231T235960',
    'FREQ=DAILY;UNTIL=20271231T2359',
    'FREQ=DAILY;UNTIL=20271231T',
    'FREQ=DAILY;UNTIL=20271231T235959Z',
    'FREQ=DAILY;UNTIL=20270230T090000',
    'FREQ=DAILY;UNTIL=20271231T090000T090000',
  ])('rejects %s', (text) => {
    expect(isValidRule(text)).toBe(false);
  });
  it('a date UNTIL is a date rule, not a timed one; no UNTIL is both', () => {
    expect(isValidDateRule('FREQ=DAILY;UNTIL=20271231')).toBe(true);
    expect(isValidTimedRule('FREQ=DAILY;UNTIL=20271231')).toBe(false);
    expect(isValidDateRule('FREQ=DAILY;COUNT=3')).toBe(true);
    expect(isValidTimedRule('FREQ=DAILY;COUNT=3')).toBe(true);
  });
  it('parses the time of UNTIL', () => {
    expect(parseRule('FREQ=DAILY;UNTIL=20271231T093000')).toEqual({
      ok: true,
      rule: { freq: 'DAILY', interval: 1, until: '2027-12-31', untilTime: '09:30:00' },
    });
  });
});

describe('a rule that never matches (search limit)', () => {
  const never = 'FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31';
  // Without the limit rrule walks every period up to year 9999 (tens of ms per call): 100 calls
  // of each kind must take well under that.
  it('tasks: null at once', () => {
    expect(
      firstOnOrAfter('FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=31', '2027-04-10', '2027-04-10'),
    ).toBe('2027-08-31');
    const t = Date.now();
    for (let i = 0; i < 100; i++) {
      expect(firstOnOrAfter(never, '2027-04-10', '2027-04-10')).toBeNull();
      expect(nextAfter(never, '2027-04-10', '2030-04-10')).toBeNull();
    }
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it('events: no date is an invalid series; expansion is empty', () => {
    const s = timed('2027-04-10T09:00', '2027-04-10T10:00', 'UTC', never);
    const t = Date.now();
    for (let i = 0; i < 100; i++) {
      expect(() => seriesBounds(s)).toThrow(InvalidSeriesError);
      expect(expandSeries(s, range('2027-01-01', '2028-01-01'))).toEqual([]);
    }
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it('a long interval: the limit counts periods, not months (INTERVAL=991, first date in 2440)', () => {
    const rule = 'FREQ=MONTHLY;INTERVAL=991;BYMONTHDAY=31';
    expect(firstOnOrAfter(rule, '2027-02-10', '2027-02-10')).toBe('2440-01-31');
    const s = timed('2027-02-10T09:00', '2027-02-10T10:00', 'UTC', rule);
    expect(seriesBounds(s).startAt).toEqual(new Date('2440-01-31T09:00:00Z'));
  });
  it('YEARLY on 29 February and the BYDAY ordinals always find a date', () => {
    expect(firstOnOrAfter('FREQ=YEARLY', '2096-02-29', '2097-01-01')).toBe('2104-02-29');
    expect(firstOnOrAfter('FREQ=MONTHLY;BYDAY=-1FR', '2027-01-01', '2027-01-01')).toBe(
      '2027-01-29',
    );
    expect(firstOnOrAfter('FREQ=MONTHLY;BYDAY=4MO', '2027-01-01', '2027-01-01')).toBe('2027-01-25');
    const s = timed('2027-01-01T09:00', '2027-01-01T10:00', 'UTC', 'FREQ=MONTHLY;BYDAY=1MO');
    expect(expandSeries(s, range('2027-01-01', '2027-04-01')).map((o) => o.key)).toEqual([
      '2027-01-04T09:00',
      '2027-02-01T09:00',
      '2027-03-01T09:00',
    ]);
  });
  it('day 29 in February every 12 months waits for a leap year', () => {
    expect(
      firstOnOrAfter('FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=29', '2097-02-01', '2097-02-01'),
    ).toBe('2104-02-29');
  });
});

describe('time zones: the compatible rule (gap forward, overlap earlier)', () => {
  // [zone, local, expected instant, what]
  const cases: [string, string, string, string][] = [
    ['Europe/Amsterdam', '2027-01-15T09:00', '2027-01-15T08:00:00.000Z', 'winter'],
    ['Europe/Amsterdam', '2027-07-15T09:00', '2027-07-15T07:00:00.000Z', 'summer'],
    ['Europe/Amsterdam', '2027-03-28T02:30', '2027-03-28T01:30:00.000Z', 'gap: 03:30 CEST'],
    ['Europe/Amsterdam', '2027-03-28T02:00', '2027-03-28T01:00:00.000Z', 'gap start: 03:00 CEST'],
    ['Europe/Amsterdam', '2027-03-28T03:00', '2027-03-28T01:00:00.000Z', 'just after the gap'],
    ['Europe/Amsterdam', '2027-10-31T02:30', '2027-10-31T00:30:00.000Z', 'overlap: first (CEST)'],
    ['Europe/Amsterdam', '2027-10-31T03:00', '2027-10-31T02:00:00.000Z', 'after the overlap'],
    ['America/New_York', '2027-03-14T02:30', '2027-03-14T07:30:00.000Z', 'gap: 03:30 EDT'],
    ['America/New_York', '2027-11-07T01:30', '2027-11-07T05:30:00.000Z', 'overlap: first (EDT)'],
    ['America/New_York', '2027-11-07T02:30', '2027-11-07T07:30:00.000Z', 'after the overlap (EST)'],
    // Lord Howe: +10:30 standard, +11 summer, a 30-minute shift (first Sunday of October / April)
    ['Australia/Lord_Howe', '2027-10-03T02:15', '2027-10-02T15:45:00.000Z', 'gap: 02:45 (+11)'],
    ['Australia/Lord_Howe', '2027-10-03T02:30', '2027-10-02T15:30:00.000Z', 'gap end'],
    ['Australia/Lord_Howe', '2027-04-04T01:45', '2027-04-03T14:45:00.000Z', 'overlap: first (+11)'],
    ['Australia/Lord_Howe', '2027-04-04T02:00', '2027-04-03T15:30:00.000Z', 'after the overlap'],
  ];
  it.each(cases)('%s %s → %s (%s)', (zone, local, expected) => {
    expect(iso(localToInstant(local, zone))).toBe(expected);
  });
  it('round trip outside transitions', () => {
    expect(instantToLocal(new Date('2027-07-15T07:00:00Z'), 'Europe/Amsterdam')).toBe(
      '2027-07-15T09:00',
    );
  });
  it('unknown zones', () => {
    expect(isKnownZone('Mars/Base')).toBe(false);
    expect(isKnownZone('Europe/Amsterdam')).toBe(true);
    expect(() => localToInstant('2027-01-01T00:00', 'Mars/Base')).toThrow(InvalidSeriesError);
  });
});

describe('expansion: weekly 09:00 keeps the wall clock across both transitions (EV-04 c4)', () => {
  const cases: [string, string, string, string[]][] = [
    [
      'Europe/Amsterdam',
      '2027-03-15',
      '2027-11-10',
      ['2027-03-22T08:00', '2027-03-29T07:00', '2027-10-25T07:00', '2027-11-01T08:00'],
    ],
    [
      'America/New_York',
      '2027-03-08',
      '2027-11-12',
      ['2027-03-08T14:00', '2027-03-15T13:00', '2027-11-01T13:00', '2027-11-08T14:00'],
    ],
    [
      'Australia/Lord_Howe',
      '2027-03-29',
      '2027-10-12',
      ['2027-03-28T22:00', '2027-04-04T22:30', '2027-09-26T22:30', '2027-10-03T22:00'],
    ],
  ];
  it.each(cases)('%s', (zone, start, end, expectedUtc) => {
    const s = timed(`${start}T09:00`, `${start}T10:00`, zone, 'FREQ=WEEKLY');
    const occ = expandSeries(s, range(start, end, zone));
    for (const o of occ) {
      expect(instantToLocal(o.startsAt, zone).slice(11)).toBe('09:00');
      expect(instantToLocal(o.endsAt, zone).slice(11)).toBe('10:00');
      expect(o.key.slice(11)).toBe('09:00');
    }
    const utc = occ.map((o) => iso(o.startsAt).slice(0, 16));
    for (const u of expectedUtc) expect(utc).toContain(u);
  });

  it('a daily 02:30 Amsterdam series: 03:30 on the spring day, the first 02:30 in autumn', () => {
    const s = timed('2027-03-26T02:30', '2027-03-26T03:00', 'Europe/Amsterdam', 'FREQ=DAILY');
    const spring = expandSeries(s, range('2027-03-28', '2027-03-29', 'Europe/Amsterdam'));
    expect(spring).toHaveLength(1);
    expect(spring[0]!.key).toBe('2027-03-28T02:30');
    expect(iso(spring[0]!.startsAt)).toBe('2027-03-28T01:30:00.000Z'); // 03:30 CEST
    expect(iso(spring[0]!.endsAt)).toBe('2027-03-28T01:30:00.000Z'); // 03:00 is 03:00 CEST: clamped
    const autumn = expandSeries(s, range('2027-10-31', '2027-11-01', 'Europe/Amsterdam'));
    expect(autumn.map((o) => [o.key, iso(o.startsAt)])).toEqual([
      ['2027-10-31T02:30', '2027-10-31T00:30:00.000Z'],
    ]);
  });

  it('Lord Howe: 02:15 in its gap and 01:45 in its overlap', () => {
    const gap = timed('2027-10-01T02:15', '2027-10-01T03:15', 'Australia/Lord_Howe', 'FREQ=DAILY');
    const g = expandSeries(gap, range('2027-10-03', '2027-10-04', 'Australia/Lord_Howe'));
    expect(g.map((o) => [o.key, iso(o.startsAt), iso(o.endsAt)])).toEqual([
      ['2027-10-03T02:15', '2027-10-02T15:45:00.000Z', '2027-10-02T16:15:00.000Z'],
    ]);
    const ov = timed('2027-04-01T01:45', '2027-04-01T02:15', 'Australia/Lord_Howe', 'FREQ=DAILY');
    const o = expandSeries(ov, range('2027-04-04', '2027-04-05', 'Australia/Lord_Howe'));
    expect(o.map((x) => [x.key, iso(x.startsAt), iso(x.endsAt)])).toEqual([
      ['2027-04-04T01:45', '2027-04-03T14:45:00.000Z', '2027-04-03T15:45:00.000Z'],
    ]);
  });
});

describe('all-day, multi-day and midnight-crossing events', () => {
  it('an all-day event has the same dates for every viewer', () => {
    const s = allDay('2027-03-10', '2027-03-11');
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Amsterdam', 'UTC']) {
      const occ = expandSeries(s, range('2027-03-11', '2027-03-12', tz));
      expect(occ.map((o) => [o.key, o.startDate, o.endDate])).toEqual([
        ['2027-03-10', '2027-03-10', '2027-03-11'],
      ]);
      expect(expandSeries(s, range('2027-03-12', '2027-03-13', tz))).toEqual([]);
      expect(expandSeries(s, range('2027-03-01', '2027-03-10', tz))).toEqual([]);
    }
    expect(seriesBounds(s)).toEqual({
      startAt: new Date('2027-03-10T00:00:00Z'),
      endAt: new Date('2027-03-12T00:00:00Z'),
      recurrenceEndAt: new Date('2027-03-12T00:00:00Z'),
    });
  });

  it('a yearly all-day series with a date UNTIL', () => {
    const s = allDay('2027-12-24', '2027-12-26', 'FREQ=YEARLY;UNTIL=20291224');
    const occ = expandSeries(s, range('2027-01-01', '2031-01-01'));
    expect(occ.map((o) => [o.startDate, o.endDate])).toEqual([
      ['2027-12-24', '2027-12-26'],
      ['2028-12-24', '2028-12-26'],
      ['2029-12-24', '2029-12-26'],
    ]);
    expect(seriesBounds(s).recurrenceEndAt).toEqual(new Date('2029-12-27T00:00:00Z'));
    expect(() =>
      seriesBounds(allDay('2027-12-24', '2027-12-24', 'FREQ=DAILY;UNTIL=20271231T000000')),
    ).toThrow(InvalidSeriesError);
  });

  it('a timed event across midnight shows on both days', () => {
    const s = timed('2027-05-01T22:00', '2027-05-02T02:00', 'Europe/Amsterdam');
    expect(expandSeries(s, range('2027-05-02', '2027-05-03', 'Europe/Amsterdam'))).toHaveLength(1);
    expect(expandSeries(s, range('2027-05-01', '2027-05-02', 'Europe/Amsterdam'))).toHaveLength(1);
    expect(expandSeries(s, range('2027-05-03', '2027-05-04', 'Europe/Amsterdam'))).toEqual([]);
  });

  it('a multi-day timed series keeps its local length; one that started before the range overlaps it', () => {
    const s = timed('2027-01-04T09:00', '2027-01-06T17:00', 'UTC', 'FREQ=WEEKLY');
    const occ = expandSeries(s, range('2027-01-13', '2027-01-14'));
    expect(occ.map((o) => [o.key, iso(o.startsAt), iso(o.endsAt)])).toEqual([
      ['2027-01-11T09:00', '2027-01-11T09:00:00.000Z', '2027-01-13T17:00:00.000Z'],
    ]);
  });

  it('a zero-length event at the start of the range counts', () => {
    const s = timed('2027-01-04T00:00', '2027-01-04T00:00', 'UTC');
    expect(expandSeries(s, range('2027-01-04', '2027-01-05'))).toHaveLength(1);
  });
});

describe('month ends, COUNT and UNTIL', () => {
  it('BYMONTHDAY=31 skips shorter months (EV-05 c3)', () => {
    const s = timed('2027-01-31T09:00', '2027-01-31T10:00', 'UTC', 'FREQ=MONTHLY;BYMONTHDAY=31');
    const keys = expandSeries(s, range('2027-01-01', '2028-01-01')).map((o) => o.key.slice(0, 10));
    expect(keys).toEqual([
      '2027-01-31',
      '2027-03-31',
      '2027-05-31',
      '2027-07-31',
      '2027-08-31',
      '2027-10-31',
      '2027-12-31',
    ]);
    // the implicit day of a monthly rule (start on the 31st) skips them too
    const implicit = timed('2027-01-31T09:00', '2027-01-31T10:00', 'UTC', 'FREQ=MONTHLY');
    expect(expandSeries(implicit, range('2027-02-01', '2027-04-01')).map((o) => o.key)).toEqual([
      '2027-03-31T09:00',
    ]);
  });

  it('COUNT: the series ends after N occurrences; recurrenceEndAt is the last end', () => {
    const s = timed(
      '2027-01-04T09:00',
      '2027-01-04T10:00',
      'Europe/Amsterdam',
      'FREQ=DAILY;COUNT=3',
    );
    expect(expandSeries(s, range('2027-01-01', '2027-02-01')).map((o) => o.key)).toEqual([
      '2027-01-04T09:00',
      '2027-01-05T09:00',
      '2027-01-06T09:00',
    ]);
    expect(seriesBounds(s)).toEqual({
      startAt: new Date('2027-01-04T08:00:00Z'),
      endAt: new Date('2027-01-04T09:00:00Z'),
      recurrenceEndAt: new Date('2027-01-06T09:00:00Z'),
    });
  });

  it('a timed UNTIL is a local date-time, inclusive', () => {
    const at = (until: string) =>
      timed(
        '2027-01-04T09:00',
        '2027-01-04T10:00',
        'Europe/Amsterdam',
        `FREQ=WEEKLY;UNTIL=${until}`,
      );
    expect(expandSeries(at('20270118T090000'), range('2027-01-01', '2027-03-01'))).toHaveLength(3);
    expect(expandSeries(at('20270118T085959'), range('2027-01-01', '2027-03-01'))).toHaveLength(2);
    expect(seriesBounds(at('20270118T085959')).recurrenceEndAt).toEqual(
      new Date('2027-01-11T09:00:00Z'),
    );
    // a date UNTIL on a timed event is the wrong form
    expect(() => seriesBounds(at('20270118'))).toThrow(InvalidSeriesError);
  });

  it('UNTIL before the start, COUNT < 1 and a start that is not a time are rejected (EV-05 c4)', () => {
    expect(() =>
      seriesBounds(
        timed('2027-01-04T09:00', '2027-01-04T10:00', 'UTC', 'FREQ=DAILY;UNTIL=20270104T085959'),
      ),
    ).toThrow(InvalidSeriesError);
    expect(() =>
      seriesBounds(timed('2027-01-04T09:00', '2027-01-04T10:00', 'UTC', 'FREQ=DAILY;COUNT=0')),
    ).toThrow(InvalidSeriesError);
    expect(() => seriesBounds(timed('2027-01-04T09:00', '2027-01-04T08:00', 'UTC'))).toThrow(
      InvalidSeriesError,
    );
    expect(() => seriesBounds(timed('2027-02-30T09:00', '2027-02-30T10:00', 'UTC'))).toThrow(
      InvalidSeriesError,
    );
    expect(() => seriesBounds(timed('2027-01-04T09:00', '2027-01-04T10:00', 'Mars/Base'))).toThrow(
      InvalidSeriesError,
    );
  });

  it('a series whose start does not match begins at its first occurrence; no end without UNTIL or COUNT', () => {
    // a Wednesday start, Mondays only
    const s = timed('2027-01-06T09:00', '2027-01-06T10:00', 'UTC', 'FREQ=WEEKLY;BYDAY=MO');
    expect(seriesBounds(s)).toEqual({
      startAt: new Date('2027-01-11T09:00:00Z'),
      endAt: new Date('2027-01-11T10:00:00Z'),
      recurrenceEndAt: null,
    });
  });

  it('an old series is expanded quickly (fast-forward)', () => {
    const s = timed('1990-01-01T09:00', '1990-01-01T10:00', 'Europe/Amsterdam', 'FREQ=DAILY');
    const t = Date.now();
    const occ = expandSeries(s, range('2027-03-01', '2027-04-01', 'Europe/Amsterdam'));
    expect(occ).toHaveLength(31);
    expect(occ[0]!.key).toBe('2027-03-01T09:00');
    expect(Date.now() - t).toBeLessThan(5000);
    const until = timed(
      '1990-01-01T09:00',
      '1990-01-01T10:00',
      'UTC',
      'FREQ=DAILY;UNTIL=99991231T000000',
    );
    expect(seriesBounds(until).recurrenceEndAt).toEqual(new Date('9999-12-30T10:00:00Z'));
  });
});

describe('limits: 1000 per series, 5000 per request', () => {
  const daily = (start: string) => timed(`${start}T09:00`, `${start}T10:00`, 'UTC', 'FREQ=DAILY');

  it('more than 1000 occurrences of one series', () => {
    expect(expandSeries(daily('2027-01-01'), range('2027-01-01', '2029-09-27'))).toHaveLength(1000);
    expect(() => expandSeries(daily('2027-01-01'), range('2027-01-01', '2029-09-28'))).toThrow(
      RangeTooLargeError,
    );
  });

  it('more than 5000 in one request', () => {
    const six = Array.from({ length: 6 }, () => daily('2027-01-01'));
    const r = range('2027-01-01', '2029-05-01'); // 851 days
    expect(() => expandAll(six, r)).toThrow(RangeTooLargeError);
    const five = expandAll(six.slice(0, 5), r);
    expect(five.reduce((n, x) => n + x.occurrences.length, 0)).toBe(5 * 851);
  });
});

describe('exceptions: cancelled and overridden occurrences (f.3, f.5 step 2)', () => {
  const weekly = (exceptions: Series['exceptions']): Series => ({
    ...timed('2027-03-01T09:00', '2027-03-01T10:00', 'UTC', 'FREQ=WEEKLY'),
    exceptions,
  });
  const keys = (occ: ReturnType<typeof expandSeries>) =>
    occ.map((o) => [o.key, iso(o.startsAt), iso(o.endsAt), o.modified ?? false, o.title ?? null]);

  it('a cancelled key is dropped; a title override keeps the time and is modified', () => {
    const s = weekly({
      '2027-03-08T09:00': { cancelled: true },
      '2027-03-15T09:00': { fields: { title: 'Special' } },
    });
    expect(keys(expandSeries(s, range('2027-03-01', '2027-03-22')))).toEqual([
      ['2027-03-01T09:00', '2027-03-01T09:00:00.000Z', '2027-03-01T10:00:00.000Z', false, null],
      ['2027-03-15T09:00', '2027-03-15T09:00:00.000Z', '2027-03-15T10:00:00.000Z', true, 'Special'],
    ]);
  });

  it('a moved start keeps the duration; a moved end is used as given; order follows the moved start', () => {
    const s = weekly({
      '2027-03-01T09:00': { fields: { startLocal: '2027-03-09T08:00' } },
      '2027-03-08T09:00': { fields: { endLocal: '2027-03-08T12:00' } },
    });
    expect(keys(expandSeries(s, range('2027-03-01', '2027-03-15')))).toEqual([
      ['2027-03-08T09:00', '2027-03-08T09:00:00.000Z', '2027-03-08T12:00:00.000Z', true, null],
      ['2027-03-01T09:00', '2027-03-09T08:00:00.000Z', '2027-03-09T09:00:00.000Z', true, null],
    ]);
  });

  it('an occurrence moved into the range shows; one moved out of it is hidden', () => {
    const s = weekly({
      // original far outside the range, moved into it
      '2027-06-07T09:00': {
        fields: { startLocal: '2027-03-03T09:00', endLocal: '2027-03-03T09:30' },
      },
      // original inside the range, moved out of it
      '2027-03-08T09:00': { fields: { startLocal: '2027-04-20T09:00' } },
    });
    expect(keys(expandSeries(s, range('2027-03-01', '2027-03-15')))).toEqual([
      ['2027-03-01T09:00', '2027-03-01T09:00:00.000Z', '2027-03-01T10:00:00.000Z', false, null],
      ['2027-06-07T09:00', '2027-03-03T09:00:00.000Z', '2027-03-03T09:30:00.000Z', true, null],
    ]);
    expect(keys(expandSeries(s, range('2027-04-20', '2027-04-21')))).toEqual([
      ['2027-03-08T09:00', '2027-04-20T09:00:00.000Z', '2027-04-20T10:00:00.000Z', true, null],
    ]);
  });

  it('an override whose key is not an occurrence of the rule is ignored', () => {
    const s = weekly({ '2027-03-02T09:00': { fields: { startLocal: '2027-03-03T09:00' } } });
    expect(keys(expandSeries(s, range('2027-03-03', '2027-03-04')))).toEqual([]);
  });

  it('exceptions of a series without a rule are ignored', () => {
    const s = { ...weekly({ '2027-03-01T09:00': { cancelled: true } }), rrule: null } as Series;
    expect(expandSeries(s, range('2027-03-01', '2027-03-02'))).toHaveLength(1);
  });

  it('all-day: cancelled and moved dates, the span kept when only the start moves', () => {
    const s: Series = {
      ...allDay('2027-03-01', '2027-03-02', 'FREQ=WEEKLY'),
      exceptions: {
        '2027-03-08': { cancelled: true },
        '2027-03-15': { fields: { startDate: '2027-03-17', title: 'Later' } },
      },
    };
    const occ = expandSeries(s, range('2027-03-01', '2027-03-22'));
    expect(occ.map((o) => [o.key, o.startDate, o.endDate, o.modified ?? false, o.title])).toEqual([
      ['2027-03-01', '2027-03-01', '2027-03-02', false, undefined],
      ['2027-03-15', '2027-03-17', '2027-03-18', true, 'Later'],
    ]);
  });

  it('isOccurrenceKey, originalEnd and pruneExceptions', () => {
    const s = weekly({});
    expect(isOccurrenceKey(s, '2027-03-08T09:00')).toBe(true);
    expect(isOccurrenceKey(s, '2027-03-08T10:00')).toBe(false);
    expect(isOccurrenceKey(s, '2027-03-09T09:00')).toBe(false);
    expect(isOccurrenceKey(s, '2027-02-22T09:00')).toBe(false);
    expect(isOccurrenceKey(s, '2027-03-08')).toBe(false);
    expect(isOccurrenceKey({ ...s, rrule: null }, '2027-03-01T09:00')).toBe(false);
    expect(isOccurrenceKey(allDay('2027-03-01', '2027-03-01', 'FREQ=DAILY'), '2027-03-05')).toBe(
      true,
    );
    expect(originalEnd(s, '2027-03-08T09:00')).toBe('2027-03-08T10:00');
    expect(originalEnd(allDay('2027-03-01', '2027-03-03', 'FREQ=WEEKLY'), '2027-03-08')).toBe(
      '2027-03-10',
    );
    const ex = {
      '2027-03-08T09:00': { cancelled: true as const },
      '2027-03-09T09:00': { cancelled: true as const },
    };
    expect(pruneExceptions(s, ex)).toEqual({ '2027-03-08T09:00': { cancelled: true } });
    expect(pruneExceptions({ ...s, rrule: 'FREQ=DAILY' }, ex)).toEqual(ex);
    expect(pruneExceptions({ ...s, rrule: null }, ex)).toEqual({});
  });
});
