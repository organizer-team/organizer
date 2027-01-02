import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDbHarness, type DbHarness } from './test-utils/db-harness.js';

const adminUrl = dbTestAdminUrl('stream.db.test.ts');

describe.skipIf(!adminUrl)('GET /api/stream (real database)', () => {
  let h: DbHarness;

  beforeAll(async () => {
    h = await startDbHarness(adminUrl!, 'organizer_test_stream');
  }, 30_000);

  afterAll(async () => {
    await h?.close();
  });

  it('rejects unauthenticated stream requests with 401', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/stream' });
    expect(res.statusCode).toBe(401);
  });
});
