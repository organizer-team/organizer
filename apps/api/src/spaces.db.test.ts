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
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { withUserTx } from './db/with-user-tx.js';
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('spaces.db.test.ts');
const DB_NAME = 'organizer_api_spaces_test';
const LOGIN = 'organizer_api_spaces_test_login';
const PASSWORD = 'organizer-api-spaces-test-login';
const ISS = 'https://auth.example.test/realms/test';
const WEB = 'https://web.example.test';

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
  version: number;
}

describe.skipIf(!adminUrl)('spaces, members and invites (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let app: FastifyInstance;
  let appUrl: string;
  const extraDbs: Kysely<DB>[] = [];

  const q = (text: string, params: unknown[] = []) =>
    admin(urlFor(adminUrl!, DB_NAME), (c) => c.query(text, params));

  async function mint(name: string, verified = true, email = `${name}@example.com`) {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: ISS,
      aud: ['organizer'],
      azp: 'organizer',
      resource_access: { organizer: { roles: ['user'] } },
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
    appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
    app = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl),
    });
  });

  afterAll(async () => {
    await app?.close();
    for (const d of extraDbs) await d.destroy();
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`drop role if exists ${LOGIN}`);
    });
  });

  it('GET /api/spaces counts the current members of each space (memberCount)', async () => {
    const t = await team('count');
    const { personalSpaceId } = await me(t.viewer);
    for (const tok of [t.owner, t.editor, t.viewer]) {
      expect((await spaces(tok)).find((s) => s.id === t.space)).toMatchObject({ memberCount: 3 });
    }
    expect((await spaces(t.viewer)).find((s) => s.id === personalSpaceId)).toMatchObject({
      memberCount: 1,
    });
    // a member who leaves is no longer counted
    const res = await call('DELETE', `/api/spaces/${t.space}/members/${t.viewerId}`, t.viewer);
    expect(res.statusCode).toBe(204);
    expect((await spaces(t.owner)).find((s) => s.id === t.space)).toMatchObject({ memberCount: 2 });
  });

  it('creates, renames and deletes a regular space', async () => {
    const t = await mint('crud');
    const res = await call('POST', '/api/spaces', t, { name: '  Work ' });
    expect(res.statusCode).toBe(201);
    const space = res.json() as Space;
    expect(space).toMatchObject({ name: 'Work', role: 'owner', isPersonal: false });
    expect((await spaces(t)).map((s) => s.id)).toContain(space.id);
    const renamed = await call('PATCH', `/api/spaces/${space.id}`, t, {
      name: 'Job',
      baseVersion: space.version,
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toEqual({ ...space, name: 'Job', version: space.version + 1 });
    const del = await call('DELETE', `/api/spaces/${space.id}`, t);
    expect(del.statusCode).toBe(204);
    expect(del.body).toBe('');
    expect((await spaces(t)).map((s) => s.id)).not.toContain(space.id);
  });

  it('PATCH checks baseVersion (E2): stale name 409 conflict, too high 422, other changes merge', async () => {
    const t = await mint('e2');
    const created = (await call('POST', '/api/spaces', t, { name: 'One' })).json() as Space;
    const v1 = created.version;
    let res = await call('PATCH', `/api/spaces/${created.id}`, t, {
      name: 'Two',
      baseVersion: v1,
    });
    expect(res.statusCode).toBe(200);
    const v2 = (res.json() as Space).version;
    expect(v2).toBe(v1 + 1);
    // a rename based on v1: the name changed since -> 409 with current and conflictingFields
    res = await call('PATCH', `/api/spaces/${created.id}`, t, { name: 'Three', baseVersion: v1 });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: 'conflict',
      current: { ...created, name: 'Two', version: v2 },
      conflictingFields: ['name'],
    });
    // nothing changed
    expect((await spaces(t)).find((s) => s.id === created.id)).toMatchObject({
      name: 'Two',
      version: v2,
    });
    // baseVersion above the current version: 422 invalid_request
    res = await call('PATCH', `/api/spaces/${created.id}`, t, { name: 'X', baseVersion: v2 + 1 });
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'invalid_request' }]);
    // a change since baseVersion that does not touch the name (trash and restore) merges
    expect((await call('DELETE', `/api/spaces/${created.id}`, t)).statusCode).toBe(204);
    res = await call('POST', `/api/spaces/${created.id}/restore`, t);
    expect(res.statusCode).toBe(200);
    const v4 = (res.json() as Space).version;
    expect(v4).toBeGreaterThan(v2);
    res = await call('PATCH', `/api/spaces/${created.id}`, t, { name: 'Four', baseVersion: v2 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Four', version: v4 + 1 });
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
      await call('PATCH', `/api/spaces/${t.space}`, t.owner, { name: 'x', baseVersion: 1 }),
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
      version: expect.any(Number),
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
      await call('PATCH', '/api/spaces/not-a-uuid', t, { name: 'x', baseVersion: 1 }),
      await call('PATCH', `/api/spaces/${(await me(t)).personalSpaceId}`, t, { name: 'x' }),
      await call('PATCH', `/api/spaces/${(await me(t)).personalSpaceId}`, t, {
        name: 'x',
        baseVersion: 0,
      }),
      await call('GET', '/api/spaces/123/members', t),
      await call('POST', '/api/invites/accept', t, { token: 42 }),
      await call('GET', '/api/spaces/x/invites?status=pending', t),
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
    const before = (await spaces(t)).find((s) => s.id === personalSpaceId)!;
    const res = await call('PATCH', `/api/spaces/${personalSpaceId}`, t, {
      name: 'Mine',
      baseVersion: before.version,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: personalSpaceId,
      name: 'Mine',
      role: 'owner',
      isPersonal: true,
      version: before.version + 1,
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
    const ownerId = (await me(owner)).id;
    expect(list.json()).toEqual({
      items: [
        {
          id: body.id,
          email: 'inv-b@example.com',
          role: 'editor',
          status: 'pending',
          createdAt: expect.any(String),
          createdBy: ownerId,
          expiresAt: body.expiresAt,
        },
      ],
      nextCursor: null,
    });

    // the invite is checked before the user: unverified B with the right email
    const bUnverified = await mint('inv-b', false);
    for (const res of [
      await call('POST', '/api/invites/accept', bUnverified, { token }),
      await call('GET', `/api/invites/${token}`, bUnverified),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'email_not_verified' }]);
    }
    // wrong email: only the masked invite email, no space name
    const w = await mint('inv-w');
    for (const res of [
      await call('POST', '/api/invites/accept', w, { token }),
      await call('GET', `/api/invites/${token}`, w),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([
        403,
        { error: 'invite_email_mismatch', maskedEmail: 'i***@example.com' },
      ]);
    }
    // B verified sees the invite screen, then accepts (the email compare ignores case)
    const b = await mint('inv-b', true, 'INV-B@Example.com');
    let res = await call('GET', `/api/invites/${token}`, b);
    expect([res.statusCode, res.json()]).toEqual([
      200,
      {
        spaceId: space,
        spaceName: 'Shared',
        inviterName: 'inv-owner',
        inviterAvatarUrl: null,
        role: 'editor',
        expiresAt: body.expiresAt,
      },
    ]);
    expect((await spaces(b)).map((s) => s.id)).not.toContain(space);
    res = await call('POST', '/api/invites/accept', b, { token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: space,
      name: 'Shared',
      role: 'editor',
      isPersonal: false,
      version: expect.any(Number),
    });
    expect((await spaces(b)).map((s) => s.id)).toContain(space);
    const bId = (await me(b)).id;
    // reused
    for (const r of [
      await call('POST', '/api/invites/accept', b, { token }),
      await call('GET', `/api/invites/${token}`, b),
    ]) {
      expect([r.statusCode, r.json()]).toEqual([410, { error: 'invite_used' }]);
    }
    const used = (await call('GET', `/api/spaces/${space}/invites`, owner)).json() as {
      items: { id: string; status: string; acceptedBy?: string; acceptedAt?: string }[];
    };
    expect(used.items[0]).toMatchObject({ id: body.id, status: 'used', acceptedBy: bId });
    expect(used.items[0]!.acceptedAt).toEqual(expect.any(String));

    // expired
    const exp = await invite(owner, space, 'inv-c@example.com');
    await q(`update space_invites set expires_at = now() - interval '1 minute' where id = $1`, [
      exp.id,
    ]);
    const c = await mint('inv-c');
    res = await call('POST', '/api/invites/accept', c, { token: exp.token });
    expect([res.statusCode, res.json()]).toEqual([410, { error: 'invite_expired' }]);
    // expired is reported before a wrong email
    res = await call('GET', `/api/invites/${exp.token}`, w);
    expect([res.statusCode, res.json()]).toEqual([410, { error: 'invite_expired' }]);

    // revoked: 200 with the revoked invite; again 409 invite_revoked; a used one 409 invite_used
    const rev = await invite(owner, space, 'inv-c@example.com');
    res = await call('DELETE', `/api/spaces/${space}/invites/${rev.id}`, owner);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: rev.id,
      email: 'inv-c@example.com',
      status: 'revoked',
      revokedAt: expect.any(String),
    });
    for (const r of [
      await call('POST', '/api/invites/accept', c, { token: rev.token }),
      await call('GET', `/api/invites/${rev.token}`, w),
    ]) {
      expect([r.statusCode, r.json()]).toEqual([410, { error: 'invite_revoked' }]);
    }
    res = await call('DELETE', `/api/spaces/${space}/invites/${rev.id}`, owner);
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'invite_revoked' }]);
    res = await call('DELETE', `/api/spaces/${space}/invites/${body.id}`, owner);
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'invite_used' }]);
    res = await call(
      'DELETE',
      `/api/spaces/${space}/invites/00000000-0000-4000-8000-000000000000`,
      owner,
    );
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);

    // already member: only after every invite and email check, with the space to open
    const again = await invite(owner, space, 'inv-b@example.com');
    for (const r of [
      await call('POST', '/api/invites/accept', b, { token: again.token }),
      await call('GET', `/api/invites/${again.token}`, b),
    ]) {
      expect([r.statusCode, r.json()]).toEqual([
        409,
        { error: 'already_member', spaceId: space, spaceName: 'Shared' },
      ]);
    }
    // a member opening another email's invite gets the mismatch, not already_member (no oracle)
    const forC = await invite(owner, space, 'inv-c@example.com');
    res = await call('GET', `/api/invites/${forC.token}`, b);
    expect([res.statusCode, res.json()]).toEqual([
      403,
      { error: 'invite_email_mismatch', maskedEmail: 'i***@example.com' },
    ]);

    // unknown or malformed token: 404 invite_not_found; no token in the body: 400
    // a POST body of any length; GET up to maxParamLength (1000)
    res = await call('POST', '/api/invites/accept', c, { token: 'x'.repeat(5000) });
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'invite_not_found' }]);
    for (const bad of ['A'.repeat(43), 'short', 'A'.repeat(42) + '=', 'A'.repeat(1000)]) {
      for (const r of [
        await call('POST', '/api/invites/accept', c, { token: bad }),
        await call('GET', `/api/invites/${encodeURIComponent(bad)}`, c),
      ]) {
        expect([r.statusCode, r.json()]).toEqual([404, { error: 'invite_not_found' }]);
      }
    }
    res = await call('POST', '/api/invites/accept', c, {});
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
  });

  it('space deleted: 410 space_deleted, no space name; purged: invite_not_found', async () => {
    const owner = await mint('sd-owner');
    const space = await newSpace(owner, 'Doomed');
    const inv = await invite(owner, space, 'sd-x@example.com');
    const x = await mint('sd-x');
    expect((await call('DELETE', `/api/spaces/${space}`, owner)).statusCode).toBe(204);
    for (const r of [
      await call('GET', `/api/invites/${inv.token}`, x),
      await call('POST', '/api/invites/accept', x, { token: inv.token }),
    ]) {
      expect([r.statusCode, r.json()]).toEqual([410, { error: 'space_deleted' }]);
    }
    const del = await call('POST', `/api/spaces/${space}/delete-forever`, owner, {
      confirmName: 'Doomed',
    });
    expect(del.statusCode).toBe(204);
    const r = await call('GET', `/api/invites/${inv.token}`, x);
    expect([r.statusCode, r.json()]).toEqual([404, { error: 'invite_not_found' }]);
  });

  it('GET invites: every status, newest first, status filter, pages; owner only', async () => {
    const owner = await mint('il-owner');
    const space = await newSpace(owner, 'Listed');
    const made: string[] = [];
    for (let i = 0; i < 4; i++) made.push((await invite(owner, space, `il-${i}@example.com`)).id);
    // distinct creation times, oldest first
    for (const [i, id] of made.entries()) {
      await q(
        `update space_invites set created_at = now() - make_interval(mins => $2) where id = $1`,
        [id, 10 - i],
      );
    }
    await q(`update space_invites set expires_at = now() - interval '1 minute' where id = $1`, [
      made[1],
    ]);
    expect(
      (await call('DELETE', `/api/spaces/${space}/invites/${made[2]}`, owner)).statusCode,
    ).toBe(200);
    type Page = { items: { id: string; status: string }[]; nextCursor: string | null };
    const get = async (query: string) => {
      const r = await call('GET', `/api/spaces/${space}/invites${query}`, owner);
      expect(r.statusCode).toBe(200);
      return r.json() as Page;
    };
    const all = await get('');
    expect(all.items.map((i) => [i.id, i.status])).toEqual([
      [made[3], 'pending'],
      [made[2], 'revoked'],
      [made[1], 'expired'],
      [made[0], 'pending'],
    ]);
    expect((await get('?status=pending')).items.map((i) => i.id)).toEqual([made[3], made[0]]);
    expect((await get('?status=expired,revoked')).items.map((i) => i.id)).toEqual([
      made[2],
      made[1],
    ]);
    expect((await get('?status=used')).items).toEqual([]);
    // pages of 1
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p: Page = await get(`?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...p.items.map((i) => i.id));
      cursor = p.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual([made[3], made[2], made[1], made[0]]);
    for (const bad of ['?status=nope', '?status=', '?cursor=x', '?limit=0']) {
      const r = await call('GET', `/api/spaces/${space}/invites${bad}`, owner);
      expect([bad, r.statusCode, r.json()]).toEqual([bad, 400, { error: 'invalid_request' }]);
    }
  });

  it('members only through invites: a direct insert is refused for owners (42501)', async () => {
    const owner = await mint('mi-owner');
    const other = await mint('mi-other');
    const space = await newSpace(owner, 'Closed');
    const ownerId = (await me(owner)).id;
    const otherId = (await me(other)).id;
    // the creator is the owner of a new shared space (trigger t8_owner)
    expect((await spaces(owner)).find((s) => s.id === space)?.role).toBe('owner');
    const db = createDb(appUrl);
    extraDbs.push(db);
    const err = await withUserTx(db, ownerId, (trx) =>
      trx
        .insertInto('space_members')
        .values({ space_id: space, user_id: otherId, role: 'editor' })
        .execute(),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: '42501' });
    expect((await spaces(other)).map((s) => s.id)).not.toContain(space);
  });

  it('leave and rejoin through an invite: the former member row comes and goes', async () => {
    const t = await team('rejoin');
    const res = await call('DELETE', `/api/spaces/${t.space}/members/${t.editorId}`, t.owner);
    expect(res.statusCode).toBe(204);
    const former = async () =>
      (
        await q(
          `select count(*)::int as n from space_former_members where space_id = $1 and user_id = $2`,
          [t.space, t.editorId],
        )
      ).rows[0].n as number;
    expect(await former()).toBe(1);
    const { token } = await invite(t.owner, t.space, 'rejoin-editor@example.com', 'viewer');
    const acc = await call('POST', '/api/invites/accept', t.editor, { token });
    expect([acc.statusCode, (acc.json() as Space).role]).toEqual([200, 'viewer']);
    expect(await former()).toBe(0);
  });

  /** Waits (up to 2 s) until n sessions wait on a lock inside accept_invite; returns how many do. */
  async function waitLocked(client: pg.Client, n: number): Promise<number> {
    let found = 0;
    for (let i = 0; i < 100; i++) {
      // pg_stat_activity is a snapshot per transaction: clear it, the client holds a transaction open
      await client.query('select pg_stat_clear_snapshot()');
      const { rows } = await client.query(
        `select count(*)::int as n from pg_stat_activity
          where datname = $1 and wait_event_type = 'Lock' and query like '%accept_invite%'`,
        [DB_NAME],
      );
      found = rows[0].n as number;
      if (found >= n) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return found;
  }

  it('two invites of one user to one space accepted concurrently: one 200, one 409 already_member', async () => {
    const owner = await mint('uv-owner');
    const space = await newSpace(owner, 'Twice');
    const u = await mint('uv-u');
    const uId = (await me(u)).id;
    const a = await invite(owner, space, 'uv-u@example.com', 'viewer');
    const b = await invite(owner, space, 'uv-u@example.com', 'editor');
    // an uncommitted membership row: both accepts pass the member check, then wait on its key;
    // after the rollback one inserts and the other hits the unique violation (the 23505 branch)
    const lock = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await lock.connect();
    try {
      await lock.query('begin');
      await lock.query(
        `insert into space_members (space_id, user_id, role) values ($1, $2, 'viewer')`,
        [space, uId],
      );
      const both = Promise.all([
        call('POST', '/api/invites/accept', u, { token: a.token }),
        call('POST', '/api/invites/accept', u, { token: b.token }),
      ]);
      expect(await waitLocked(lock, 2)).toBe(2);
      await lock.query('rollback');
      const results = (await both).map((r) => [
        r.statusCode,
        r.statusCode === 200 ? null : r.json(),
      ]);
      expect(results.sort((x, y) => Number(x[0]) - Number(y[0]))).toEqual([
        [200, null],
        [409, { error: 'already_member', spaceId: space, spaceName: 'Twice' }],
      ]);
    } finally {
      await lock.end();
    }
    const { rows } = await q(
      `select count(*)::int as n from space_invites where space_id = $1 and accepted_at is not null`,
      [space],
    );
    expect(rows[0].n).toBe(1);
  });

  it('a space trashed while an accept waits: the accept sees it (410 space_deleted)', async () => {
    const owner = await mint('st-owner');
    const space = await newSpace(owner, 'Racing trash');
    const x = await mint('st-x');
    const inv = await invite(owner, space, 'st-x@example.com');
    const lock = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await lock.connect();
    try {
      await lock.query('begin');
      await lock.query(`update spaces set deleted_at = now() where id = $1`, [space]);
      const pending = call('POST', '/api/invites/accept', x, { token: inv.token });
      // accept_invite waits on the space row (for share) instead of reading the old version
      expect(await waitLocked(lock, 1)).toBe(1);
      await lock.query('commit');
      const res = await pending;
      expect([res.statusCode, res.json()]).toEqual([410, { error: 'space_deleted' }]);
    } finally {
      await lock.end();
    }
    const { rows } = await q(
      `select count(*)::int as n from space_members m join users u on u.id = m.user_id
        where m.space_id = $1 and u.keycloak_sub = 'sub-st-x'`,
      [space],
    );
    expect(rows[0].n).toBe(0);
  });

  it('concurrent accepts of one token (same user, two users): one wins, the other 410 invite_used', async () => {
    const owner = await mint('cc-owner');
    const space = await newSpace(owner, 'Race');
    // two Keycloak accounts may share one email: both pass the email check
    const u1 = await mint('cc-u1', true, 'cc-shared@example.com');
    const u2 = await mint('cc-u2', true, 'cc-shared@example.com');
    for (const [first, second] of [
      [u1, u1],
      [u1, u2],
    ] as const) {
      const inv = await invite(owner, space, 'cc-shared@example.com');
      // hold the invite row so both accepts are inside accept_invite, waiting on its lock
      const lock = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
      await lock.connect();
      try {
        await lock.query('begin');
        await lock.query('select 1 from space_invites where id = $1 for update', [inv.id]);
        const both = Promise.all([
          call('POST', '/api/invites/accept', first, { token: inv.token }),
          call('POST', '/api/invites/accept', second, { token: inv.token }),
        ]);
        expect(await waitLocked(lock, 2)).toBe(2);
        await lock.query('commit');
        const results = (await both).map((r) => [
          r.statusCode,
          r.statusCode === 200 ? null : r.json(),
        ]);
        expect(results.sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
          [200, null],
          [410, { error: 'invite_used' }],
        ]);
      } finally {
        await lock.end();
      }
      // one membership; for the second round remove it again so u1 can join anew
      const { rows } = await q(
        `select count(*)::int as n from space_members m join users u on u.id = m.user_id
          where m.space_id = $1 and u.keycloak_sub in ('sub-cc-u1', 'sub-cc-u2')`,
        [space],
      );
      expect(rows[0].n).toBe(1);
      await q(
        `delete from space_members where space_id = $1
            and user_id in (select id from users where keycloak_sub in ('sub-cc-u1', 'sub-cc-u2'))`,
        [space],
      );
    }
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
        await call('PATCH', `/api/spaces/${t.space}`, tok, { name: 'Hijacked', baseVersion: 1 }),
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
      ['PATCH', base, { name: 'x', baseVersion: 1 }],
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
