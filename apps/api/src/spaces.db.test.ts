import { readFile } from 'node:fs/promises';
import { createDb } from '@organizer/db';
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
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = process.env.DB_TEST_ADMIN_URL;
const DB_NAME = 'organizer_api_spaces_test';
const LOGIN = 'organizer_api_spaces_test_login';
const PASSWORD = 'organizer-api-spaces-test-login';
const ISS = 'https://auth.example.test/realms/test';
const WEB = 'https://web.example.test';

if (!adminUrl) {
  console.log('spaces.db.test.ts skipped: DB_TEST_ADMIN_URL is not set (see db/README.md).');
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

interface Space {
  id: string;
  name: string;
  role: string;
  isPersonal: boolean;
}

describe.skipIf(!adminUrl)('spaces, members and invites (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let app: FastifyInstance;

  const q = (text: string, params: unknown[] = []) =>
    admin(urlFor(adminUrl!, DB_NAME), (c) => c.query(text, params));

  async function mint(name: string, verified = true, email = `${name}@example.com`) {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: ISS,
      aud: ['organizer'],
      azp: 'organizer',
      typ: 'Bearer',
      sub: `sub-${name}`,
      email,
      email_verified: verified,
      name,
      iat: now,
      exp: now + 300,
    };
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
  }

  async function call(method: string, url: string, token: string, body?: unknown) {
    return app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { payload: body as object }),
    });
  }

  const me = async (t: string) =>
    (await call('GET', '/api/me', t)).json() as { id: string; personalSpaceId: string };
  const spaces = async (t: string) =>
    ((await call('GET', '/api/spaces', t)).json() as { spaces: Space[] }).spaces;

  async function newSpace(t: string, name = 'Team'): Promise<string> {
    const res = await call('POST', '/api/spaces', t, { name });
    expect(res.statusCode).toBe(201);
    return (res.json() as Space).id;
  }

  async function invite(t: string, space: string, email: string, role = 'viewer') {
    const res = await call('POST', `/api/spaces/${space}/invites`, t, { email, role });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: string; url: string };
    return { id: body.id, token: body.url.slice(`${WEB}/invite/`.length) };
  }

  /** owner + editor + viewer in a fresh space; returns tokens, ids and the space id. */
  async function team(prefix: string) {
    const owner = await mint(`${prefix}-owner`);
    const editor = await mint(`${prefix}-editor`);
    const viewer = await mint(`${prefix}-viewer`);
    const space = await newSpace(owner, `${prefix} space`);
    for (const [t, role] of [
      [editor, 'editor'],
      [viewer, 'viewer'],
    ] as const) {
      const { token } = await invite(owner, space, `${prefix}-${role}@example.com`, role);
      expect((await call('POST', '/api/invites/accept', t, { token })).statusCode).toBe(200);
    }
    return {
      owner,
      editor,
      viewer,
      space,
      ownerId: (await me(owner)).id,
      editorId: (await me(editor)).id,
      viewerId: (await me(viewer)).id,
    };
  }

  beforeAll(async () => {
    const keys = await generateKeyPair('RS256', { extractable: true });
    privateKey = keys.privateKey;
    const jwk: JWK = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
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
    });
    const appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
    app = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl),
    });
  });

  afterAll(async () => {
    await app?.close();
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`drop role if exists ${LOGIN}`);
    });
  });

  it('creates, renames and deletes a regular space', async () => {
    const t = await mint('crud');
    const res = await call('POST', '/api/spaces', t, { name: '  Work ' });
    expect(res.statusCode).toBe(201);
    const space = res.json() as Space;
    expect(space).toMatchObject({ name: 'Work', role: 'owner', isPersonal: false });
    expect((await spaces(t)).map((s) => s.id)).toContain(space.id);
    const renamed = await call('PATCH', `/api/spaces/${space.id}`, t, { name: 'Job' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toEqual({ ...space, name: 'Job' });
    const del = await call('DELETE', `/api/spaces/${space.id}`, t);
    expect(del.statusCode).toBe(204);
    expect(del.body).toBe('');
    expect((await spaces(t)).map((s) => s.id)).not.toContain(space.id);
  });

  it('DELETE moves a space to the trash; only an owner deletes and restores it', async () => {
    const t = await team('trash');
    // editor and viewer cannot trash it
    for (const tok of [t.editor, t.viewer]) {
      const res = await call('DELETE', `/api/spaces/${t.space}`, tok);
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'forbidden' }]);
    }
    expect((await call('DELETE', `/api/spaces/${t.space}`, t.owner)).statusCode).toBe(204);
    // soft delete: the row stays with deleted_at and deleted_by set
    const { rows } = await q('select deleted_at, deleted_by from spaces where id = $1', [t.space]);
    expect(rows[0].deleted_at).not.toBeNull();
    expect(rows[0].deleted_by).toBe(t.ownerId);
    // hidden from every member's list; normal routes 404
    for (const tok of [t.owner, t.editor, t.viewer]) {
      expect((await spaces(tok)).map((s) => s.id)).not.toContain(t.space);
    }
    for (const res of [
      await call('GET', `/api/spaces/${t.space}/members`, t.owner),
      await call('PATCH', `/api/spaces/${t.space}`, t.owner, { name: 'x' }),
      await call('DELETE', `/api/spaces/${t.space}`, t.owner),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    }
    // editor cannot restore; owner can
    let res = await call('POST', `/api/spaces/${t.space}/restore`, t.editor);
    expect([res.statusCode, res.json()]).toEqual([403, { error: 'forbidden' }]);
    res = await call('POST', `/api/spaces/${t.space}/restore`, t.owner);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: t.space,
      name: 'trash space',
      role: 'owner',
      isPersonal: false,
    });
    expect((await spaces(t.editor)).map((s) => s.id)).toContain(t.space);
    // restoring a space that is not in the trash: 404
    res = await call('POST', `/api/spaces/${t.space}/restore`, t.owner);
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    // a stranger: 404
    res = await call('POST', `/api/spaces/${t.space}/restore`, await mint('trash-stranger'));
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
  });

  it('validates bodies and path ids (400 invalid_request)', async () => {
    const t = await mint('valid');
    for (const res of [
      await call('POST', '/api/spaces', t, { name: '   ' }),
      await call('POST', '/api/spaces', t, {}),
      await call('PATCH', '/api/spaces/not-a-uuid', t, { name: 'x' }),
      await call('GET', '/api/spaces/123/members', t),
      await call('POST', '/api/invites/accept', t, { token: 'short' }),
    ]) {
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
    const space = await newSpace(t);
    const res = await call('POST', `/api/spaces/${space}/invites`, t, {
      email: 'x@example.com',
      role: 'owner',
    });
    expect(res.statusCode).toBe(400);
  });

  it('personal space: rename works; delete and invite -> 422 personal_space', async () => {
    const t = await mint('personal');
    const { personalSpaceId } = await me(t);
    const res = await call('PATCH', `/api/spaces/${personalSpaceId}`, t, { name: 'Mine' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: personalSpaceId,
      name: 'Mine',
      role: 'owner',
      isPersonal: true,
    });
    for (const r of [
      await call('DELETE', `/api/spaces/${personalSpaceId}`, t),
      await call('POST', `/api/spaces/${personalSpaceId}/invites`, t, {
        email: 'x@example.com',
        role: 'viewer',
      }),
      await call('DELETE', `/api/spaces/${personalSpaceId}/members/${(await me(t)).id}`, t),
    ]) {
      expect(r.statusCode).toBe(422);
      expect(r.json()).toEqual({ error: 'personal_space' });
    }
  });

  it('invite flow: accept, unverified, wrong email, expired, revoked, reused, already member', async () => {
    const owner = await mint('inv-owner');
    const space = await newSpace(owner, 'Shared');
    const created = await call('POST', `/api/spaces/${space}/invites`, owner, {
      email: 'inv-b@example.com',
      role: 'editor',
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as {
      id: string;
      email: string;
      role: string;
      expiresAt: string;
      url: string;
    };
    expect(body).toMatchObject({ email: 'inv-b@example.com', role: 'editor' });
    expect(body.url).toMatch(new RegExp(`^${WEB}/invite/[A-Za-z0-9_-]{43}$`));
    const days = (Date.parse(body.expiresAt) - Date.now()) / 86_400_000;
    // DB now() vs the test clock: allow a minute either way
    expect(Math.abs(days - 7)).toBeLessThan(60 / 86_400);
    const token = body.url.slice(`${WEB}/invite/`.length);

    // the raw token is not stored; the list never contains it or any hash
    const { rows } = await q(
      'select count(*)::int as n from space_invites where token_hash = convert_to($1, $2)',
      [token, 'UTF8'],
    );
    expect(rows[0].n).toBe(0);
    const list = await call('GET', `/api/spaces/${space}/invites`, owner);
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(token);
    expect(list.body).not.toMatch(/hash|token/i);
    const hashRow = await q(
      `select encode(token_hash, 'hex') as hex, encode(token_hash, 'base64') as b64 from space_invites where id = $1`,
      [body.id],
    );
    expect(list.body).not.toContain(hashRow.rows[0].hex);
    expect(list.body).not.toContain(hashRow.rows[0].b64);
    expect((list.json() as { invites: unknown[] }).invites).toEqual([
      expect.objectContaining({ id: body.id, email: 'inv-b@example.com', role: 'editor' }),
    ]);

    // unverified B
    const bUnverified = await mint('inv-b', false);
    let res = await call('POST', '/api/invites/accept', bUnverified, { token });
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'email_not_verified' }]);
    // wrong email
    res = await call('POST', '/api/invites/accept', await mint('inv-w'), { token });
    expect([res.statusCode, res.json()]).toEqual([410, { error: 'invite_invalid' }]);
    // B verified accepts
    const b = await mint('inv-b', true);
    res = await call('POST', '/api/invites/accept', b, { token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: space, name: 'Shared', role: 'editor', isPersonal: false });
    expect((await spaces(b)).map((s) => s.id)).toContain(space);
    // reused
    res = await call('POST', '/api/invites/accept', b, { token });
    expect([res.statusCode, res.json()]).toEqual([410, { error: 'invite_invalid' }]);

    // expired
    const exp = await invite(owner, space, 'inv-c@example.com');
    await q(`update space_invites set expires_at = now() - interval '1 minute' where id = $1`, [
      exp.id,
    ]);
    const c = await mint('inv-c');
    res = await call('POST', '/api/invites/accept', c, { token: exp.token });
    expect([res.statusCode, res.json()]).toEqual([410, { error: 'invite_expired' }]);

    // revoked
    const rev = await invite(owner, space, 'inv-c@example.com');
    expect((await call('DELETE', `/api/spaces/${space}/invites/${rev.id}`, owner)).statusCode).toBe(
      204,
    );
    res = await call('POST', '/api/invites/accept', c, { token: rev.token });
    expect([res.statusCode, res.json()]).toEqual([410, { error: 'invite_invalid' }]);
    res = await call('DELETE', `/api/spaces/${space}/invites/${rev.id}`, owner);
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);

    // already member
    const again = await invite(owner, space, 'inv-b@example.com');
    res = await call('POST', '/api/invites/accept', b, { token: again.token });
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'already_member' }]);
  });

  it('editor and viewer get 403 on member and invite management and rename', async () => {
    const t = await team('d4');
    const pending = await invite(t.owner, t.space, 'd4-x@example.com');
    for (const tok of [t.editor, t.viewer]) {
      const other = tok === t.editor ? t.viewerId : t.editorId;
      for (const res of [
        await call('PATCH', `/api/spaces/${t.space}/members/${other}`, tok, { role: 'viewer' }),
        await call('PATCH', `/api/spaces/${t.space}/members/${t.ownerId}`, tok, { role: 'viewer' }),
        await call('DELETE', `/api/spaces/${t.space}/members/${t.ownerId}`, tok),
        await call('DELETE', `/api/spaces/${t.space}/members/${other}`, tok),
        await call('POST', `/api/spaces/${t.space}/invites`, tok, {
          email: 'y@example.com',
          role: 'viewer',
        }),
        await call('GET', `/api/spaces/${t.space}/invites`, tok),
        await call('DELETE', `/api/spaces/${t.space}/invites/${pending.id}`, tok),
        await call('PATCH', `/api/spaces/${t.space}`, tok, { name: 'Hijacked' }),
        await call('DELETE', `/api/spaces/${t.space}`, tok),
      ]) {
        expect([res.statusCode, res.json()]).toEqual([403, { error: 'forbidden' }]);
      }
    }
    const members = await call('GET', `/api/spaces/${t.space}/members`, t.viewer);
    expect(members.statusCode).toBe(200);
    expect((members.json() as { members: { role: string }[] }).members.map((m) => m.role)).toEqual([
      'owner',
      'editor',
      'viewer',
    ]);
  });

  it('role change, member leaves, sole owner cannot leave', async () => {
    const t = await team('roles');
    let res = await call('PATCH', `/api/spaces/${t.space}/members/${t.viewerId}`, t.owner, {
      role: 'editor',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ userId: t.viewerId, role: 'editor' });
    res = await call('DELETE', `/api/spaces/${t.space}/members/${t.viewerId}`, t.viewer);
    expect(res.statusCode).toBe(204);
    expect((await spaces(t.viewer)).map((s) => s.id)).not.toContain(t.space);
    res = await call('DELETE', `/api/spaces/${t.space}/members/${t.ownerId}`, t.owner);
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'last_owner' }]);
    res = await call('PATCH', `/api/spaces/${t.space}/members/${t.ownerId}`, t.owner, {
      role: 'viewer',
    });
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'last_owner' }]);
    // the owner removes the editor; an unknown member is 404
    expect(
      (await call('DELETE', `/api/spaces/${t.space}/members/${t.editorId}`, t.owner)).statusCode,
    ).toBe(204);
    res = await call('DELETE', `/api/spaces/${t.space}/members/${t.editorId}`, t.owner);
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
  });

  it('two owners leaving concurrently: exactly one commit fails with last_owner', async () => {
    const t = await team('race');
    const res = await call('PATCH', `/api/spaces/${t.space}/members/${t.editorId}`, t.owner, {
      role: 'owner',
    });
    expect(res.statusCode).toBe(200);
    const leave = async (userId: string) => {
      const c = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
      await c.connect();
      try {
        await c.query(`set lock_timeout = '5s'`);
        await c.query(`set statement_timeout = '10s'`);
        await c.query('begin');
        await c.query('set local role organizer_app');
        await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
        const del = await c.query(
          'delete from space_members where space_id = $1 and user_id = $2',
          [t.space, userId],
        );
        return { deleted: del.rowCount, client: c };
      } catch (e) {
        await c.end();
        throw e;
      }
    };
    const a = await leave(t.ownerId);
    const b = await leave(t.editorId);
    expect([a.deleted, b.deleted]).toEqual([1, 1]);
    const results = await Promise.allSettled(
      [a.client, b.client].map(async (c) => {
        try {
          await c.query('commit');
        } finally {
          await c.end();
        }
      }),
    );
    const failed = results.filter((r) => r.status === 'rejected');
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toMatchObject({
      code: '23514',
      constraint: 'last_owner',
    });
    const { rows } = await q(
      `select count(*)::int as n from space_members where space_id = $1 and role = 'owner'`,
      [t.space],
    );
    expect(rows[0].n).toBe(1);
  });

  it('a non-member gets 404 on every /api/spaces/:id route', async () => {
    const t = await team('nm');
    const pending = await invite(t.owner, t.space, 'nm-x@example.com');
    const stranger = await mint('nm-stranger');
    const base = `/api/spaces/${t.space}`;
    for (const [method, url, body] of [
      ['PATCH', base, { name: 'x' }],
      ['DELETE', base, undefined],
      ['GET', `${base}/members`, undefined],
      ['PATCH', `${base}/members/${t.viewerId}`, { role: 'editor' }],
      ['DELETE', `${base}/members/${t.viewerId}`, undefined],
      ['POST', `${base}/invites`, { email: 'y@example.com', role: 'viewer' }],
      ['GET', `${base}/invites`, undefined],
      ['DELETE', `${base}/invites/${pending.id}`, undefined],
    ] as const) {
      const res = await call(method, url, stranger, body);
      expect([method, url, res.statusCode, res.json()]).toEqual([
        method,
        url,
        404,
        { error: 'not_found' },
      ]);
    }
  });
});
