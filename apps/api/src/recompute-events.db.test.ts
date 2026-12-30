import { readFile } from 'node:fs/promises';
import { createDb, type DB } from '@organizer/db';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatReport, recomputeEvents } from './maintenance/recompute-events.js';

// Superuser admin connection (scratch server only); never DATABASE_URL. The command runs as a
// privileged maintenance role; the superuser stands in for it here.
const adminUrl = dbTestAdminUrl('recompute-events.db.test.ts');
const DB_NAME = 'organizer_api_recompute_test';

function urlFor(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

describe.skipIf(!adminUrl)('recompute-events (real database)', () => {
  let client: pg.Client;
  let db: Kysely<DB>;
  let space: string;
  let userId: string;
  const ids: Record<string, string> = {};

  const states = async () => {
    const out = [];
    for (const id of Object.values(ids)) out.push(await state(id));
    return out;
  };
  const q = (text: string, params: unknown[] = []) => client.query(text, params);
  const state = async (id: string) =>
    (
      await q(
        `select start_at, end_at, recurrence_end_at, version, updated_at, updated_by, xmin::text as xmin,
                (select count(*)::int from revisions where entity_id = e.id) as revisions
           from events e where id = $1`,
        [id],
      )
    ).rows[0] as {
      start_at: Date;
      end_at: Date;
      recurrence_end_at: Date | null;
      version: number;
      updated_at: Date;
      updated_by: string | null;
      xmin: string;
      revisions: number;
    };

  async function insertEvent(
    name: string,
    f: { startLocal: string; endLocal: string; tz: string; rrule?: string },
    derived: [string, string, string | null],
  ) {
    const { rows } = await q(
      `with e as (
         insert into entities (space_id, kind, title) values ($1, 'event', $2) returning id
       )
       insert into events (id, space_id, start_local, end_local, timezone, rrule,
                           start_at, end_at, recurrence_end_at, created_by)
       select id, $1, $3, $4, $5, $6, $7, $8, $9, $10 from e returning id`,
      [space, name, f.startLocal, f.endLocal, f.tz, f.rrule ?? null, ...derived, userId],
    );
    ids[name] = rows[0].id as string;
  }

  beforeAll(async () => {
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    const root = new pg.Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`drop database if exists ${DB_NAME}`);
    await root.query(`create database ${DB_NAME}`);
    await root.end();
    client = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await client.connect();
    await q(schema);
    const user = await q(
      `insert into users (keycloak_sub, email, idp_name) values ('s1', 'a@example.com', 'A') returning id`,
    );
    userId = user.rows[0].id as string;
    space = (
      await q(`select id from spaces where created_by = $1 and is_personal`, [user.rows[0].id])
    ).rows[0].id as string;
    // Weekly in Berlin across the 2027-03-28 DST change: 09:00 CET = 08:00Z, the third
    // occurrence (2027-04-05) 09:00 CEST = 07:00Z. Stored wrong (as if UTC+1 all along).
    await insertEvent(
      'dst',
      {
        startLocal: '2027-03-22 09:00',
        endLocal: '2027-03-22 10:00',
        tz: 'Europe/Berlin',
        rrule: 'FREQ=WEEKLY;COUNT=3',
      },
      ['2027-03-22T08:00:00Z', '2027-03-22T09:00:00Z', '2027-04-05T09:00:00Z'],
    );
    // Correct values: must not be updated at all.
    await insertEvent(
      'ok',
      { startLocal: '2027-01-15 09:00', endLocal: '2027-01-15 10:00', tz: 'Europe/Amsterdam' },
      ['2027-01-15T08:00:00Z', '2027-01-15T09:00:00Z', '2027-01-15T09:00:00Z'],
    );
    // A nonexistent local time (the gap): 02:30 moves forward to 03:30 CEST = 01:30Z. Then trashed
    // and archived, and corrupted: still recomputed, without a version.
    await insertEvent(
      'gap',
      { startLocal: '2027-03-28 02:30', endLocal: '2027-03-28 04:00', tz: 'Europe/Berlin' },
      ['2000-01-01T00:00:00Z', '2000-01-01T01:00:00Z', '2000-01-01T01:00:00Z'],
    );
    await q(`update events set archived_at = now(), deleted_at = now() where id = $1`, [ids.gap]);
    db = createDb(urlFor(adminUrl!, DB_NAME));
  });

  afterAll(async () => {
    await db?.destroy();
    await client?.end();
    const root = new pg.Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`drop database if exists ${DB_NAME}`);
    await root.end();
  });

  it('--dry-run reports the differences and changes nothing', async () => {
    const before = await states();
    const r = await recomputeEvents(db, { dryRun: true });
    expect(r.checked).toBe(3);
    expect(r.failed).toEqual([]);
    expect(r.changed.map((c) => c.id).sort()).toEqual([ids.dst, ids.gap].sort());
    expect(r.changed.find((c) => c.id === ids.dst)).toEqual({
      id: ids.dst,
      before: {
        startAt: '2027-03-22T08:00:00.000Z',
        endAt: '2027-03-22T09:00:00.000Z',
        recurrenceEndAt: '2027-04-05T09:00:00.000Z',
      },
      after: {
        startAt: '2027-03-22T08:00:00.000Z',
        endAt: '2027-03-22T09:00:00.000Z',
        recurrenceEndAt: '2027-04-05T08:00:00.000Z',
      },
    });
    const report = formatReport(r);
    expect(report).toContain(
      `would update ${ids.dst}: recurrenceEndAt 2027-04-05T09:00:00.000Z -> 2027-04-05T08:00:00.000Z`,
    );
    expect(report.split('\n').at(-1)).toBe('dry run: checked 3, would update 2, failed 0');
    expect(await states()).toEqual(before);
  });

  it('updates only the rows that differ, with no version, revision, updated_at/updated_by change or notification', async () => {
    const before = {
      dst: await state(ids.dst!),
      ok: await state(ids.ok!),
      gap: await state(ids.gap!),
    };
    // no live notification: LISTEN on the channel the triggers notify
    const listener = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await listener.connect();
    const notices: string[] = [];
    listener.on('notification', (n) => notices.push(n.payload ?? ''));
    await listener.query('listen organizer_changes');
    const r = await recomputeEvents(db, { batchSize: 2 }); // two batches
    await listener.query('select 1'); // a round trip: pending notifications are delivered by now
    await new Promise((resolve) => setTimeout(resolve, 200));
    await listener.end();
    expect(notices).toEqual([]);
    expect(r.checked).toBe(3);
    expect(r.changed).toHaveLength(2);
    expect(formatReport(r).split('\n').at(-1)).toBe('checked 3, updated 2, failed 0');

    const dst = await state(ids.dst!);
    expect(dst.recurrence_end_at?.toISOString()).toBe('2027-04-05T08:00:00.000Z');
    const gap = await state(ids.gap!);
    expect([gap.start_at.toISOString(), gap.end_at.toISOString()]).toEqual([
      '2027-03-28T01:30:00.000Z',
      '2027-03-28T02:00:00.000Z',
    ]);
    expect(gap.recurrence_end_at?.toISOString()).toBe('2027-03-28T02:00:00.000Z');
    for (const [name, now] of [
      ['dst', dst],
      ['gap', gap],
    ] as const) {
      expect(now.updated_by).toBe(userId);
      expect([now.version, now.updated_at, now.updated_by, now.revisions]).toEqual([
        before[name].version,
        before[name].updated_at,
        before[name].updated_by,
        before[name].revisions,
      ]);
    }
    // the unchanged row was not written at all (same row version)
    expect((await state(ids.ok!)).xmin).toBe(before.ok.xmin);
    // a second run finds nothing
    const again = await recomputeEvents(db);
    expect([again.checked, again.changed.length]).toEqual([3, 0]);
  });
});
