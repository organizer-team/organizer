import { describe, expect, it } from 'vitest';
import {
  endsWithCompletion,
  firstOnOrAfter,
  isValidRule,
  naiveOccurrence,
  nextAfter,
  nextFromCompletion,
  parseRule,
} from './index.js';
import * as grammar from './grammar.js';

describe('grammar', () => {
  const accepted = [
    'FREQ=DAILY',
    'FREQ=WEEKLY',
    'FREQ=MONTHLY',
    'FREQ=YEARLY',
    'FREQ=DAILY;INTERVAL=1',
    'FREQ=DAILY;INTERVAL=999',
    'INTERVAL=2;FREQ=WEEKLY',
    'FREQ=WEEKLY;BYDAY=MO',
    'FREQ=WEEKLY;BYDAY=MO,WE,FR',
    'FREQ=WEEKLY;BYDAY=SU,SA,FR,TH,WE,TU,MO',
    'FREQ=MONTHLY;BYDAY=1MO',
    'FREQ=MONTHLY;BYDAY=4FR',
    'FREQ=MONTHLY;BYDAY=-1SU',
    'FREQ=MONTHLY;BYMONTHDAY=1',
    'FREQ=MONTHLY;BYMONTHDAY=31',
    'FREQ=DAILY;COUNT=1',
    'FREQ=DAILY;COUNT=1000',
    'FREQ=DAILY;UNTIL=20271231',
    'FREQ=YEARLY;UNTIL=20280229',
  ];
  it.each(accepted)('accepts %s', (text) => {
    expect(isValidRule(text)).toBe(true);
  });

  const rejected: [string, string][] = [
    ['', 'empty'],
    ['RRULE:FREQ=DAILY', 'prefix'],
    ['freq=daily', 'lower case'],
    ['FREQ=DAILY;', 'empty part'],
    ['FREQ=DAILY; INTERVAL=2', 'space'],
    ['INTERVAL=2', 'no FREQ'],
    ['FREQ=HOURLY', 'FREQ value'],
    ['FREQ=DAILY;FREQ=DAILY', 'duplicate key'],
    ['FREQ=DAILY;INTERVAL=0', 'INTERVAL 0'],
    ['FREQ=DAILY;INTERVAL=1000', 'INTERVAL 1000'],
    ['FREQ=DAILY;INTERVAL=01', 'INTERVAL leading zero'],
    ['FREQ=DAILY;INTERVAL=-1', 'INTERVAL negative'],
    ['FREQ=DAILY;COUNT=0', 'COUNT 0'],
    ['FREQ=DAILY;COUNT=1001', 'COUNT 1001'],
    ['FREQ=DAILY;COUNT=2;UNTIL=20271231', 'UNTIL and COUNT'],
    ['FREQ=DAILY;UNTIL=20270230', 'UNTIL not a date'],
    ['FREQ=DAILY;UNTIL=20270229', 'UNTIL 29 Feb non-leap'],
    ['FREQ=DAILY;UNTIL=20271231T000000Z', 'UNTIL with time'],
    ['FREQ=DAILY;UNTIL=2027-12-31', 'UNTIL dashed'],
    ['FREQ=DAILY;BYDAY=MO', 'BYDAY daily'],
    ['FREQ=YEARLY;BYDAY=MO', 'BYDAY yearly'],
    ['FREQ=WEEKLY;BYDAY=1MO', 'BYDAY weekly ordinal'],
    ['FREQ=WEEKLY;BYDAY=MO,MO', 'BYDAY duplicates'],
    ['FREQ=WEEKLY;BYDAY=XX', 'BYDAY unknown'],
    ['FREQ=WEEKLY;BYDAY=', 'BYDAY empty'],
    ['FREQ=MONTHLY;BYDAY=MO', 'BYDAY monthly without ordinal'],
    ['FREQ=MONTHLY;BYDAY=5MO', 'BYDAY monthly 5th'],
    ['FREQ=MONTHLY;BYDAY=-2MO', 'BYDAY monthly -2'],
    ['FREQ=MONTHLY;BYDAY=+1MO', 'BYDAY monthly with +'],
    ['FREQ=MONTHLY;BYDAY=1MO,2MO', 'BYDAY monthly two'],
    ['FREQ=MONTHLY;BYMONTHDAY=0', 'BYMONTHDAY 0'],
    ['FREQ=MONTHLY;BYMONTHDAY=32', 'BYMONTHDAY 32'],
    ['FREQ=MONTHLY;BYMONTHDAY=-1', 'BYMONTHDAY negative'],
    ['FREQ=MONTHLY;BYMONTHDAY=1,15', 'BYMONTHDAY list'],
    ['FREQ=WEEKLY;BYMONTHDAY=1', 'BYMONTHDAY weekly'],
    ['FREQ=MONTHLY;BYMONTHDAY=1;BYDAY=1MO', 'BYMONTHDAY + BYDAY'],
    ['FREQ=MONTHLY;BYSETPOS=1', 'BYSETPOS'],
    ['FREQ=DAILY;BYHOUR=9', 'BYHOUR'],
    ['FREQ=WEEKLY;WKST=SU', 'WKST'],
    ['FREQ=YEARLY;BYMONTH=2', 'BYMONTH'],
    ['FREQ=DAILY;X-FOO=1', 'unknown key'],
  ];
  it.each(rejected)('rejects %s (%s)', (text) => {
    expect(isValidRule(text)).toBe(false);
  });

  it('parses into a rule object', () => {
    expect(parseRule('FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR;UNTIL=20271231')).toEqual({
      ok: true,
      rule: { freq: 'MONTHLY', interval: 2, byNthDay: { n: -1, day: 'FR' }, until: '2027-12-31' },
    });
    expect(parseRule('FREQ=WEEKLY;BYDAY=MO,TH;COUNT=3')).toEqual({
      ok: true,
      rule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'TH'], count: 3 },
    });
  });

  it('the dependency-free grammar module gives the same answers', () => {
    for (const text of [...accepted, ...rejected.map(([t]) => t)]) {
      expect(grammar.isValidRule(text)).toBe(isValidRule(text));
    }
  });
});

