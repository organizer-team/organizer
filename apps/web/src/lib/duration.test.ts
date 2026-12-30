import { describe, expect, it } from 'vitest';
import { formatDays, formatDuration } from './duration.ts';

const NB = '\u00a0';

describe('duration labels', () => {
  it('minutes and hours, one line each', () => {
    expect(formatDuration(15)).toBe(`15${NB}min`);
    expect(formatDuration(60)).toBe(`1${NB}h`);
    expect(formatDuration(90)).toBe(`1${NB}h${NB}30`);
    expect(formatDuration(405)).toBe(`6${NB}h${NB}45`);
    expect(formatDuration(65)).toBe(`1${NB}h${NB}05`);
  });
  it('days', () => {
    expect(formatDays(1)).toBe(`1${NB}day`);
    expect(formatDays(3)).toBe(`3${NB}days`);
  });
});
