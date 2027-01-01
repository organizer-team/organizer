import { afterEach, describe, expect, it } from 'vitest';
import { formatRange, nb, NBSP } from './format.ts';
import {
  formatDate,
  formatDateFull,
  formatDateTime,
  formatTime24,
  formatWeekdayDate,
  setDateTimeFormat,
} from './dates.ts';
import { formatDay, formatMonth, formatTime } from './time.ts';
import { formatDays, formatDuration } from './duration.ts';
import { formatDateField, parseDateField } from '../components/ui/date-picker.tsx';

/** True when the value has no breakable space. */
const unbroken = (s: string) => !/[ \u2009\u202f]/.test(s);

afterEach(() => {
  setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' });
});

describe('no line break inside a date or time value', () => {
  it('nb and ranges', () => {
    expect(nb('11:00 AM')).toBe(`11:00${NBSP}AM`);
    expect(nb('30\u202fDec')).toBe(`30${NBSP}Dec`);
    expect(formatRange('11:00 AM', '4:15 PM')).toBe(`11:00${NBSP}AM – 4:15${NBSP}PM`);
  });
  it('every formatter returns no-break spaces only', () => {
    const now = new Date(2026, 11, 30);
    for (const v of [
      formatTime('2026-12-30T11:00', '12h'),
      formatDate('2026-12-30', now, 'dmy'),
      formatDate('2027-12-30', now, 'dmy'),
      formatWeekdayDate('2026-12-30', now, 'dmy'),
      formatDay('2026-12-30', 'dmy'),
      formatMonth('2026-12-30'),
      formatDuration(405),
      formatDays(3),
    ]) {
      expect(unbroken(v), JSON.stringify(v)).toBe(true);
      expect(v).toContain(NBSP);
    }
  });
});

describe('user date/time format preferences', () => {
  const now = new Date(2027, 0, 1);
  const localInstant = new Date(2027, 0, 1, 18, 32);

  it('respects ISO + 24h', () => {
    setDateTimeFormat({ dateFormat: 'iso', timeFormat: '24h' });
    expect(formatDate('2027-01-01', now)).toBe('2027-01-01');
    expect(formatDateFull('2027-01-01')).toBe('2027-01-01');
    expect(formatTime('2027-01-01T18:32')).toBe('18:32');
    expect(formatTime24(localInstant)).toBe('18:32');
    expect(formatDay('2027-01-01')).toBe(`Fri,${NBSP}2027-01-01`);
    expect(formatDateTime(localInstant)).toBe(`2027-01-01,${NBSP}18:32`);
    expect(formatDateField('2027-01-01')).toBe('2027-01-01');
    expect(parseDateField('2027-01-01')).toBe('2027-01-01');
  });

  it('respects MDY + 12h', () => {
    setDateTimeFormat({ dateFormat: 'mdy', timeFormat: '12h' });
    expect(formatDate('2027-01-01', now)).toBe(`Jan${NBSP}1`);
    expect(formatDateFull('2027-01-01')).toBe(`Jan${NBSP}1,${NBSP}2027`);
    expect(formatTime('2027-01-01T18:32')).toBe(`6:32${NBSP}PM`);
    expect(formatTime24(localInstant)).toBe(`6:32${NBSP}PM`);
    expect(formatDay('2027-01-01')).toBe(`Fri,${NBSP}Jan${NBSP}1`);
    expect(formatDateTime(localInstant)).toBe(`Jan${NBSP}1,${NBSP}2027,${NBSP}6:32${NBSP}PM`);
    expect(formatDateField('2027-01-16')).toBe('01/16/2027');
    expect(parseDateField('01/16/2027')).toBe('2027-01-16');
  });

  it('respects DMY + 24h', () => {
    setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' });
    expect(formatDate('2027-01-01', now)).toBe(`1${NBSP}Jan`);
    expect(formatDateFull('2027-01-01')).toBe(`1${NBSP}Jan${NBSP}2027`);
    expect(formatTime('2027-01-01T18:32')).toBe('18:32');
    expect(formatTime24(localInstant)).toBe('18:32');
    expect(formatDay('2027-01-01')).toBe(`Fri,${NBSP}1${NBSP}Jan`);
    expect(formatDateTime(localInstant)).toBe(`1${NBSP}Jan${NBSP}2027,${NBSP}18:32`);
    expect(formatDateField('2027-01-16')).toBe('16.01.2027');
    expect(parseDateField('16.01.2027')).toBe('2027-01-16');
  });
});