describe('nextAfter / firstOnOrAfter', () => {
  const cases: [string, string, string, string, string | null][] = [
    // rule, start, after, nextAfter, (comment in name)
    ['FREQ=DAILY', '2027-01-01', '2027-01-01', '2027-01-02', null],
    ['FREQ=DAILY;INTERVAL=3', '2027-01-01', '2027-01-05', '2027-01-07', null],
    ['FREQ=WEEKLY', '2027-01-04', '2027-01-04', '2027-01-11', null],
    ['FREQ=WEEKLY;INTERVAL=2', '2027-01-04', '2027-01-05', '2027-01-18', null],
    // weekly multi-day (2027-01-04 is a Monday)
    ['FREQ=WEEKLY;BYDAY=MO,WE,FR', '2027-01-04', '2027-01-04', '2027-01-06', null],
    ['FREQ=WEEKLY;BYDAY=MO,WE,FR', '2027-01-04', '2027-01-08', '2027-01-11', null],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', '2027-01-04', '2027-01-08', '2027-01-18', null],
    // monthly on the 31st skips shorter months (RFC)
    ['FREQ=MONTHLY', '2027-01-31', '2027-01-31', '2027-03-31', null],
    ['FREQ=MONTHLY;BYMONTHDAY=31', '2027-01-31', '2027-03-31', '2027-05-31', null],
    ['FREQ=MONTHLY;BYMONTHDAY=30', '2027-01-30', '2027-01-30', '2027-03-30', null],
    // 29 February: monthly on day 29 hits February only in leap years
    ['FREQ=MONTHLY;BYMONTHDAY=29', '2027-01-29', '2027-01-29', '2027-03-29', null],
    ['FREQ=MONTHLY;BYMONTHDAY=29', '2028-01-29', '2028-01-29', '2028-02-29', null],
    // yearly on 29 February: only leap years
    ['FREQ=YEARLY', '2028-02-29', '2028-02-29', '2032-02-29', null],
    ['FREQ=YEARLY;INTERVAL=2', '2027-03-15', '2027-03-15', '2029-03-15', null],
    // Nth weekday, including the last one (-1)
    ['FREQ=MONTHLY;BYDAY=1MO', '2027-01-04', '2027-01-04', '2027-02-01', null],
    ['FREQ=MONTHLY;BYDAY=4TH', '2027-01-28', '2027-01-28', '2027-02-25', null],
    ['FREQ=MONTHLY;BYDAY=-1FR', '2027-01-29', '2027-01-29', '2027-02-26', null],
    ['FREQ=MONTHLY;INTERVAL=3;BYDAY=-1SU', '2027-01-31', '2027-01-31', '2027-04-25', null],
    // UNTIL is inclusive; past it there is none
    ['FREQ=DAILY;UNTIL=20270103', '2027-01-01', '2027-01-02', '2027-01-03', null],
    ['FREQ=DAILY;UNTIL=20270103', '2027-01-01', '2027-01-03', 'none', null],
    // COUNT is not applied here (routines count completions)
    ['FREQ=DAILY;COUNT=2', '2027-01-01', '2027-01-10', '2027-01-11', null],
    // an `after` before the start gives the first occurrence
    ['FREQ=WEEKLY;BYDAY=MO', '2027-01-06', '2027-01-01', '2027-01-11', null],
  ];
  it.each(cases)('%s from %s after %s → %s', (rule, start, after, expected) => {
    expect(nextAfter(rule, start, after)).toBe(expected === 'none' ? null : expected);
  });

  it('firstOnOrAfter includes the day itself when it matches', () => {
    expect(firstOnOrAfter('FREQ=WEEKLY;BYDAY=MO', '2027-01-04', '2027-01-11')).toBe('2027-01-11');
    expect(firstOnOrAfter('FREQ=WEEKLY;BYDAY=MO', '2027-01-06', '2027-01-06')).toBe('2027-01-11');
    expect(firstOnOrAfter('FREQ=DAILY', '2027-01-06', '2027-01-06')).toBe('2027-01-06');
    expect(firstOnOrAfter('FREQ=MONTHLY;BYMONTHDAY=31', '2027-02-01', '2027-02-01')).toBe(
      '2027-03-31',
    );
    expect(firstOnOrAfter('FREQ=MONTHLY;BYDAY=-1MO', '2027-02-01', '2027-02-01')).toBe(
      '2027-02-22',
    );
    expect(firstOnOrAfter('FREQ=DAILY;UNTIL=20270101', '2027-01-05', '2027-01-05')).toBeNull();
  });

  it('accepts a parsed rule and rejects an invalid text or date', () => {
    const parsed = parseRule('FREQ=DAILY');
    if (!parsed.ok) throw new Error('parse');
    expect(nextAfter(parsed.rule, '2027-01-01', '2027-01-01')).toBe('2027-01-02');
    expect(() => nextAfter('FREQ=HOURLY', '2027-01-01', '2027-01-01')).toThrow(RangeError);
    expect(() => nextAfter('FREQ=DAILY', '2027-02-30', '2027-01-01')).toThrow(RangeError);
  });
});

