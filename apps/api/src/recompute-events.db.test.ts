import { createDb } from '@organizer/db';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recomputeEvents } from './maintenance/recompute-events.js';
import { startDbHarness, type DbHarness } from './test-utils/db-harness.js';

const adminUrl = dbTestAdminUrl('recompute-events.db.test.ts');

describe.skipIf(!adminUrl)('recompute-events (real database)', () => {
  let h: DbHarness;

  beforeAll(async () => {
    h = await startDbHarness(adminUrl!, 'organizer_test_recompute');
  }, 30_000);

  afterAll(async () => {
    await h?.close();
  });

  it('recomputes stale derived instants on registry events without bumping version', async () => {
    const t = await h.team('rec');
    const cals = (await h.call('GET', `/api/spaces/${t.space}/calendars`, t.owner)).json() as {
      calendars: { id: string }[];
    };
    const calId = cals.calendars[0]!.id;

    const created = (
      await h.call('POST', `/api/spaces/${t.space}/entities`, t.owner, {
        title: 'Standup',
        event: {
          calendarId: calId,
          allDay: false,
          startLocal: '2027-01-10T09:00',
          endLocal: '2027-01-10T09:30',
          timezone: 'UTC',
        },
      })
    ).json() as { id: string; version: number };

    // Corrupt start_at directly as superuser
    await h.q(`update registry set start_at = '2020-01-01T00:00:00Z' where id = $1`, [created.id]);

    const adminDb = createDb(h.dbUrl);
    try {
      const dry = await recomputeEvents(adminDb, { dryRun: true });
      expect(dry.changed.some((c) => c.id === created.id)).toBe(true);

      const applied = await recomputeEvents(adminDb, { dryRun: false });
      expect(applied.changed.some((c) => c.id === created.id)).toBe(true);

      const after = await h.q(`select start_at, version from registry where id = $1`, [created.id]);
      expect(new Date(after.rows[0].start_at).toISOString()).toBe('2027-01-10T09:00:00.000Z');
      expect(after.rows[0].version).toBe(created.version);
    } finally {
      await adminDb.destroy();
    }
  });
});
