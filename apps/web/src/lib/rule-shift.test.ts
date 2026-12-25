import { describe, expect, it } from 'vitest';
import { RuleShiftRefused, shiftRule } from './rule-shift.ts';

describe('shiftRule', () => {
  it('weekly BYDAY: the moved weekday is replaced, the others kept', () => {
    // 2030-01-16 is a Wednesday
    expect(shiftRule('FREQ=WEEKLY;BYDAY=WE', '2030-01-16', '2030-01-17')).toBe(
      'FREQ=WEEKLY;BYDAY=TH',
    );
    expect(shiftRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', '2030-01-16', '2030-01-18')).toBe(
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR',
    );
    expect(shiftRule('FREQ=WEEKLY;BYDAY=WE', '2030-01-16', '2030-01-16')).toBeNull();
    expect(shiftRule('FREQ=DAILY', '2030-01-16', '2030-01-17')).toBeNull();
  });

  it('monthly BYMONTHDAY becomes the new day', () => {
    expect(shiftRule('FREQ=MONTHLY;BYMONTHDAY=16', '2030-01-16', '2030-01-20')).toBe(
      'FREQ=MONTHLY;BYMONTHDAY=20',
    );
  });

  it('Nth weekday: the new weekday, N kept in the same week, else the new N', () => {
    // 3rd Wednesday (16th) → Thursday 17th, still the 3rd week
    expect(shiftRule('FREQ=MONTHLY;BYDAY=3WE', '2030-01-16', '2030-01-17')).toBe(
      'FREQ=MONTHLY;BYDAY=3TH',
    );
    // → Wednesday 23rd, the 4th week
    expect(shiftRule('FREQ=MONTHLY;BYDAY=3WE', '2030-01-16', '2030-01-23')).toBe(
      'FREQ=MONTHLY;BYDAY=4WE',
    );
  });

  it('a fifth week: -1 only when the rule already said -1, else refused', () => {
    expect(() => shiftRule('FREQ=MONTHLY;BYDAY=4WE', '2030-01-23', '2030-01-30')).toThrow(
      RuleShiftRefused,
    );
    // the last Wednesday (30th) → the last Thursday (31st): stays -1
    expect(shiftRule('FREQ=MONTHLY;BYDAY=-1WE', '2030-01-30', '2030-01-31')).toBe(
      'FREQ=MONTHLY;BYDAY=-1TH',
    );
  });

  it('-1 moved to a day that is not the last of its weekday takes that N', () => {
    expect(shiftRule('FREQ=MONTHLY;BYDAY=-1WE', '2026-03-25', '2026-03-23')).toBe(
      'FREQ=MONTHLY;BYDAY=4MO',
    );
  });
});