describe('nextFromCompletion', () => {
  const cases: [string, string, string | null][] = [
    ['FREQ=DAILY', '2027-01-05', '2027-01-06'],
    ['FREQ=DAILY;INTERVAL=7', '2027-01-05', '2027-01-12'],
    ['FREQ=WEEKLY', '2027-01-05', '2027-01-12'],
    ['FREQ=WEEKLY;INTERVAL=2', '2027-01-05', '2027-01-19'],
    // weekly with weekdays (2027-01-06 is a Wednesday): the next listed weekday after it
    ['FREQ=WEEKLY;BYDAY=MO,FR', '2027-01-06', '2027-01-08'],
    ['FREQ=WEEKLY;BYDAY=MO,FR', '2027-01-08', '2027-01-11'],
    ['FREQ=WEEKLY;BYDAY=WE', '2027-01-06', '2027-01-13'],
    // INTERVAL 2: later in the same week, else the first listed day two weeks later
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', '2027-01-06', '2027-01-08'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', '2027-01-08', '2027-01-18'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', '2027-01-10', '2027-01-18'],
    // monthly: plus months, clamped to the month's last day (manager choice)
    ['FREQ=MONTHLY', '2027-01-15', '2027-02-15'],
    ['FREQ=MONTHLY', '2027-01-31', '2027-02-28'],
    ['FREQ=MONTHLY', '2028-01-31', '2028-02-29'],
    ['FREQ=MONTHLY;INTERVAL=3', '2027-11-30', '2028-02-29'],
    // monthly on a day or an Nth weekday: that occurrence in the month INTERVAL months later or after
    ['FREQ=MONTHLY;BYMONTHDAY=15', '2027-01-10', '2027-02-15'],
    ['FREQ=MONTHLY;BYMONTHDAY=31', '2027-03-31', '2027-05-31'],
    ['FREQ=MONTHLY;BYDAY=-1FR', '2027-01-29', '2027-02-26'],
    ['FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO', '2027-01-20', '2027-03-01'],
    // yearly: plus years, 29 February → 28 February
    ['FREQ=YEARLY', '2027-06-01', '2028-06-01'],
    ['FREQ=YEARLY', '2028-02-29', '2029-02-28'],
    // UNTIL
    ['FREQ=DAILY;UNTIL=20270106', '2027-01-05', '2027-01-06'],
    ['FREQ=DAILY;UNTIL=20270106', '2027-01-06', null],
    ['FREQ=WEEKLY;BYDAY=MO;UNTIL=20270110', '2027-01-06', null],
  ];
  it.each(cases)('%s completed %s → %s', (rule, completedOn, expected) => {
    expect(nextFromCompletion(rule, completedOn)).toBe(expected);
  });
});

