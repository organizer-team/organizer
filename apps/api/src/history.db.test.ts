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
const DB_NAME = 'organizer_api_history_test';
const LOGIN = 'organizer_api_history_test_login';
const PASSWORD = 'organizer-api-history-test-login';
const ISS = 'https://auth.example.test/realms/test';
const WEB = 'https://web.example.test';

if (!adminUrl) {
  console.log('history.db.test.ts skipped: DB_TEST_ADMIN_URL is not set (see db/README.md).');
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

describe.skipIf(!adminUrl)('history: revisions, restore, trashed spaces (real database)', () => {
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

  interface Obj {
    id: string;
    spaceId: string;
    version: number;
    title: string;
    position: string;
    [k: string]: unknown;
  }
  const json = (res: { json: () => unknown }) => res.json() as Obj;

  async function create(t: string, path: string, body: object): Promise<Obj> {
    const res = await call('POST', `/api/${path}`, t, body);
    expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
    return json(res);
  }

  const DAY = '2027-01-10T00:00:00.000Z';
  const HOUR = '2027-01-10T01:00:00.000Z';

  interface Rev {
    version: number;
    authorIds: string[];
    changedFields: string[];
    createdAt: string;
    kind: string;
    snapshot?: Obj;
  }
  const revs = async (t: string, path: string, id: string, query = '') => {
    const res = await call('GET', `/api/${path}/${id}/revisions${query}`, t);
    expect(res.statusCode).toBe(200);
    return res.json() as { items: Rev[]; nextCursor: string | null };
  };
  const patch = async (t: string, path: string, obj: Obj, body: object) => {
    const res = await call('PATCH', `/api/${path}/${obj.id}`, t, {
      baseVersion: obj.version,
      ...body,
    });
    expect([res.statusCode, res.json()]).toEqual([200, expect.anything()]);
    return json(res);
  };
  const restore = (t: string, path: string, id: string, version: number | string, base: number) =>
    call('POST', `/api/${path}/${id}/revisions/${version}/restore`, t, { baseVersion: base });

  it('lists, reads and restores revisions of areas, documents, tasks and events', async () => {
    const t = await team('h');
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'A1' });
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'D1' });
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T1', priority: 1 });
    const event = await create(t.editor, 'events', {
      spaceId: t.space,
      title: 'E1',
      startsAt: DAY,
      endsAt: HOUR,
    });
    const cases = [
      ['areas', area, { title: 'A2' }],
      ['documents', doc, { title: 'D2' }],
      ['tasks', task, { title: 'T2', status: 'done', priority: 3 }],
      ['events', event, { title: 'E2', allDay: true }],
    ] as const;
    for (const [path, v1, change] of cases) {
      const v2 = await patch(t.owner, path, v1, change);
      expect(v2.version).toBe(2);
      // list (viewer reads), newest first
      const list = await revs(t.viewer, path, v1.id);
      expect(list.nextCursor).toBeNull();
      expect(list.items.map((r) => [r.version, r.kind])).toEqual([
        [2, 'edit'],
        [1, 'edit'],
      ]);
      expect(list.items[0]!.authorIds).toEqual([t.ownerId]);
      expect(list.items[1]!.authorIds).toEqual([t.editorId]);
      expect(list.items[1]!.changedFields).toEqual([]);
      expect(list.items[0]!.changedFields).toEqual(expect.arrayContaining(Object.keys(change)));
      expect(list.items[0]).not.toHaveProperty('snapshot');
      // read: the snapshot has the object's API shape
      const one = await call('GET', `/api/${path}/${v1.id}/revisions/1`, t.viewer);
      expect(one.statusCode).toBe(200);
      expect((one.json() as Rev).snapshot).toEqual(v1);
      expect(
        (await call('GET', `/api/${path}/${v1.id}/revisions/2`, t.viewer)).json(),
      ).toMatchObject({ version: 2, snapshot: v2 });
      // the viewer cannot restore
      expect((await restore(t.viewer, path, v1.id, 1, 2)).statusCode).toBe(403);
      // restore v1 → v3 with v1's values; history grows, v1 and v2 unchanged
      const res = await restore(t.editor, path, v1.id, 1, 2);
      expect([path, res.statusCode]).toEqual([path, 200]);
      const v3 = json(res);
      const stable = (o: Obj) => ({ ...o, version: 0, updatedAt: '', updatedBy: null });
      expect([v3.version, v3.updatedBy, stable(v3)]).toEqual([3, t.editorId, stable(v1)]);
      expect((await call('GET', `/api/${path}/${v1.id}`, t.viewer)).json()).toEqual(v3);
      const after = await revs(t.viewer, path, v1.id);
      expect(after.items.map((r) => [r.version, r.kind])).toEqual([
        [3, 'restore'],
        [2, 'edit'],
        [1, 'edit'],
      ]);
      expect(after.items.slice(1)).toEqual(list.items);
      // restoring the current state again: no new version, 200 with the object
      const same = await restore(t.editor, path, v1.id, 3, 3);
      expect([same.statusCode, json(same).version]).toEqual([200, 3]);
    }
  });

  it('pagination, version validation, unknown version, trashed objects', async () => {
    const t = await team('hp');
    let task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'v1' });
    for (let i = 2; i <= 5; i++) task = await patch(t.editor, 'tasks', task, { title: `v${i}` });
    const p1 = await revs(t.viewer, 'tasks', task.id, '?limit=2');
    const p2 = await revs(t.viewer, 'tasks', task.id, `?limit=2&cursor=${p1.nextCursor}`);
    const p3 = await revs(t.viewer, 'tasks', task.id, `?limit=2&cursor=${p2.nextCursor}`);
    expect([...p1.items, ...p2.items, ...p3.items].map((r) => r.version)).toEqual([5, 4, 3, 2, 1]);
    expect(p3.nextCursor).toBeNull();
    for (const bad of [
      '?limit=0',
      '?limit=101',
      '?cursor=@@',
      '?cursor=bm9wZQ',
      `?cursor=${Buffer.from('[9007199254740991]').toString('base64url')}`,
    ]) {
      const res = await call('GET', `/api/tasks/${task.id}/revisions${bad}`, t.viewer);
      expect([bad, res.statusCode]).toEqual([bad, 400]);
    }
    for (const v of ['0', '-1', 'abc', '1.5']) {
      const get = await call('GET', `/api/tasks/${task.id}/revisions/${v}`, t.viewer);
      const post = await restore(t.editor, 'tasks', task.id, v, 5);
      expect([v, get.statusCode, post.statusCode]).toEqual([v, 400, 400]);
    }
    expect((await call('GET', `/api/tasks/${task.id}/revisions/99`, t.viewer)).statusCode).toBe(
      404,
    );
    expect((await restore(t.editor, 'tasks', task.id, 99, 5)).statusCode).toBe(404);
    expect(
      (await call('POST', `/api/tasks/${task.id}/revisions/1/restore`, t.editor, {})).statusCode,
    ).toBe(400);
    // a space is never reached through /api/areas
    expect((await call('GET', `/api/areas/${t.space}/revisions`, t.owner)).statusCode).toBe(404);
    expect((await restore(t.owner, 'areas', t.space, 1, 1)).statusCode).toBe(404);
    // trashed object, and an object under a trashed area: 404
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'Box' });
    const inner = await create(t.editor, 'tasks', {
      spaceId: t.space,
      areaId: area.id,
      title: 'In',
    });
    expect((await call('DELETE', `/api/tasks/${task.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/areas/${area.id}`, t.editor)).statusCode).toBe(204);
    for (const [path, id, v] of [
      ['tasks', task.id, 6],
      ['tasks', inner.id, 1],
      ['areas', area.id, 2],
    ] as const) {
      expect((await call('GET', `/api/${path}/${id}/revisions`, t.viewer)).statusCode).toBe(404);
      expect((await call('GET', `/api/${path}/${id}/revisions/1`, t.viewer)).statusCode).toBe(404);
      expect((await restore(t.editor, path, id, 1, v)).statusCode).toBe(404);
    }
    // back from the trash: the trash and untrash are edits listing deletedAt
    expect((await call('POST', `/api/tasks/${task.id}/restore`, t.editor)).statusCode).toBe(200);
    const list = await revs(t.viewer, 'tasks', task.id, '?limit=2');
    expect(list.items.map((r) => [r.version, r.kind, r.changedFields])).toEqual([
      [7, 'edit', ['deletedAt']],
      [6, 'edit', ['deletedAt']],
    ]);
    // a non-member: 404
    const stranger = await mint('hp-stranger');
    expect((await call('GET', `/api/tasks/${task.id}/revisions`, stranger)).statusCode).toBe(404);
    expect((await call('GET', `/api/tasks/${task.id}/revisions/1`, stranger)).statusCode).toBe(404);
    expect((await restore(stranger, 'tasks', task.id, 1, 7)).statusCode).toBe(404);
  });

  it('restore: conflict, baseVersion too high, parent rules, documents keep their content', async () => {
    const t = await team('hr');
    const v1 = await create(t.editor, 'tasks', { spaceId: t.space, title: 'one', priority: 1 });
    const v2 = await patch(t.editor, 'tasks', v1, { title: 'two' });
    const v3 = await patch(t.editor, 'tasks', v2, { priority: 2, status: 'done' });
    const stale = await restore(t.editor, 'tasks', v1.id, 1, 2);
    expect(stale.statusCode).toBe(409);
    const body = stale.json() as { error: string; current: Obj; conflictingFields: string[] };
    expect(body.error).toBe('conflict');
    expect(body.current).toEqual(v3);
    expect([...body.conflictingFields].sort()).toEqual(['completedAt', 'priority', 'status']);
    expect((await call('GET', `/api/tasks/${v1.id}`, t.viewer)).json()).toEqual(v3);
    const high = await restore(t.editor, 'tasks', v1.id, 1, 4);
    expect([high.statusCode, high.json()]).toEqual([422, { error: 'invalid_request' }]);
    // an unknown version is 404 even with a stale baseVersion
    expect((await restore(t.editor, 'tasks', v1.id, 99, 1)).statusCode).toBe(404);
    // only a field the API does not expose changed since baseVersion: conflictingFields ['version']
    await q(`update tasks set labels = '{x}' where id = $1`, [v1.id]);
    const hidden = await restore(t.editor, 'tasks', v1.id, 1, 3);
    expect(hidden.statusCode).toBe(409);
    expect((hidden.json() as { conflictingFields: string[] }).conflictingFields).toEqual([
      'version',
    ]);

    // the snapshot's area is in the trash now: 409 parent_trashed
    const a = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
    const b = await create(t.editor, 'areas', { spaceId: t.space, title: 'B' });
    const d1 = await create(t.editor, 'documents', {
      spaceId: t.space,
      areaId: a.id,
      title: 'Doc',
    });
    const d2 = await patch(t.editor, 'documents', d1, { areaId: b.id, title: 'Doc 2' });
    expect((await call('DELETE', `/api/areas/${a.id}`, t.editor)).statusCode).toBe(204);
    const trashed = await restore(t.editor, 'documents', d1.id, 1, 2);
    expect([trashed.statusCode, trashed.json()]).toEqual([409, { error: 'parent_trashed' }]);
    expect((await call('POST', `/api/areas/${a.id}/restore`, t.editor)).statusCode).toBe(200);

    // document restore (metadata only): title and area; content, ydoc, plain_text and the
    // unversioned-content flag untouched
    await q(
      `update documents set content = $2, plain_text = 'kept', ydoc = '\\x0102' where id = $1`,
      [d1.id, JSON.stringify([{ type: 'paragraph', text: 'kept' }])],
    );
    const res = await restore(t.editor, 'documents', d1.id, 1, d2.version);
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ areaId: a.id, title: 'Doc', version: 3 });
    expect(json(res)).not.toHaveProperty('content');
    const { rows } = await q(
      `select content, plain_text, ydoc, has_unversioned_changes from documents where id = $1`,
      [d1.id],
    );
    expect(rows[0]).toEqual({
      content: [{ type: 'paragraph', text: 'kept' }],
      plain_text: 'kept',
      ydoc: Buffer.from([1, 2]),
      has_unversioned_changes: true,
    });
    // the metadata revision stores no content
    const revRows = await q(
      `select content, created_by, contributor_ids from revisions where entity_id = $1 and version = 3`,
      [d1.id],
    );
    expect(revRows.rows[0]).toEqual({
      content: null,
      created_by: t.editorId,
      contributor_ids: [t.editorId],
    });
    const detail = (
      await call('GET', `/api/documents/${d1.id}/revisions/3`, t.viewer)
    ).json() as Rev;
    expect(detail.kind).toBe('restore');
    expect(Object.keys(detail.snapshot!).sort()).toEqual(Object.keys(d1).sort());

    // an area restored under its own descendant: 422 cycle
    const x1 = await create(t.editor, 'areas', { spaceId: t.space, parentId: a.id, title: 'X' });
    const y = await create(t.editor, 'areas', { spaceId: t.space, parentId: a.id, title: 'Y' });
    const x2 = await patch(t.editor, 'areas', x1, { parentId: t.space });
    await patch(t.editor, 'areas', y, { parentId: x1.id });
    await patch(t.editor, 'areas', a, { parentId: y.id });
    const cycle = await restore(t.editor, 'areas', x1.id, 1, x2.version);
    expect([cycle.statusCode, cycle.json()]).toEqual([422, { error: 'cycle' }]);
  });

  it('GET /api/spaces/trash lists only trashed spaces I own', async () => {
    const t = await team('hs');
    const other = await mint('hs-other');
    const mine = await newSpace(t.owner, 'Mine old');
    const mine2 = await newSpace(t.owner, 'Mine new');
    await newSpace(t.owner, 'Mine live');
    const theirs = await newSpace(other, 'Theirs');
    const { token } = await invite(other, theirs, 'hs-owner@example.com', 'editor');
    expect((await call('POST', '/api/invites/accept', t.owner, { token })).statusCode).toBe(200);
    for (const [tok, id] of [
      [t.owner, mine],
      [t.owner, mine2],
      [other, theirs],
    ] as const) {
      expect((await call('DELETE', `/api/spaces/${id}`, tok)).statusCode).toBe(204);
    }
    const res = await call('GET', '/api/spaces/trash', t.owner);
    expect(res.statusCode).toBe(200);
    const list = (res.json() as { spaces: { id: string; name: string; deletedBy: string }[] })
      .spaces;
    expect(list.map((s) => [s.id, s.name, s.deletedBy])).toEqual([
      [mine2, 'Mine new', t.ownerId],
      [mine, 'Mine old', t.ownerId],
    ]);
    expect(
      ((await call('GET', '/api/spaces/trash', t.editor)).json() as { spaces: [] }).spaces,
    ).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/spaces/trash' })).statusCode).toBe(401);
  });
});
