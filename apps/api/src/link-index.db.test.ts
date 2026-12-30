import { readFile } from 'node:fs/promises';
import { createDb, type DB } from '@organizer/db';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskLinksQuery } from './content/tasks-list.js';
import { withUserTx } from './db/with-user-tx.js';
import { inboxLinksQuery } from './routes/para.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('link-index.db.test.ts');
const DB_NAME = 'organizer_api_link_index_test';
const LOGIN = 'organizer_api_link_index_test_login';
const PASSWORD = 'organizer-api-link-index-test-login';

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

describe.skipIf(!adminUrl)('item link queries use item_links_item_idx (real database)', () => {
  let db: Kysely<DB>;
  let userId: string;
  let spaceId: string;
  let taskIds: string[];
  let docIds: string[];
  let eventIds: string[];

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
           values ('sub-idx', 'idx@example.com', 'Idx') returning id`,
        )
      ).rows[0]!.id;
      spaceId = (
        await c.query<{ id: string }>(
          'select id from spaces where is_personal and created_by = $1',
          [userId],
        )
      ).rows[0]!.id;
      await c.query(`select set_config('app.user_id', $1, false)`, [userId]);
      await c.query(
        `insert into projects (space_id, title) select $1, 'P' || g from generate_series(1, 20) g`,
        [spaceId],
      );
      await c.query(
        `with e as (
           insert into entities (space_id, kind, title)
           select $1, 'task', 'T' || g from generate_series(1, 400) g
           returning id
         )
         insert into tasks (id, space_id) select id, $1 from e`,
        [spaceId],
      );
      await c.query(
        `with e as (
           insert into entities (space_id, kind, title)
           select $1, 'document', 'D' || g from generate_series(1, 400) g
           returning id
         )
         insert into documents (id, space_id) select id, $1 from e`,
        [spaceId],
      );
      await c.query(
        `with e as (
           insert into entities (space_id, kind, title)
           select $1, 'event', 'E' || g from generate_series(1, 100) g
           returning id
         )
         insert into events (id, space_id, start_local, end_local, timezone, start_at, end_at, recurrence_end_at)
         select id, $1, '2026-01-01T10:00', '2026-01-01T11:00', 'UTC',
                '2026-01-01T10:00Z', '2026-01-01T11:00Z', '2026-01-01T11:00Z'
           from e`,
        [spaceId],
      );
      for (const table of ['tasks', 'documents', 'events']) {
        // 2 links per item
        await c.query(
          `insert into item_links (space_id, project_id, item_id)
           select $1, p.id, x.id from ${table} x
             join lateral (select id from projects order by random() limit 2) p on true`,
          [spaceId],
        );
      }
      await c.query('analyze');
      const ids = async (t: string) =>
        (await c.query<{ id: string }>(`select id from ${t} order by id limit 5`)).rows.map(
          (r) => r.id,
        );
      taskIds = await ids('tasks');
      docIds = await ids('documents');
      eventIds = await ids('events');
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

  it('the Tasks view links query uses item_links_item_idx', async () => {
    expect(await plan(taskLinksQuery(spaceId, taskIds))).toContain('item_links_item_idx');
    const { rows } = await withUserTx(db, userId, (trx) =>
      taskLinksQuery(spaceId, taskIds).execute(trx),
    );
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => r.item_id))).toEqual(new Set(taskIds));
  });

  it('the Inbox links query uses item_links_item_idx for every kind', async () => {
    const ids = [...docIds, ...taskIds, ...eventIds];
    const used = await plan(inboxLinksQuery(spaceId, ids));
    expect(used).toContain('item_links_item_idx');
    const { rows } = await withUserTx(db, userId, (trx) =>
      inboxLinksQuery(spaceId, ids).execute(trx),
    );
    expect(rows).toHaveLength(30);
    expect(new Set(rows.map((r) => r.item_id))).toEqual(new Set(ids));
  });
});