describe('endsWithCompletion', () => {
  it('ends when the completion count reaches COUNT', () => {
    expect(endsWithCompletion('FREQ=DAILY;COUNT=3', 0)).toBe(false);
    expect(endsWithCompletion('FREQ=DAILY;COUNT=3', 1)).toBe(false);
    expect(endsWithCompletion('FREQ=DAILY;COUNT=3', 2)).toBe(true);
    expect(endsWithCompletion('FREQ=DAILY;COUNT=1', 0)).toBe(true);
    expect(endsWithCompletion('FREQ=DAILY', 500)).toBe(false);
    expect(endsWithCompletion('FREQ=DAILY;UNTIL=20270101', 5)).toBe(false);
  });
});

describe('fast-forward: same results as walking from the start, cost independent of its age', () => {
  const rules = [
    'FREQ=DAILY',
    'FREQ=DAILY;INTERVAL=3',
    'FREQ=DAILY;INTERVAL=10;UNTIL=20270315',
    'FREQ=WEEKLY',
    'FREQ=WEEKLY;INTERVAL=3',
    'FREQ=WEEKLY;BYDAY=MO,WE,FR',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU',
    'FREQ=MONTHLY',
    'FREQ=MONTHLY;INTERVAL=5',
    'FREQ=MONTHLY;BYMONTHDAY=31',
    'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=29',
    'FREQ=MONTHLY;BYDAY=-1FR',
    'FREQ=MONTHLY;INTERVAL=3;BYDAY=2TU',
    'FREQ=MONTHLY;UNTIL=20270201',
    'FREQ=YEARLY',
    'FREQ=YEARLY;INTERVAL=3',
  ];
  // month ends, 29 February (leap and not), mid-week and mid-month starts
  const starts = ['2019-01-31', '2020-02-29', '2020-03-15', '2021-08-04', '2022-12-31'];
  const refs = ['2020-02-28', '2021-02-28', '2024-02-29', '2026-12-31', '2027-01-30', '2027-03-01'];
  const cases = rules.flatMap((r) =>
    starts.flatMap((st) => refs.map((ref) => [r, st, ref] as const)),
  );
  it(`agrees on ${cases.length} cases for nextAfter and firstOnOrAfter`, () => {
    for (const [r, st, ref] of cases) {
      expect([r, st, ref, nextAfter(r, st, ref)]).toEqual([
        r,
        st,
        ref,
        naiveOccurrence(r, st, ref, false),
      ]);
      expect([r, st, ref, firstOnOrAfter(r, st, ref)]).toEqual([
        r,
        st,
        ref,
        naiveOccurrence(r, st, ref, true),
      ]);
    }
  });

  it('a start in year 1 is answered quickly', () => {
    const t0 = Date.now();
    expect(nextAfter('FREQ=DAILY', '0001-01-01', '2027-01-01')).toBe('2027-01-02');
    expect(nextAfter('FREQ=WEEKLY;BYDAY=MO', '0001-01-01', '2027-01-01')).toBe('2027-01-04');
    expect(firstOnOrAfter('FREQ=MONTHLY;BYMONTHDAY=31', '0001-01-31', '2027-02-01')).toBe(
      '2027-03-31',
    );
    expect(nextAfter('FREQ=YEARLY', '0004-02-29', '2027-01-01')).toBe('2028-02-29');
    expect(Date.now() - t0).toBeLessThan(200);
  });
});
