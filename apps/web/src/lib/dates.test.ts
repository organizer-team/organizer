import { describe, expect, it } from 'vitest';
import { daysFromToday, formatDate, formatDue, formatTime24, formatWeekdayDate } from './dates.ts';

const now = new Date(2026, 11, 22, 12, 0); // Tue\u00a022\u00a0Dec 2026

describe('dates (the mockups: day before month)', () => {
  it('formatDate: "19\u00a0Dec", the year when it is not this year', () => {
    expect(formatDate('2026-12-19', now)).toBe('19\u00a0Dec');
    expect(formatDate('2027-03-04', now)).toBe('4\u00a0Mar\u00a02027');
  });

  it('formatDue: Today, Tomorrow, the weekday this week, else the date', () => {
    expect(formatDue('2026-12-22', now)).toBe('Today');
    expect(formatDue('2026-12-23', now)).toBe('Tomorrow');
    expect(formatDue('2026-12-26', now)).toBe('Sat');
    expect(formatDue('2026-12-29', now)).toBe('29\u00a0Dec');
    expect(formatDue('2026-12-19', now)).toBe('19\u00a0Dec');
  });

  it('formatWeekdayDate and daysFromToday', () => {
    expect(formatWeekdayDate('2026-12-18', now)).toBe('Fri\u00a018\u00a0Dec');
    expect(daysFromToday('2026-12-20', now)).toBe(-2);
    expect(daysFromToday('2027-01-01', now)).toBe(10);
  });
});

describe('formatTime24', () => {
  it('is 24-hour HH:mm in the device zone', () => {
    expect(formatTime24(new Date(2026, 11, 3, 14, 5))).toBe('14:05');
    expect(formatTime24(new Date(2026, 11, 3, 0, 7).toISOString())).toBe('00:07');
  });
});
