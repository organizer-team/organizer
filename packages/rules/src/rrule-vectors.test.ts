import { describe, expect, it } from 'vitest';
import {
  firstOnOrAfter,
  isValidDateRule,
  isValidRule,
  isValidTimedRule,
  nextAfter,
} from './index.js';
import fixture from './rrule-vectors.json' with { type: 'json' };

/** The shared RRULE vectors; db/tests.sql checks the same validity with is_valid_rrule. */
interface Vector {
  rule: string;
  valid: boolean;
  note?: string;
  until?: 'date' | 'timed';
  start?: string;
  dates?: string[];
}
const vectors = fixture.vectors as Vector[];

describe('shared RRULE vectors (rrule-vectors.json)', () => {
  it('has valid and invalid cases', () => {
    expect(vectors.some((v) => v.valid)).toBe(true);
    expect(vectors.some((v) => !v.valid)).toBe(true);
  });

  it.each(vectors.map((v) => [v.rule, v] as const))('%s', (_, v) => {
    expect(isValidRule(v.rule)).toBe(v.valid);
    if (!v.valid) return;
    expect(isValidDateRule(v.rule)).toBe(v.until !== 'timed');
    expect(isValidTimedRule(v.rule)).toBe(v.until !== 'date');
  });

  it.each(vectors.filter((v) => v.dates).map((v) => [v.rule, v] as const))(
    'occurrences of %s',
    (_, v) => {
      const start = v.start!;
      const got: string[] = [];
      let d = firstOnOrAfter(v.rule, start, start);
      while (d !== null && got.length < v.dates!.length + 1) {
        got.push(d);
        d = nextAfter(v.rule, start, d);
      }
      // rules with UNTIL end exactly at the listed dates; others are cut at the listed count
      expect(v.rule.includes('UNTIL=') ? got : got.slice(0, v.dates!.length)).toEqual(v.dates);
    },
  );
});
