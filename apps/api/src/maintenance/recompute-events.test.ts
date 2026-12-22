import { describe, expect, it } from 'vitest';
import { exitCodeOf, parseArgs } from './recompute-events.js';

describe('recompute-events command line', () => {
  it('parses --dry-run and ignores a -- separator', () => {
    expect(parseArgs([])).toEqual({ dryRun: false });
    expect(parseArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(parseArgs(['--', '--dry-run'])).toEqual({ dryRun: true });
  });

  it('rejects unknown arguments with the usage', () => {
    const r = parseArgs(['--dryrun', 'x']);
    expect(r).toEqual({
      error: 'Unknown argument(s): --dryrun x. Usage: recompute-events [--dry-run]',
    });
  });

  it('exit status 1 only when a row could not be computed', () => {
    const base = { dryRun: false, checked: 2, changed: [] };
    expect(exitCodeOf({ ...base, failed: [] })).toBe(0);
    expect(exitCodeOf({ ...base, failed: [{ id: 'x', error: 'bad' }] })).toBe(1);
  });
});
