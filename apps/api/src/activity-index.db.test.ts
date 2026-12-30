import { readFile } from 'node:fs/promises';
import { createDb, type DB } from '@organizer/db';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activityFeedQuery } from './content/activity.js';
import { withUserTx } from './db/with-user-tx.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('activity-index.db.test.ts');
const DB_NAME = 'organizer_api_activity_index_test';
const LOGIN = 'organizer_api_activity_index_test_login';
const PASSWORD = 'organizer-api-activity-index-test-login';

function urlFor(url: string, name: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

async function admin<T>(url: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Index names used anywhere in an EXPLAIN (format json) plan. */
function indexesOf(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => indexesOf(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'Index Name' && typeof v === 'string') out.add(v);
      else indexesOf(v, out);
    }
  }
  return out;
}

describe.skipIf(!adminUrl)('activity feed query uses the feed indexes (real database)', () => {
  let db: Kysely<DB>;
  let userId: string;
  let spaceId: string;

  beforeAll(async () => {
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`create database ${DB_NAME}`);
    });
    await admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query(schema);
      await c.query(`do $$ begin
        if not exists (select from pg_roles where rolname = '${LOGIN}') then
          create role ${LOGIN} login password '${PASSWORD}';
        end if; end $$`);
      await c.query(`grant organizer_app, organizer_auth to ${LOGIN} with inherit false`);
      userId = (
        await c.query<{ id: string }>(
          `insert into users (keycloak_sub, email, idp_name)
           values ('sub-act', 'act@example.com', 'Act') returning id`,
        )
      ).rows[0]!.id;
      spaceId = (
        await c.query<{ id: string }>(
          'select id from spaces where is_personal and created_by = $1',
          [userId],
        )
      ).rows[0]!.id;
      await c.query(`select set_config('app.user_id', $1, false)`, [userId]);
      // ~5 000 rows per source: tasks (5 000 revisions), completions and link_log rows
      await c.query(
        `with e as (
           insert into entities (space_id, kind, title)
           select $1, 'task', 'T' || g from generate_series(1, 5000) g
           returning id
         )
         insert into tasks (id, space_id) select id, $1 from e`,
        [spaceId],
      );
      await c.query(
        `insert into task_completions (space_id, task_id, completed_at, completed_by, before_state, task_version)
         select t.space_id, t.id, now() - (row_number() over () || ' minutes')::interval, $1::uuid, '{}', 1
           from tasks t`,
        [userId],
      );
      await c.query(
        `insert into link_log (space_id, op, owner_type, owner_id, target_type, target_id, link_id, created_by, created_at)
         select t.space_id, 'linked', 'project', gen_random_uuid(), 'task', t.id, gen_random_uuid(), $1::uuid,
                now() - (row_number() over () || ' seconds')::interval
           from tasks t`,
        [userId],
      );
      await c.query('analyze');
    });
    db = createDb(urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD }));
  });

  afterAll(async () => {
    await db?.destroy();
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`drop role if exists ${LOGIN}`);
    });
  });

  /** EXPLAIN of the query as the API runs it (withUserTx: organizer_app, app.user_id, RLS). */
  async function plan(query: RawBuilder<unknown>): Promise<Set<string>> {
    return withUserTx(db, userId, async (trx) => {
      await sql`set local enable_seqscan = off`.execute(trx);
      const role = await sql<{ r: string }>`select current_user as r`.execute(trx);
      expect(role.rows[0]!.r).toBe('organizer_app');
      const { rows } = await sql<{
        'QUERY PLAN': unknown;
      }>`explain (format json) ${query}`.execute(trx);
      return indexesOf(rows[0]!['QUERY PLAN']);
    });
  }

  const query = (types: ('completion' | 'created' | 'edited' | 'link')[], after?: boolean) =>
    activityFeedQuery({
      spaceIds: [spaceId],
      who: [userId],
      types,
      fromAt: null,
      toAt: null,
      after: after ? [new Date().toISOString(), 1, '100'] : undefined,
      limit: 100,
    });

  it('each branch reads its source through the feed index, also with a cursor', async () => {
    for (const after of [false, true]) {
      const used = await plan(query(['completion', 'created', 'edited', 'link'], after));
      expect(used).toContain('task_completions_feed_idx');
      expect(used).toContain('revisions_feed_idx');
      expect(used).toContain('link_log_feed_idx');
      // is a revision an undone completion: its undo revision by (entity_id, undid_version)
      expect(used).toContain('revisions_undid_idx');
    }
    // completions only: the revision branch reads done task revisions and undo revisions only
    // (then the revisions those undos name, by their key)
    const completions = await plan(query(['completion']));
    expect(completions).toContain('revisions_done_task_idx');
    expect(completions).toContain('revisions_undid_idx');
    expect(completions).not.toContain('revisions_feed_idx');
    const { rows } = await withUserTx(db, userId, (trx) =>
      query(['completion', 'created', 'link']).execute(trx),
    );
    expect(rows).toHaveLength(101);
    expect(new Set(rows.map((r) => r.rank))).toEqual(new Set([0, 1, 2]));
  });
});
