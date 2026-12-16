import { readFile } from 'node:fs/promises';
import { createDb, type DB } from '@organizer/db';
import type { FastifyInstance } from 'fastify';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
  type JWTPayload,
} from 'jose';
import { sql, type Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { withUserTx } from './db/with-user-tx.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = process.env.DB_TEST_ADMIN_URL;
const DB_NAME = 'organizer_api_users_test';
// A LOGIN role like production: member of both app roles, no privileges of its own.
const LOGIN = 'organizer_api_test_login';
const PASSWORD = 'organizer-api-test-login';
const ISS = 'https://auth.example.test/realms/test';

if (!adminUrl) {
  console.log('users.db.test.ts skipped: DB_TEST_ADMIN_URL is not set (see db/README.md).');
}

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

describe.skipIf(!adminUrl)('users, first sign-in and RLS transactions (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: 'https://web.example.test',
  });
  let privateKey: CryptoKey;
  let jwk: JWK;
  let app: FastifyInstance;
  let appUrl: string;
  const extraDbs: Kysely<DB>[] = [];

  const q = <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) =>
    admin(urlFor(adminUrl!, DB_NAME), (c) => c.query<T>(text, params));

  async function counts(sub: string) {
    const { rows } = await q<{ users: number; spaces: number; members: number }>(
      `select
         (select count(*)::int from users where keycloak_sub = $1) as users,
         (select count(*)::int from spaces a join users u on a.created_by = u.id
           where u.keycloak_sub = $1 and a.is_personal) as spaces,
         (select count(*)::int from space_members m join users u on m.user_id = u.id
           where u.keycloak_sub = $1) as members`,
      [sub],
    );
    return rows[0]!;
  }

  async function mint(overrides: JWTPayload = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: ISS,
      aud: ['organizer', 'account'],
      azp: 'organizer',
      typ: 'Bearer',
      sub: 'sub-a',
      email: 'ann@example.com',
      name: 'Ann Smith',
      preferred_username: 'ann',
      iat: now,
      exp: now + 300,
      ...overrides,
    };
    for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
  }

  async function get(a: FastifyInstance, url: string, token?: string) {
    return a.inject({
      method: 'GET',
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  function newApp(db: Kysely<DB>) {
    return buildApp({ config, keySet: createLocalJWKSet({ keys: [jwk] }), db });
  }

  beforeAll(async () => {
    const keys = await generateKeyPair('RS256', { extractable: true });
    privateKey = keys.privateKey;
    jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`create database ${DB_NAME}`);
    });
    await admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query(schema); // creates organizer_app and organizer_auth if missing
      await c.query(`do $$ begin
        if not exists (select from pg_roles where rolname = '${LOGIN}') then
          create role ${LOGIN} login password '${PASSWORD}';
        end if; end $$`);
      await c.query(`grant organizer_app, organizer_auth to ${LOGIN} with inherit false`);
    });
    appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
    app = await newApp(createDb(appUrl));
  });

  afterAll(async () => {
    await app?.close(); // destroys its db
    for (const db of extraDbs) await db.destroy();
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      // The role owns nothing (all objects were in the dropped database).
      await c.query(`drop role if exists ${LOGIN}`);
    });
  });

  it('connects as the login role, which has no table privileges of its own', async () => {
    const { rows } = await q<{ has: boolean }>(
      `select has_table_privilege('${LOGIN}', 'users', 'select') as has`,
    );
    expect(rows[0]!.has).toBe(false);
  });

  it('a. first request creates user, personal space and owner membership; the second nothing', async () => {
    const token = await mint({ sub: 'sub-first' });
    expect((await get(app, '/api/me', token)).statusCode).toBe(200);
    expect(await counts('sub-first')).toEqual({ users: 1, spaces: 1, members: 1 });
    expect((await get(app, '/api/spaces', token)).statusCode).toBe(200);
    expect(await counts('sub-first')).toEqual({ users: 1, spaces: 1, members: 1 });
    const { rows } = await q<{ role: string }>(
      `select m.role from space_members m join users u on u.id = m.user_id where u.keycloak_sub = $1`,
      ['sub-first'],
    );
    expect(rows).toEqual([{ role: 'owner' }]);
  });

  it('refreshes email and name from the claims', async () => {
    const sub = 'sub-refresh';
    await get(app, '/api/me', await mint({ sub, email: 'old@example.com', name: 'Old' }));
    const res = await get(
      app,
      '/api/me',
      await mint({ sub, email: 'new@example.com', name: 'New' }),
    );
    expect(res.json()).toMatchObject({ email: 'new@example.com', name: 'New' });
    expect(await counts(sub)).toEqual({ users: 1, spaces: 1, members: 1 });
  });

  it('b. five concurrent first requests create one user and one personal space', async () => {
    const token = await mint({ sub: 'sub-concurrent' });
    const results = await Promise.all(Array.from({ length: 5 }, () => get(app, '/api/me', token)));
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => (r.json() as { id: string }).id)).size).toBe(1);
    expect(await counts('sub-concurrent')).toEqual({ users: 1, spaces: 1, members: 1 });
  });

  it("c. a user's spaces exclude another user's personal space", async () => {
    const a = await mint({ sub: 'sub-a', email: 'a@example.com', name: 'A' });
    const b = await mint({ sub: 'sub-b', email: 'b@example.com', name: 'B' });
    const meA = (await get(app, '/api/me', a)).json() as { personalSpaceId: string };
    const meB = (await get(app, '/api/me', b)).json() as { personalSpaceId: string };
    const res = await get(app, '/api/spaces', a);
    expect(res.statusCode).toBe(200);
    const { spaces } = res.json() as { spaces: { id: string }[] };
    expect(spaces).toEqual([
      { id: meA.personalSpaceId, name: 'Personal', role: 'owner', isPersonal: true },
    ]);
    expect(spaces.map((s) => s.id)).not.toContain(meB.personalSpaceId);
  });

  it("adding a member to someone else's personal space fails (42501: no INSERT, members only through invites); /api/me and /api/spaces unchanged", async () => {
    const a = await mint({ sub: 'sub-share-a', email: 'sa@example.com', name: 'Zed' });
    const b = await mint({ sub: 'sub-share-b', email: 'sb@example.com', name: 'Bea' });
    const meA = (await get(app, '/api/me', a)).json() as { id: string; personalSpaceId: string };
    const meB = (await get(app, '/api/me', b)).json() as { id: string; personalSpaceId: string };
    const db = createDb(appUrl);
    extraDbs.push(db);
    const err = await withUserTx(db, meA.id, (trx) =>
      trx
        .insertInto('space_members')
        .values({
          space_id: meA.personalSpaceId,
          user_id: meB.id,
          role: 'owner',
          invited_by: meA.id,
        })
        .execute(),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: '42501' });
    for (const [token, me] of [
      [a, meA],
      [b, meB],
    ] as const) {
      expect(
        ((await get(app, '/api/me', token)).json() as { personalSpaceId: string }).personalSpaceId,
      ).toBe(me.personalSpaceId);
      expect((await get(app, '/api/spaces', token)).json()).toEqual({
        spaces: [{ id: me.personalSpaceId, name: 'Personal', role: 'owner', isPersonal: true }],
      });
    }
  });

  it('stores email_verified from the token on every sign-in (missing = false)', async () => {
    const verified = async (sub: string) =>
      (
        await q<{ v: boolean }>('select email_verified as v from users where keycloak_sub = $1', [
          sub,
        ])
      ).rows[0]!.v;
    await get(
      app,
      '/api/me',
      await mint({ sub: 'sub-first-verified', email: 'f@example.com', email_verified: true }),
    );
    expect(await verified('sub-first-verified')).toBe(true);
    const sub = 'sub-verified';
    const base = { sub, email: 'v@example.com', name: 'V' };
    let res = await get(app, '/api/me', await mint({ ...base, email_verified: false }));
    expect(res.json()).toMatchObject({ emailVerified: false });
    expect(await verified(sub)).toBe(false);
    res = await get(app, '/api/me', await mint({ ...base, email_verified: true }));
    expect(res.json()).toMatchObject({ emailVerified: true });
    expect(await verified(sub)).toBe(true);
    res = await get(app, '/api/me', await mint(base));
    expect(res.json()).toMatchObject({ emailVerified: false });
    expect(await verified(sub)).toBe(false);
    await get(app, '/api/me', await mint({ sub: 'sub-no-claim', email: 'n@example.com' }));
    expect(await verified('sub-no-claim')).toBe(false);
  });

  it('identical requests do not write the user row (xmin unchanged); a case-only email change is stored', async () => {
    const sub = 'sub-xmin';
    const xmin = async () =>
      (
        await q<{ xmin: string; email: string }>(
          'select xmin::text as xmin, email::text as email from users where keycloak_sub = $1',
          [sub],
        )
      ).rows[0]!;
    const token = await mint({ sub, email: 'x@example.com', name: 'X' });
    await get(app, '/api/me', token);
    const first = await xmin();
    await get(app, '/api/me', token);
    await get(app, '/api/spaces', token);
    expect(await xmin()).toEqual(first);
    await get(app, '/api/me', await mint({ sub, email: 'X@Example.com', name: 'X' }));
    const after = await xmin();
    expect(after.email).toBe('X@Example.com');
    expect(after.xmin).not.toBe(first.xmin);
  });

  it('d. the pooled connection is back to the login role with no app.user_id', async () => {
    const db = createDb(appUrl, { max: 1 });
    const one = await newApp(db);
    try {
      expect((await get(one, '/api/spaces', await mint({ sub: 'sub-pool' }))).statusCode).toBe(200);
      const { rows } = await sql<{ user: string; uid: string | null }>`
        select current_user as user, current_setting('app.user_id', true) as uid`.execute(db);
      expect(rows[0]!.user).toBe(LOGIN);
      expect(rows[0]!.uid ?? '').toBe('');
    } finally {
      await one.close();
    }
  });

  it('e. statement_timeout: a slow statement fails with 57014; the default is 10s', async () => {
    const slow = createDb(appUrl, { statementTimeoutMillis: 300 });
    extraDbs.push(slow);
    const me = (
      await get(app, '/api/me', await mint({ sub: 'sub-a', email: 'a@example.com', name: 'A' }))
    ).json() as { id: string };
    const err = await withUserTx(slow, me.id, (trx) => sql`select pg_sleep(2)`.execute(trx)).catch(
      (e: unknown) => e,
    );
    expect((err as { code?: string }).code).toBe('57014');
    const def = createDb(appUrl);
    extraDbs.push(def);
    const { rows } = await sql<{ statement_timeout: string }>`show statement_timeout`.execute(def);
    expect(rows[0]!.statement_timeout).toBe('10s');
  });

  it('f. no token or a wrong audience -> 401 and no user row', async () => {
    expect((await get(app, '/api/me')).statusCode).toBe(401);
    const res = await get(app, '/api/me', await mint({ sub: 'sub-wrong-aud', aud: ['account'] }));
    expect(res.statusCode).toBe(401);
    expect(await counts('sub-wrong-aud')).toEqual({ users: 0, spaces: 0, members: 0 });
  });

  it('g. /api/me returns the user, email, name and personal space id', async () => {
    const sub = 'sub-me';
    const res = await get(
      app,
      '/api/me',
      await mint({ sub, email: 'me@example.com', name: 'Me Too' }),
    );
    expect(res.statusCode).toBe(200);
    const { rows } = await q<{ id: string; space: string }>(
      `select u.id, a.id as space from users u join spaces a on a.created_by = u.id and a.is_personal
        where u.keycloak_sub = $1`,
      [sub],
    );
    expect(res.json()).toEqual({
      id: rows[0]!.id,
      name: 'Me Too',
      email: 'me@example.com',
      emailVerified: false,
      personalSpaceId: rows[0]!.space,
    });
  });
});
