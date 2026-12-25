import { describe, expect, it } from 'vitest';
import { splitLinks } from '../components/task/Linkified.tsx';
import {
  describeRule,
  draftFromTask,
  monthlyLabels,
  nthOf,
  previewDates,
  ruleFromDraft,
  weekdayOf,
  type RepeatDraft,
} from './repeat.ts';

const anchor = '2030-01-18'; // Friday, the third Friday of January
const base = (over: Partial<RepeatDraft> = {}): RepeatDraft => ({
  ...draftFromTask({ repeatRule: null, repeatMode: 'by_schedule' }, anchor),
  ...over,
});

describe('repeat rules', () => {
  it('weekday and nth of a date', () => {
    expect(weekdayOf(anchor)).toBe('FR');
    expect(nthOf(anchor)).toBe(3);
    expect(nthOf('2030-01-31')).toBe(-1);
    expect(monthlyLabels(anchor)).toEqual({ day: 'On day 18', nth: 'On the third Friday' });
    expect(monthlyLabels('2030-01-31').nth).toBe('On the last Thursday');
  });

  it('each frequency becomes the RRULE subset', () => {
    expect(ruleFromDraft(base({ frequency: 'none' }), anchor)).toBeNull();
    expect(ruleFromDraft(base({ frequency: 'daily' }), anchor)).toBe('FREQ=DAILY');
    expect(ruleFromDraft(base({ frequency: 'weekly', weekdays: ['WE', 'MO'] }), anchor)).toBe(
      'FREQ=WEEKLY;BYDAY=MO,WE',
    );
    expect(ruleFromDraft(base({ frequency: 'monthly' }), anchor)).toBe(
      'FREQ=MONTHLY;BYMONTHDAY=18',
    );
    expect(ruleFromDraft(base({ frequency: 'monthly', monthlyBy: 'nth' }), anchor)).toBe(
      'FREQ=MONTHLY;BYDAY=3FR',
    );
    expect(ruleFromDraft(base({ frequency: 'yearly' }), anchor)).toBe('FREQ=YEARLY');
    expect(ruleFromDraft(base({ frequency: 'custom', interval: 3, unit: 'days' }), anchor)).toBe(
      'FREQ=DAILY;INTERVAL=3',
    );
    expect(
      ruleFromDraft(
        base({ frequency: 'custom', interval: 2, unit: 'weeks', weekdays: ['FR'] }),
        anchor,
      ),
    ).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR');
  });

  it('ends: never, on a date, after N times', () => {
    expect(
      ruleFromDraft(base({ frequency: 'daily', end: 'date', until: '2030-03-01' }), anchor),
    ).toBe('FREQ=DAILY;UNTIL=20300301');
    expect(ruleFromDraft(base({ frequency: 'daily', end: 'count', count: 4 }), anchor)).toBe(
      'FREQ=DAILY;COUNT=4',
    );
  });

  it('a stored rule opens in the editor and describes itself', () => {
    const d = draftFromTask(
      { repeatRule: 'FREQ=MONTHLY;BYDAY=3FR;COUNT=5', repeatMode: 'ask' },
      anchor,
    );
    expect(d).toMatchObject({
      frequency: 'monthly',
      monthlyBy: 'nth',
      end: 'count',
      count: 5,
      mode: 'ask',
    });
    expect(
      draftFromTask(
        { repeatRule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', repeatMode: 'by_schedule' },
        anchor,
      ),
    ).toMatchObject({
      frequency: 'custom',
      unit: 'weeks',
      interval: 2,
      weekdays: ['TU'],
    });
    expect(describeRule('FREQ=WEEKLY;BYDAY=MO,WE')).toBe('Weekly on Mon, Wed');
    expect(describeRule('FREQ=DAILY;INTERVAL=2;UNTIL=20300301')).toBe(
      'Every 2 days, until 2030-03-01',
    );
    expect(describeRule(null)).toBe('Does not repeat');
  });

  it('preview: the next 3 dates from the anchor (or today), COUNT and UNTIL respected', () => {
    expect(previewDates('FREQ=MONTHLY;BYDAY=3FR', anchor, '2029-12-01')).toEqual([
      '2030-01-18',
      '2030-02-15',
      '2030-03-15',
    ]);
    expect(previewDates('FREQ=DAILY', '2030-01-01', '2030-01-10')).toEqual([
      '2030-01-10',
      '2030-01-11',
      '2030-01-12',
    ]);
    expect(previewDates('FREQ=DAILY;COUNT=2', anchor, anchor)).toEqual([
      '2030-01-18',
      '2030-01-19',
    ]);
    expect(previewDates('FREQ=DAILY;UNTIL=20300119', anchor, anchor)).toEqual([
      '2030-01-18',
      '2030-01-19',
    ]);
  });
});

describe('description links', () => {
  it('splits http(s) URLs out of plain text, trailing punctuation stays text', () => {
    expect(splitLinks('See https://a.test/x. And http://b.test')).toEqual([
      { text: 'See ' },
      { text: 'https://a.test/x', url: 'https://a.test/x' },
      { text: '. And ' },
      { text: 'http://b.test', url: 'http://b.test' },
    ]);
    expect(splitLinks('javascript:alert(1) ftp://x')).toEqual([
      { text: 'javascript:alert(1) ftp://x' },
    ]);
  });
});
