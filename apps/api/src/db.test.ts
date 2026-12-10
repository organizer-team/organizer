import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createDb, type DB } from '@organizer/db';
import { sql, type Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';

// Superuser admin connection, the same variable as db/run.sh. Without it the
// suite is skipped so `pnpm test` runs without a database.
const adminUrl = process.env.DB_TEST_ADMIN_URL;
const DB_NAME = 'organizer_api_test';

if (!adminUrl) {
  console.log('db.test.ts skipped: DB_TEST_ADMIN_URL is not set (see db/README.md).');
}

/** The admin URL with its database replaced by `name`. */
function urlFor(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function admin(url: string, run: (client: pg.Client) => Promise<unknown>): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await run(client);
  } finally {
    await client.end();
  }
}

// Typechecked but never called: the generated types reject a misspelled column.
export function misspelledColumn(db: Kysely<DB>) {
  // @ts-expect-error misspelled column
  return db.selectFrom('areas').select('titel');
}

describe.skipIf(!adminUrl)('generated types against the schema (RLS as organizer_app)', () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    const url = adminUrl!;
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    await admin(url, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`create database ${DB_NAME}`);
    });
    // The superuser loads the schema (simple query protocol, many statements).
    await admin(urlFor(url, DB_NAME), (c) => c.query(schema));
    // The app part connects as the superuser too, but every transaction below
    // switches with `set local role`, so the policies apply as in production.
    db = createDb(urlFor(url, DB_NAME));
  });

  afterAll(async () => {
    await db?.destroy();
    await admin(adminUrl!, (c) => c.query(`drop database if exists ${DB_NAME}`));
  });

  it('creates a user as organizer_auth and a space as organizer_app', async () => {
    // First sign-in (ADR-009): the user insert runs as organizer_auth.
    const user = await db.transaction().execute(async (trx) => {
      await sql`set local role organizer_auth`.execute(trx);
      return trx
        .insertInto('users')
        .values({ keycloak_sub: 'sub-1', email: 'Ann@Example.com', display_name: 'Ann' })
        .returning(['id', 'email', 'settings', 'created_at'])
        .executeTakeFirstOrThrow();
    });
    expect(user.email).toBe('Ann@Example.com');
    expect(user.settings).toEqual({});
    expect(user.created_at).toBeInstanceOf(Date);

    const spaceId = randomUUID();
    const result = await db.transaction().execute(async (trx) => {
      await sql`set local role organizer_app`.execute(trx);
      await sql`select set_config('app.user_id', ${user.id}, true)`.execute(trx);
      await trx
        .insertInto('areas')
        .values({
          id: spaceId,
          space_id: spaceId,
          parent_id: null,
          title: 'Team',
          created_by: user.id,
        })
        .execute();
      const space = await trx
        .selectFrom('areas')
        .select([
          'id',
          'space_id',
          'parent_id',
          'title',
          'labels',
          'links',
          'version',
          'created_at',
        ])
        .where('id', '=', spaceId)
        .executeTakeFirstOrThrow();
      const members = await trx
        .selectFrom('space_members')
        .select(['user_id', 'role'])
        .where('space_id', '=', spaceId)
        .execute();
      const spaces = await trx
        .selectFrom('areas')
        .select(['title', 'is_personal'])
        .where('parent_id', 'is', null)
        .orderBy('title')
        .execute();
      const revision = await trx
        .selectFrom('revisions')
        .select(['id', 'op', 'version', 'entity_type'])
        .where('entity_id', '=', spaceId)
        .executeTakeFirstOrThrow();
      return { space, members, spaces, revision };
    });

    const { space, members, spaces, revision } = result;
    expectTypeOf(space.title).toEqualTypeOf<string>();
    expectTypeOf(space.labels).toEqualTypeOf<string[]>();
    expectTypeOf(space.version).toEqualTypeOf<number>();
    expectTypeOf(space.created_at).toEqualTypeOf<Date>();
    expectTypeOf(revision.id).toEqualTypeOf<string>();
    expect(space).toMatchObject({
      id: spaceId,
      space_id: spaceId,
      parent_id: null,
      title: 'Team',
      labels: [],
      links: [],
      version: 1,
    });
    expect(space.created_at).toBeInstanceOf(Date);
    expect(typeof revision.id).toBe('string');
    expect(revision).toMatchObject({ op: 'create', version: 1, entity_type: 'area' });
    expect(members).toEqual([{ user_id: user.id, role: 'owner' }]);
    expect(spaces).toEqual([
      { title: 'Personal', is_personal: true },
      { title: 'Team', is_personal: false },
    ]);
  });
});
