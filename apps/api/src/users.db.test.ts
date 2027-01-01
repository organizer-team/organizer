import { createHash } from 'node:crypto';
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
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('users.db.test.ts');
const DB_NAME = 'organizer_api_users_test';
// A LOGIN role like production: member of both app roles, no privileges of its own.
const LOGIN = 'organizer_api_test_login';
const PASSWORD = 'organizer-api-test-login';
const ISS = 'https://auth.example.test/realms/test';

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
      resource_access: { organizer: { roles: ['user'] } },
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
      {
        id: meA.personalSpaceId,
        name: 'Personal',
        role: 'owner',
        isPersonal: true,
        version: expect.any(Number),
        memberCount: 1,
      },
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
        spaces: [
          {
            id: me.personalSpaceId,
            name: 'Personal',
            role: 'owner',
            isPersonal: true,
            memberCount: 1,
            version: expect.any(Number),
          },
        ],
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
      displayName: 'Me Too',
      customName: null,
      email: 'me@example.com',
      emailVerified: false,
      avatarUrl: null,
      preferences: {
        theme: 'system',
        weekStart: 'monday',
        style: 'calm',
        dateFormat: 'dmy',
        timeFormat: '24h',
      },
      personalSpaceId: rows[0]!.space,
    });
  });

  async function send(
    a: FastifyInstance,
    method: 'PATCH' | 'DELETE' | 'POST',
    url: string,
    token: string,
    payload?: unknown,
  ) {
    return a.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }

  it('PATCH /api/me sets and clears the display name and merges preferences; sign-in keeps it', async () => {
    const sub = 'sub-patch';
    const token = await mint({ sub, email: 'p@example.com', name: 'Pat Provider' });
    let res = await send(app, 'PATCH', '/api/me', token, { displayName: '  Pat  ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Pat', displayName: 'Pat', customName: 'Pat' });
    // a new sign-in with another provider name refreshes idp_name only
    res = await get(app, '/api/me', await mint({ sub, email: 'p@example.com', name: 'Pat New' }));
    expect(res.json()).toMatchObject({ displayName: 'Pat', customName: 'Pat' });
    res = await send(app, 'PATCH', '/api/me', token, { preferences: { theme: 'dark' } });
    expect(res.json()).toMatchObject({ preferences: { theme: 'dark', weekStart: 'monday' } });
    res = await send(app, 'PATCH', '/api/me', token, { preferences: { weekStart: 'sunday' } });
    expect(res.json()).toMatchObject({ preferences: { theme: 'dark', weekStart: 'sunday' } });
    expect(res.json().preferences.style).toBe('calm');
    res = await send(app, 'PATCH', '/api/me', token, { preferences: { style: 'vivid' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().preferences).toEqual({
      theme: 'dark',
      weekStart: 'sunday',
      style: 'vivid',
      dateFormat: 'dmy',
      timeFormat: '24h',
    });
    res = await get(app, '/api/me', token);
    expect(res.json().preferences.style).toBe('vivid');
    res = await send(app, 'PATCH', '/api/me', token, { preferences: { style: 'calm' } });
    expect(res.json().preferences.style).toBe('calm');
    res = await send(app, 'PATCH', '/api/me', token, { preferences: { style: 'loud' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    res = await send(app, 'PATCH', '/api/me', token, { displayName: null });
    // the token used here carries 'Pat Provider', refreshed on this request
    expect(res.json()).toMatchObject({ displayName: 'Pat Provider', customName: null });
    for (const bad of [
      { displayName: '' },
      { displayName: 'x'.repeat(101) },
      { preferences: { theme: 'blue' } },
      { email: 'x@example.com' },
    ]) {
      res = await send(app, 'PATCH', '/api/me', token, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const { rows } = await q<{ settings: unknown }>(
      'select settings from users where keycloak_sub = $1',
      [sub],
    );
    expect(rows[0]!.settings).toEqual({ theme: 'dark', weekStart: 'sunday', style: 'calm' });
  });

  it('a token without email gets 403 missing_email and creates nothing', async () => {
    const res = await get(app, '/api/me', await mint({ sub: 'sub-no-email', email: undefined }));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'missing_email' });
    expect(await counts('sub-no-email')).toEqual({ users: 0, spaces: 0, members: 0 });
  });

  /** A signed-in user with a verified email: token, id, personal space. */
  async function signIn(name: string) {
    const token = await mint({
      sub: `sub-${name}`,
      email: `${name}@example.com`,
      name,
      email_verified: true,
    });
    const me = (await get(app, '/api/me', token)).json() as { id: string; personalSpaceId: string };
    return { token, id: me.id, personalSpaceId: me.personalSpaceId, sub: `sub-${name}` };
  }

  async function newSpace(token: string, name: string): Promise<string> {
    const res = await send(app, 'POST', '/api/spaces', token, { name });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  }

  async function invite(token: string, space: string, email: string, role = 'editor') {
    const res = await send(app, 'POST', `/api/spaces/${space}/invites`, token, { email, role });
    expect(res.statusCode).toBe(201);
    return (res.json() as { url: string }).url.split('/invite/')[1]!;
  }

  async function join(
    owner: { token: string },
    member: { token: string },
    space: string,
    email: string,
    role = 'editor',
  ) {
    const t = await invite(owner.token, space, email, role);
    expect(
      (await send(app, 'POST', '/api/invites/accept', member.token, { token: t })).statusCode,
    ).toBe(200);
  }

  it('account deletion: deletion-check, 400 on another email, 409 sole_owner, 204, then 403 account_deleted', async () => {
    const ann = await signIn('del-ann');
    const bob = await signIn('del-bob');
    const shared = await newSpace(ann.token, 'Del shared');
    await join(ann, bob, shared, 'del-bob@example.com');
    const bobs = await newSpace(bob.token, 'Del bobs');
    await join(bob, ann, bobs, 'DEL-ANN@example.com');
    const trashed = await newSpace(ann.token, 'Del trashed');
    expect((await send(app, 'DELETE', `/api/spaces/${trashed}`, ann.token)).statusCode).toBe(204);

    let res = await get(app, '/api/me/deletion-check', ann.token);
    expect(res.json()).toEqual({ blockedBy: [{ id: shared, name: 'Del shared' }] });
    res = await send(app, 'DELETE', '/api/me', ann.token, { confirmEmail: 'other@example.com' });
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'email_mismatch' }]);
    // not trimmed
    res = await send(app, 'DELETE', '/api/me', ann.token, { confirmEmail: ' del-ann@example.com' });
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'email_mismatch' }]);
    res = await send(app, 'DELETE', '/api/me', ann.token, {});
    expect(res.statusCode).toBe(400);
    res = await send(app, 'DELETE', '/api/me', ann.token, { confirmEmail: 'DEL-ann@example.com' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: 'sole_owner',
      spaces: [{ id: shared, name: 'Del shared' }],
    });

    // Bob becomes a co-owner: no longer blocked
    res = await send(app, 'PATCH', `/api/spaces/${shared}/members/${bob.id}`, ann.token, {
      role: 'owner',
    });
    expect(res.statusCode).toBe(200);
    expect((await get(app, '/api/me/deletion-check', ann.token)).json()).toEqual({ blockedBy: [] });
    // case-insensitive, like the stored citext email
    res = await send(app, 'DELETE', '/api/me', ann.token, { confirmEmail: 'DEL-ann@example.com' });
    expect(res.statusCode).toBe(204);

    // the same token, and any later sign-in with that sub: 403 account_deleted, nothing created
    res = await get(app, '/api/me', ann.token);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'account_deleted' });
    expect(await counts(ann.sub)).toEqual({ users: 0, spaces: 0, members: 0 });

    const { rows } = await q<Record<string, unknown>>(
      `select keycloak_sub, email, idp_name, display_name, avatar_url, settings, shown_name,
              deleted_at is not null as deleted
         from users where id = $1`,
      [ann.id],
    );
    expect(rows[0]).toEqual({
      keycloak_sub: null,
      email: null,
      idp_name: null,
      display_name: null,
      avatar_url: null,
      settings: {},
      shown_name: 'Deleted user',
      deleted: true,
    });
    const state = await q<{ personal: boolean; trashed: number; subs: number }>(
      `select (select deleted_at is not null from spaces where id = $1) as personal,
              (select count(*)::int from spaces where id = $2) as trashed,
              (select count(*)::int from deleted_accounts where keycloak_sub = $3) as subs`,
      [ann.personalSpaceId, trashed, ann.sub],
    );
    expect(state.rows[0]).toEqual({ personal: true, trashed: 0, subs: 1 });

    // Bob still sees both shared spaces; Ann is a former member shown as Deleted user, no email
    const spaces = (await get(app, '/api/spaces', bob.token)).json() as {
      spaces: { id: string }[];
    };
    expect(spaces.spaces.map((x) => x.id)).toEqual(expect.arrayContaining([shared, bobs]));
    res = await get(app, `/api/spaces/${bobs}/members?former=true`, bob.token);
    expect(res.json()).toMatchObject({
      members: [{ userId: ann.id, name: 'Deleted user', email: null, avatarUrl: null }],
    });
    // the invite Ann accepted stays as history (used), without her email
    res = await get(app, `/api/spaces/${bobs}/invites`, bob.token);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: unknown[] }).items).toEqual([
      expect.objectContaining({ email: null, status: 'used', acceptedBy: ann.id }),
    ]);
  });

  /** A pg client on the app login, in a transaction as organizer_app with app.user_id. */
  async function txAs(userId: string | null, role = 'organizer_app') {
    const c = new pg.Client({ connectionString: appUrl });
    await c.connect();
    await c.query('begin');
    await c.query(`set local role ${role}`);
    if (userId) await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
    return c;
  }

  const hash = (token: string) => createHash('sha256').update(token, 'utf8').digest();

  it('the users trigger refuses a sign-in that raced the deletion (two connections)', async () => {
    const eve = await signIn('race-eve');
    const del = await txAs(eve.id);
    await del.query('select delete_account()');
    // a sign-in that passed the account_deleted() check before the commit: its insert waits on
    // the unique index (the old row still holds the sub), then the trigger sees the tombstone
    const ins = await txAs(null, 'organizer_auth');
    const pid = (await ins.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    const pending = ins
      .query(
        `insert into users (keycloak_sub, email, idp_name) values ($1, 'x@example.com', 'X') returning id`,
        [eve.sub],
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    await waitLocked(pid);
    await del.query('commit');
    const err = await pending;
    await ins.query('rollback').catch(() => undefined);
    await del.end();
    await ins.end();
    expect(err).toMatchObject({ code: '42501', constraint: 'account_deleted' });
    expect(await counts(eve.sub)).toEqual({ users: 0, spaces: 0, members: 0 });
  });

  /** An admin (superuser) client in a transaction with app.user_id set: may lock any row. */
  async function adminTx(userId: string) {
    const c = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await c.connect();
    await c.query('begin');
    await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
    return c;
  }

  /** Waits until the backend `pid` waits on a lock (fails after 5 s). */
  async function waitLocked(pid: number) {
    for (let i = 0; i < 100; i++) {
      const { rows } = await q<{ w: boolean }>(
        `select coalesce(wait_event_type = 'Lock', false) as w from pg_stat_activity where pid = $1`,
        [pid],
      );
      if (rows[0]?.w) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }

  async function inviteWithId(token: string, space: string, email: string) {
    const res = await send(app, 'POST', `/api/spaces/${space}/invites`, token, {
      email,
      role: 'editor',
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: string; url: string };
    return { id: body.id, token: body.url.split('/invite/')[1]! };
  }

  it('lock order: accept waits on the space before the invite (delete space forever: no deadlock)', async () => {
    const own = await signIn('lock-own');
    const joiner = await signIn('lock-joiner');
    const s1 = await newSpace(own.token, 'Lock one');
    const inv = await inviteWithId(own.token, s1, 'lock-joiner@example.com');
    expect((await send(app, 'DELETE', `/api/spaces/${s1}`, own.token)).statusCode).toBe(204);
    // T1 holds the space, as delete_space_forever does first
    const t1 = await adminTx(own.id);
    await t1.query('select 1 from spaces where id = $1 for update', [s1]);
    // T2 accepts: it must wait on the space without holding the invite
    const t2 = await txAs(joiner.id);
    const pid = (await t2.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    const accepting = t2.query('select accept_invite($1)', [hash(inv.token)]).then(
      () => null,
      (e: unknown) => e,
    );
    await waitLocked(pid);
    // the old order (invite, then space) would deadlock here (40P01)
    await t1.query('select 1 from space_invites where id = $1 for update', [inv.id]);
    await t1.query('select delete_space_forever($1, $2)', [s1, 'Lock one']);
    await t1.query('commit');
    expect(await accepting).toMatchObject({ code: 'P0002', constraint: 'invite_not_found' });
    await t2.query('rollback');
    await t1.end();
    await t2.end();
  });

  it('lock order: accept waits on the space before the invite (account deletion: no deadlock)', async () => {
    const own = await signIn('lock2-own');
    const co = await signIn('lock2-co');
    const joiner = await signIn('lock2-joiner');
    const s3 = await newSpace(own.token, 'Lock three');
    await join(own, co, s3, 'lock2-co@example.com');
    expect(
      (await send(app, 'PATCH', `/api/spaces/${s3}/members/${co.id}`, own.token, { role: 'owner' }))
        .statusCode,
    ).toBe(200);
    const inv = await inviteWithId(co.token, s3, 'lock2-joiner@example.com');
    // T1 holds the space as delete_account does (for no key update on a space it leaves)
    const t1 = await adminTx(own.id);
    await t1.query('select 1 from spaces where id = $1 for no key update', [s3]);
    const t2 = await txAs(joiner.id);
    const pid = (await t2.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    const accepting = t2.query('select accept_invite($1)', [hash(inv.token)]).then(
      () => null,
      (e: unknown) => e,
    );
    await waitLocked(pid);
    await t1.query('select 1 from space_invites where id = $1 for update', [inv.id]);
    await t1.query('select delete_account()');
    await t1.query('commit');
    expect(await accepting).toBeNull();
    await t2.query('commit');
    await t1.end();
    await t2.end();
    const members = await q<{ n: number }>(
      `select count(*)::int as n from space_members where space_id = $1 and user_id = $2`,
      [s3, joiner.id],
    );
    expect(members.rows[0]!.n).toBe(1);
    expect((await get(app, '/api/me', own.token)).json()).toEqual({ error: 'account_deleted' });
  });

  it('a request that raced its own account deletion gets 403 account_deleted from GET and PATCH /api/me', async () => {
    const gone = await signIn('race-me');
    // the deletion commits between user resolution and the handler: simulated with a resolver
    // that returns the (now deleted) user without checking
    const one = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl),
      resolveUser: async () => ({ id: gone.id, sub: gone.sub }),
    });
    try {
      expect(
        (await send(app, 'DELETE', '/api/me', gone.token, { confirmEmail: 'race-me@example.com' }))
          .statusCode,
      ).toBe(204);
      let res = await get(one, '/api/me', gone.token);
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'account_deleted' }]);
      res = await one.inject({
        method: 'PATCH',
        url: '/api/me',
        headers: { authorization: `Bearer ${gone.token}` },
        payload: { displayName: 'Back' },
      });
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'account_deleted' }]);
      res = await one.inject({
        method: 'DELETE',
        url: '/api/me',
        headers: { authorization: `Bearer ${gone.token}` },
        payload: { confirmEmail: 'race-me@example.com' },
      });
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'account_deleted' }]);
      res = await one.inject({
        method: 'POST',
        url: '/api/spaces',
        headers: { authorization: `Bearer ${gone.token}` },
        payload: { name: 'Ghost' },
      });
      expect(res.statusCode).toBe(403);
      const { rows } = await q<{ display_name: string | null }>(
        'select display_name from users where id = $1',
        [gone.id],
      );
      expect(rows[0]!.display_name).toBeNull();
    } finally {
      await one.close();
    }
  });

  it('the avatar comes from the picture claim: valid, missing, invalid', async () => {
    const sub = 'sub-avatar';
    const base = { sub, email: 'avatar@example.com', name: 'Ava', email_verified: true };
    const pic = 'https://img.example/ava.png';
    let res = await get(app, '/api/me', await mint({ ...base, picture: pic }));
    expect(res.json()).toMatchObject({ avatarUrl: pic });
    const me = res.json() as { id: string; personalSpaceId: string };
    // shown wherever a member is listed
    const token = await mint({ ...base, picture: pic });
    const space = await newSpace(token, 'Avatar space');
    res = await get(app, `/api/spaces/${space}/members`, token);
    expect(res.json()).toEqual({
      members: [
        { userId: me.id, name: 'Ava', email: 'avatar@example.com', avatarUrl: pic, role: 'owner' },
      ],
    });
    // the invite screen shows the inviter's avatar
    const guest = await signIn('avatar-guest');
    const tok = await invite(token, space, 'avatar-guest@example.com');
    res = await get(app, `/api/invites/${tok}`, guest.token);
    expect(res.json()).toMatchObject({ inviterName: 'Ava', inviterAvatarUrl: pic });
    // a missing claim clears it (like idp_name, the token is the source)
    res = await get(app, '/api/me', await mint(base));
    expect(res.json()).toMatchObject({ avatarUrl: null });
    await get(app, '/api/me', await mint({ ...base, picture: pic }));
    // an invalid claim is ignored: stored as null, the sign-in succeeds
    res = await get(app, '/api/me', await mint({ ...base, picture: 'http://img.example/ava.png' }));
    expect([res.statusCode, (res.json() as { avatarUrl: unknown }).avatarUrl]).toEqual([200, null]);
    res = await get(
      app,
      '/api/me',
      await mint({ ...base, picture: `https://x.io/${'a'.repeat(2040)}` }),
    );
    expect([res.statusCode, (res.json() as { avatarUrl: unknown }).avatarUrl]).toEqual([200, null]);
  });

  /** Waits until a backend other than `exclude` runs a statement matching `like` and waits on a lock. */
  async function waitQueryLocked(like: string, exclude: number) {
    for (let i = 0; i < 100; i++) {
      const { rows } = await q<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
          where pid <> $1 and wait_event_type = 'Lock' and query ilike $2`,
        [exclude, like],
      );
      if (rows[0]!.n > 0) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no backend waited on a lock running ${like}`);
  }

  it('a space created while its creator is being deleted: the insert waits, then t8_owner refuses (42501 account_deleted)', async () => {
    const amy = await signIn('race-space-amy');
    const del = await txAs(amy.id);
    await del.query('select delete_account()');
    const ins = await txAs(amy.id);
    const pid = (await ins.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    const pending = ins
      .query(`insert into spaces (title, created_by) values ('Racing', $1)`, [amy.id])
      .then(
        () => null,
        (e: unknown) => e,
      );
    await waitLocked(pid);
    await del.query('commit');
    const err = await pending;
    await ins.query('rollback').catch(() => undefined);
    await del.end();
    await ins.end();
    expect(err).toMatchObject({ code: '42501', constraint: 'account_deleted' });
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from spaces where title = 'Racing'`,
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('POST /api/spaces racing its own account deletion: 403 account_deleted', async () => {
    const ray = await signIn('race-space-ray');
    const del = await txAs(ray.id);
    const delPid = (await del.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!
      .pid;
    await del.query('select delete_account()');
    const pending = send(app, 'POST', '/api/spaces', ray.token, { name: 'Racing API' });
    await waitQueryLocked('%insert into "spaces"%', delPid);
    await del.query('commit');
    await del.end();
    const res = await pending;
    expect([res.statusCode, res.json()]).toEqual([403, { error: 'account_deleted' }]);
  });

  it('two concurrent DELETE /api/me: the second answers 403 account_deleted', async () => {
    const dee = await signIn('race-del-dee');
    const del = await txAs(dee.id);
    const delPid = (await del.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!
      .pid;
    await del.query('select delete_account()');
    const pending = send(app, 'DELETE', '/api/me', dee.token, {
      confirmEmail: 'race-del-dee@example.com',
    });
    await waitQueryLocked('%delete_account()%', delPid);
    await del.query('commit');
    await del.end();
    const res = await pending;
    expect([res.statusCode, res.json()]).toEqual([403, { error: 'account_deleted' }]);
  });

  it('an accept racing its own account deletion waits on the user row, then 403 account_deleted', async () => {
    const own = await signIn('race-acc-own');
    const jo = await signIn('race-acc-jo');
    const space = await newSpace(own.token, 'Race accept');
    const inv = await inviteWithId(own.token, space, 'race-acc-jo@example.com');
    const before = await q('select * from space_invites where id = $1', [inv.id]);
    const del = await txAs(jo.id);
    const delPid = (await del.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!
      .pid;
    await del.query('select delete_account()');
    const pending = send(app, 'POST', '/api/invites/accept', jo.token, { token: inv.token });
    await waitQueryLocked('%accept_invite%', delPid);
    await del.query('commit');
    await del.end();
    const res = await pending;
    expect([res.statusCode, res.json()]).toEqual([403, { error: 'account_deleted' }]);
    const members = await q<{ n: number }>(
      'select count(*)::int as n from space_members where space_id = $1 and user_id = $2',
      [space, jo.id],
    );
    expect(members.rows[0]!.n).toBe(0);
    const after = await q('select * from space_invites where id = $1', [inv.id]);
    expect(after.rows).toEqual(before.rows);
  });

  /**
   * Two spaces of `owner` that `member` joined, ordered by id. delete_account locks the spaces in id
   * order, so holding `later` stops the deletion after it has taken the member's user row and `first`.
   */
  async function twoSharedSpaces(
    owner: { token: string },
    member: { token: string },
    email: string,
  ) {
    const ids = [await newSpace(owner.token, 'Lock A'), await newSpace(owner.token, 'Lock B')];
    for (const id of ids) await join(owner, member, id, email);
    ids.sort();
    return { first: ids[0]!, later: ids[1]! };
  }

  /** The three-connection race: C3 holds a space, C1 runs delete_account(member) into it. */
  async function deletionStuckOn(member: { id: string }, held: string) {
    const c3 = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await c3.connect();
    await c3.query('begin');
    await c3.query('select 1 from spaces where id = $1 for update', [held]);
    const c1 = await txAs(member.id);
    const c1Pid = (await c1.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    const deleting = c1.query('select delete_account()').then(
      () => null,
      (e: unknown) => e,
    );
    await waitLocked(c1Pid);
    return { c1, c1Pid, c3, deleting };
  }

  it('removing a member while their delete_account is under way: no deadlock (lock_membership)', async () => {
    const own = await signIn('race-rm-own');
    const bee = await signIn('race-rm-bee');
    const { first, later } = await twoSharedSpaces(own, bee, 'race-rm-bee@example.com');
    // the deletion holds B's row and `first`, and waits on `later`
    const { c1, c1Pid, c3, deleting } = await deletionStuckOn(bee, later);
    const pending = send(app, 'DELETE', `/api/spaces/${first}/members/${bee.id}`, own.token);
    await waitQueryLocked('%lock_membership%', c1Pid);
    await c3.query('commit');
    await c3.end();
    expect(await deleting).toBeNull();
    await c1.query('commit');
    await c1.end();
    const res = await pending;
    // the deletion removed the membership first: not found (never 409 conflict from a deadlock)
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    const { rows } = await q<{ members: number; former: number }>(
      `select (select count(*)::int from space_members where space_id = $1 and user_id = $2) as members,
              (select count(*)::int from space_former_members where space_id = $1 and user_id = $2) as former`,
      [first, bee.id],
    );
    expect(rows[0]).toEqual({ members: 0, former: 1 });
  });

  it("a role change while the member's delete_account is under way: no deadlock (lock_membership)", async () => {
    const own = await signIn('race-role-own');
    const cee = await signIn('race-role-cee');
    const { first, later } = await twoSharedSpaces(own, cee, 'race-role-cee@example.com');
    const { c1, c1Pid, c3, deleting } = await deletionStuckOn(cee, later);
    const pending = send(app, 'PATCH', `/api/spaces/${first}/members/${cee.id}`, own.token, {
      role: 'viewer',
    });
    await waitQueryLocked('%lock_membership%', c1Pid);
    await c3.query('commit');
    await c3.end();
    expect(await deleting).toBeNull();
    await c1.query('commit');
    await c1.end();
    const res = await pending;
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    const { rows } = await q<{ n: number }>(
      'select count(*)::int as n from space_members where space_id = $1 and user_id = $2',
      [first, cee.id],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('leaving while my own delete_account is under way: 404 not_found, no deadlock (lock_membership)', async () => {
    const own = await signIn('race-leave-own');
    const lee = await signIn('race-leave-lee');
    const { first, later } = await twoSharedSpaces(own, lee, 'race-leave-lee@example.com');
    // the deletion holds L's row and `first`, and waits on `later`
    const { c1, c1Pid, c3, deleting } = await deletionStuckOn(lee, later);
    const pending = send(app, 'DELETE', `/api/spaces/${first}/members/${lee.id}`, lee.token);
    // waits in lock_membership on L's row (without that call the DELETE of the membership row would
    // wait instead, and the deletion would then deadlock with it: 409)
    await waitQueryLocked('%lock_membership%', c1Pid);
    await c3.query('commit');
    await c3.end();
    expect(await deleting).toBeNull();
    await c1.query('commit');
    await c1.end();
    const res = await pending;
    // the request passed sign-in before the deletion committed and waited in lock_membership; then the
    // deletion had removed the membership, so the DELETE finds nothing and the space is no longer
    // visible: not found (never 409 conflict from a deadlock)
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    const { rows } = await q<{ n: number }>(
      'select count(*)::int as n from space_members where user_id = $1 and space_id = any($2::uuid[])',
      [lee.id, [first, later]],
    );
    expect(rows[0]!.n).toBe(0);
  });

  /** Whether a superuser connection cannot take `for update nowait` on the row (55P03: someone holds a lock). */
  async function rowLocked(table: 'users' | 'spaces', id: string): Promise<boolean> {
    return admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query('begin');
      try {
        await c.query(`select 1 from ${table} where id = $1 for update nowait`, [id]);
        return false;
      } catch (e) {
        if ((e as { code?: string }).code === '55P03') return true;
        throw e;
      } finally {
        await c.query('rollback');
      }
    });
  }

  it('lock_membership locks only for the member themselves or an owner (seen from a second connection)', async () => {
    const own = await signIn('lockm-own');
    const ed = await signIn('lockm-ed');
    const vi = await signIn('lockm-vi');
    const tm = await signIn('lockm-tm');
    const out = await signIn('lockm-out');
    const space = await newSpace(own.token, 'Lock members');
    await join(own, ed, space, 'lockm-ed@example.com', 'editor');
    await join(own, vi, space, 'lockm-vi@example.com', 'viewer');
    await join(own, tm, space, 'lockm-tm@example.com', 'editor');
    const cases: [string, string | null, boolean][] = [
      ['no app.user_id', null, false],
      ['editor on another member', ed.id, false],
      ['viewer on another member', vi.id, false],
      ['owner on a member', own.id, true],
      ['member on themselves', tm.id, true],
    ];
    const outsiderCases: [string, string, string, boolean][] = [
      ['owner on a non-member', own.id, out.id, false],
      ['non-member on a member', out.id, tm.id, false],
    ];
    for (const [label, caller, target, expected] of [
      ...cases.map(([l, c, e]) => [l, c, tm.id, e] as const),
      ...outsiderCases,
    ]) {
      const c = await txAs(caller);
      try {
        await c.query('select lock_membership($1, $2)', [space, target]);
        expect([label, await rowLocked('users', target), await rowLocked('spaces', space)]).toEqual(
          [label, expected, expected],
        );
      } finally {
        await c.query('rollback');
        await c.end();
      }
    }
  });

  it('deleting an account clears its avatar: the tombstone and the former member entry have none', async () => {
    const pic = 'https://img.example/gone.png';
    const own = await signIn('avatar-del-own');
    const token = await mint({
      sub: 'sub-avatar-del',
      email: 'avatar-del@example.com',
      name: 'Gone',
      email_verified: true,
      picture: pic,
    });
    const me = (await get(app, '/api/me', token)).json() as { id: string; avatarUrl: string };
    expect(me.avatarUrl).toBe(pic);
    const space = await newSpace(own.token, 'Avatar del');
    await join(own, { token }, space, 'avatar-del@example.com');
    const res = await send(app, 'DELETE', '/api/me', token, {
      confirmEmail: 'avatar-del@example.com',
    });
    expect(res.statusCode).toBe(204);
    const { rows } = await q<{ avatar_url: string | null }>(
      'select avatar_url from users where id = $1',
      [me.id],
    );
    expect(rows[0]!.avatar_url).toBeNull();
    const former = await get(app, `/api/spaces/${space}/members?former=true`, own.token);
    expect(former.json()).toEqual({
      members: [expect.objectContaining({ userId: me.id, name: 'Deleted user', avatarUrl: null })],
    });
  });
});
