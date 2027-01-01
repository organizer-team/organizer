import { describe, expect, it } from 'vitest';
import {
  calcDurationSeconds,
  calcEndedAt,
  calcStartedAt,
  formatDuration,
  formatTimerClock,
  fromLocalDateTimeInput,
  toLocalDateTimeInput,
} from './time-log-calc.ts';

describe('time-log-calc', () => {
  const start = '2027-01-01T10:00:00.000Z';
  const end = '2027-01-01T11:25:00.000Z';
  const durationSeconds = 85 * 60; // 5100s

  it('calculates duration from Start + End', () => {
    expect(calcDurationSeconds(start, end)).toBe(durationSeconds);
    expect(calcDurationSeconds(end, start)).toBeNull();
    expect(calcDurationSeconds(start, start)).toBeNull();
    expect(calcDurationSeconds('invalid', end)).toBeNull();
  });

  it('calculates End from Start + Duration', () => {
    expect(calcEndedAt(start, durationSeconds)).toBe(end);
    expect(calcEndedAt(start, 0)).toBeNull();
    expect(calcEndedAt(start, -60)).toBeNull();
    expect(calcEndedAt('invalid', 60)).toBeNull();
  });

  it('calculates Start from End + Duration', () => {
    expect(calcStartedAt(end, durationSeconds)).toBe(start);
    expect(calcStartedAt(end, 0)).toBeNull();
    expect(calcStartedAt(end, -60)).toBeNull();
    expect(calcStartedAt('invalid', 60)).toBeNull();
  });

  it('formats durations and timer clocks', () => {
    expect(formatDuration(0)).toBe('0m');
    expect(formatDuration(30)).toBe('< 1m');
    expect(formatDuration(60)).toBe('1m');
    expect(formatDuration(3600)).toBe('1h');
    expect(formatDuration(5100)).toBe('1h 25m');

    expect(formatTimerClock(0)).toBe('00:00:00');
    expect(formatTimerClock(312)).toBe('00:05:12');
    expect(formatTimerClock(3661)).toBe('01:01:01');
  });

  it('round-trips local datetime-local strings', () => {
    const local = toLocalDateTimeInput(start);
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const iso = fromLocalDateTimeInput(local);
    expect(iso).toBe(start);
    expect(fromLocalDateTimeInput('')).toBeNull();
    expect(toLocalDateTimeInput('not-a-date')).toBe('');
  });
});
