import { describe, expect, it } from 'vitest';
import {
  daysFromToday,
  formatDate,
  formatDue,
  formatTime24,
  formatWeekdayDate,
  setDateTimeFormat,
} from './dates.ts';

const now = new Date(2026, 11, 22, 12, 0); // Tue\u00a022\u00a0Dec 2026

describe('dates (the mockups: day before month)', () => {
  it('formatDate: "19\u00a0Dec", the year when it is not this year', () => {
    expect(formatDate('2026-12-19', now)).toBe('19\u00a0Dec');
    expect(formatDate('2027-03-04', now)).toBe('4\u00a0Mar\u00a02027');
  });

  it('formatDate respects dmy, mdy, and iso formats', () => {
    expect(formatDate('2026-12-19', now, 'dmy')).toBe('19\u00a0Dec');
    expect(formatDate('2026-12-19', now, 'mdy')).toBe('Dec\u00a019');
    expect(formatDate('2027-03-04', now, 'mdy')).toBe('Mar\u00a04,\u00a02027');
    expect(formatDate('2026-12-19', now, 'iso')).toBe('2026-12-19');
    expect(formatDate('2027-03-04', now, 'iso')).toBe('2027-03-04');
  });

  it('formatDue: Today, Tomorrow, the weekday this week, else the date', () => {
    expect(formatDue('2026-12-22', now)).toBe('Today');
    expect(formatDue('2026-12-23', now)).toBe('Tomorrow');
    expect(formatDue('2026-12-26', now)).toBe('Sat');
    expect(formatDue('2026-12-29', now)).toBe('29\u00a0Dec');
    expect(formatDue('2026-12-19', now)).toBe('19\u00a0Dec');
    expect(formatDue('2026-12-19', now, 'iso')).toBe('2026-12-19');
  });

  it('formatWeekdayDate and daysFromToday', () => {
    expect(formatWeekdayDate('2026-12-18', now)).toBe('Fri\u00a018\u00a0Dec');
    expect(formatWeekdayDate('2026-12-18', now, 'mdy')).toBe('Fri\u00a0Dec\u00a018');
    expect(formatWeekdayDate('2026-12-18', now, 'iso')).toBe('Fri\u00a02026-12-18');
    expect(daysFromToday('2026-12-20', now)).toBe(-2);
    expect(daysFromToday('2027-01-01', now)).toBe(10);
  });
});

describe('formatTime24', () => {
  it('is 24-hour HH:mm in the device zone by default and supports 12h', () => {
    expect(formatTime24(new Date(2026, 11, 3, 14, 5))).toBe('14:05');
    expect(formatTime24(new Date(2026, 11, 3, 0, 7).toISOString())).toBe('00:07');
    expect(formatTime24(new Date(2026, 11, 3, 14, 5), '12h')).toBe('2:05\u00a0PM');
    expect(formatTime24(new Date(2026, 11, 3, 0, 7), '12h')).toBe('12:07\u00a0AM');
    expect(formatTime24(new Date(2026, 11, 3, 12, 0), '12h')).toBe('12:00\u00a0PM');
  });

  it('uses active preference from setDateTimeFormat', () => {
    setDateTimeFormat({ dateFormat: 'iso', timeFormat: '12h' });
    try {
      expect(formatDate('2026-12-19', now)).toBe('2026-12-19');
      expect(formatTime24(new Date(2026, 11, 3, 14, 5))).toBe('2:05\u00a0PM');
    } finally {
      setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' });
    }
  });
});
