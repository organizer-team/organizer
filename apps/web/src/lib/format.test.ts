import { describe, expect, it } from 'vitest';
import { formatRange, nb, NBSP } from './format.ts';
import { formatDate, formatWeekdayDate } from './dates.ts';
import { formatDay, formatMonth, formatTime } from './time.ts';
import { formatDays, formatDuration } from './duration.ts';

/** True when the value has no breakable space. */
const unbroken = (s: string) => !/[ \u2009\u202f]/.test(s);

describe('no line break inside a date or time value', () => {
  it('nb and ranges', () => {
    expect(nb('11:00 AM')).toBe(`11:00${NBSP}AM`);
    expect(nb('30\u202fDec')).toBe(`30${NBSP}Dec`);
    expect(formatRange('11:00 AM', '4:15 PM')).toBe(`11:00${NBSP}AM – 4:15${NBSP}PM`);
  });
  it('every formatter returns no-break spaces only', () => {
    const now = new Date(2026, 11, 30);
    for (const v of [
      formatTime('2026-12-30T11:00'),
      formatDate('2026-12-30', now),
      formatDate('2027-12-30', now),
      formatWeekdayDate('2026-12-30', now),
      formatDay('2026-12-30'),
      formatMonth('2026-12-30'),
      formatDuration(405),
      formatDays(3),
    ]) {
      expect(unbroken(v), JSON.stringify(v)).toBe(true);
      expect(v).toContain(NBSP);
    }
  });
});
