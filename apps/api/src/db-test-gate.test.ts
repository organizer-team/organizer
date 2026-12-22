import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('dbTestAdminUrl (database test gate)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns DB_TEST_ADMIN_URL when set', () => {
    vi.stubEnv('DB_TEST_ADMIN_URL', 'postgresql://x@h/db');
    vi.stubEnv('CI', 'true');
    expect(dbTestAdminUrl('a.test.ts')).toBe('postgresql://x@h/db');
  });

  it('without it in CI: throws a clear error', () => {
    vi.stubEnv('DB_TEST_ADMIN_URL', '');
    vi.stubEnv('CI', 'true');
    vi.stubEnv('SKIP_DB_TESTS', '');
    expect(() => dbTestAdminUrl('a.test.ts')).toThrow(
      /a\.test\.ts: DB_TEST_ADMIN_URL is not set.*CI=true/,
    );
  });

  it('without it locally (or with SKIP_DB_TESTS=1 in CI): warns and skips', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('DB_TEST_ADMIN_URL', '');
    vi.stubEnv('CI', '');
    expect(dbTestAdminUrl('a.test.ts')).toBeUndefined();
    vi.stubEnv('CI', 'true');
    vi.stubEnv('SKIP_DB_TESTS', '1');
    expect(dbTestAdminUrl('b.test.ts')).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toMatch(/WARNING: a\.test\.ts: .*SKIPPED/);
  });
});
