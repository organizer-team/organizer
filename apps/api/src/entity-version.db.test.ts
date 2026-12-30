import { readFile } from 'node:fs/promises';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR-035 (migration 0006): entities.version is the one version counter of an id; bump_version locks
// and bumps the registry row and copies the number to the kind row. These checks need two sessions,
// which db/tests.sql cannot open. Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('entity-version.db.test.ts');
const DB_NAME = 'organizer_api_entity_version_test';
const LOGIN = 'organizer_api_entity_version_test_login';
const PASSWORD = 'organizer-api-entity-version-test-login';

function urlFor(url: string, name: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

describe.skipIf(!adminUrl)('entity versions across sessions (real database)', () => {
  let admin: pg.Client;
  let userId: string;
  let spaceId: string;
  const clients: pg.Client[] = [];

  /** A session as the API runs it: a transaction as organizer_app with app.user_id. */
  async function appTx(): Promise<pg.Client> {
    const c = await connect(urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD }));
    clients.push(c);
    await c.query('begin');
    await c.query('set local role organizer_app');
    await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
    return c;
  }

  async function newTask(): Promise<string> {
    const c = await appTx();
    const { rows } = await c.query<{ id: string }>(
      `with e as (
         insert into entities (space_id, kind, title) values ($1, 'task', 'T') returning id
       )
       insert into tasks (id, space_id) select id, $1 from e returning id`,
      [spaceId],
    );
    await c.query('commit');
    return rows[0]!.id;
  }

  async function versions(id: string): Promise<{ row: number; entity: number; revs: number[] }> {
    const { rows } = await admin.query<{ row: number; entity: number; revs: number[] }>(
      `select t.version as row, e.version as entity,
              (select array_agg(r.version order by r.version) from revisions r where r.entity_id = t.id) as revs
         from tasks t join entities e on e.id = t.id where t.id = $1`,
      [id],
    );
    return rows[0]!;
  }

  beforeAll(async () => {
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    const root = await connect(adminUrl!);
    try {
      await root.query(`drop database if exists ${DB_NAME}`);
      await root.query(`create database ${DB_NAME}`);
    } finally {
      await root.end();
    }
    admin = await connect(urlFor(adminUrl!, DB_NAME));
    await admin.query(schema);
    await admin.query(`do $$ begin
      if not exists (select from pg_roles where rolname = '${LOGIN}') then
        create role ${LOGIN} login password '${PASSWORD}';
      end if; end $$`);
    await admin.query(`grant organizer_app, organizer_auth to ${LOGIN} with inherit false`);
    userId = (
      await admin.query<{ id: string }>(
        `insert into users (keycloak_sub, email, idp_name)
         values ('sub-ver', 'ver@example.com', 'Ver') returning id`,
      )
    ).rows[0]!.id;
    spaceId = (
      await admin.query<{ id: string }>(
        'select id from spaces where is_personal and created_by = $1',
        [userId],
      )
    ).rows[0]!.id;
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.end().catch(() => undefined)));
    await admin?.end();
    const root = await connect(adminUrl!);
    try {
      await root.query(`drop database if exists ${DB_NAME}`);
      await root.query(`drop role if exists ${LOGIN}`);
    } finally {
      await root.end();
    }
  });

  it('a write holds the registry row lock until it commits', async () => {
    const id = await newTask();
    const a = await appTx();
    await a.query(`update tasks set priority = 1 where id = $1`, [id]);
    const b = await connect(urlFor(adminUrl!, DB_NAME));
    clients.push(b);
    await b.query('begin');
    await expect(
      b.query('select 1 from entities where id = $1 for update nowait', [id]),
    ).rejects.toMatchObject({ code: '55P03' });
    await b.query('rollback');
    await a.query('commit');
    expect(await versions(id)).toEqual({ row: 2, entity: 2, revs: [1, 2] });
  });

  it('two concurrent writes of one id get consecutive versions, the row a copy of the registry', async () => {
    const id = await newTask();
    const a = await appTx();
    const b = await appTx();
    await a.query(`update tasks set priority = 1 where id = $1`, [id]);
    // b waits for a's row lock, then bumps the version a produced
    const bPid = (await b.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    const pending = b.query(`update tasks set status = 'in_progress' where id = $1`, [id]);
    // b must be blocked on a's lock before a commits (polled, not a fixed wait)
    let blocked = false;
    for (let i = 0; i < 100 && !blocked; i++) {
      const { rows } = await admin.query<{ w: string | null }>(
        'select wait_event_type as w from pg_stat_activity where pid = $1',
        [bPid],
      );
      blocked = rows[0]?.w === 'Lock';
      if (!blocked) await new Promise((r) => setTimeout(r, 20));
    }
    expect(blocked).toBe(true);
    await a.query('commit');
    await pending;
    await b.query('commit');
    expect(await versions(id)).toEqual({ row: 3, entity: 3, revs: [1, 2, 3] });
  });
});
