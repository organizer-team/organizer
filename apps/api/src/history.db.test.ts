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
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('history.db.test.ts');
const DB_NAME = 'organizer_api_history_test';
const LOGIN = 'organizer_api_history_test_login';
const PASSWORD = 'organizer-api-history-test-login';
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

  const DAY = '2027-01-10T00:00';
  const HOUR = '2027-01-10T01:00';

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
  /** A folder (no folder routes yet: created through the database). */
  async function folder(space: string, title: string): Promise<string> {
    const { rows } = await q(`insert into folders (space_id, title) values ($1, $2) returning id`, [
      space,
      title,
    ]);
    return (rows[0] as { id: string }).id;
  }
  const restore = (t: string, path: string, id: string, version: number | string, base: number) =>
    call('POST', `/api/${path}/${id}/revisions/${version}/restore`, t, { baseVersion: base });

  it('lists, reads and restores revisions of documents, tasks and events', async () => {
    const t = await team('h');
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'D1' });
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T1', priority: 1 });
    const event = await create(t.editor, 'events', {
      spaceId: t.space,
      title: 'E1',
      timezone: 'Europe/Amsterdam',
      startLocal: DAY,
      endLocal: HOUR,
    });
    const cases = [
      ['documents', doc, { title: 'D2' }],
      ['tasks', task, { title: 'T2', status: 'done', priority: 3 }],
      // switching to all-day: v1's restore recomputes the derived instants (no extra version)
      [
        'events',
        event,
        { title: 'E2', allDay: true, startDate: '2027-01-10', endDate: '2027-01-11' },
      ],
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
      // read: the snapshot has the object's API shape (excluding live completion aggregates)
      const withoutCompletionAggs = (o: Obj) => {
        const copy = { ...o };
        delete copy.completionsCount;
        delete copy.lastCompletedAt;
        return copy;
      };
      const one = await call('GET', `/api/${path}/${v1.id}/revisions/1`, t.viewer);
      expect(one.statusCode).toBe(200);
      expect((one.json() as Rev).snapshot).toEqual(v1);
      expect(
        (await call('GET', `/api/${path}/${v1.id}/revisions/2`, t.viewer)).json(),
      ).toMatchObject({ version: 2, snapshot: withoutCompletionAggs(v2) });
      // the viewer cannot restore
      expect((await restore(t.viewer, path, v1.id, 1, 2)).statusCode).toBe(403);
      // restore v1 → v3 with v1's values; history grows, v1 and v2 unchanged
      const res = await restore(t.editor, path, v1.id, 1, 2);
      expect([path, res.statusCode]).toEqual([path, 200]);
      const v3 = json(res);
      const stable = (o: Obj) => ({
        ...withoutCompletionAggs(o),
        version: 0,
        updatedAt: '',
        updatedBy: null,
      });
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
    // the nested-area routes (and so a space through them) are gone
    expect((await call('GET', `/api/areas/${t.space}/revisions`, t.owner)).statusCode).toBe(404);
    expect((await restore(t.owner, 'areas', t.space, 1, 1)).statusCode).toBe(404);
    // trashed object, and an object under a trashed folder: 404
    const box = await folder(t.space, 'Box');
    const inner = await create(t.editor, 'documents', { spaceId: t.space, title: 'In' });
    await q(`update documents set home = 'resources', folder_id = $2 where id = $1`, [
      inner.id,
      box,
    ]);
    expect((await call('DELETE', `/api/tasks/${task.id}`, t.editor)).statusCode).toBe(204);
    await q(`update folders set deleted_at = now() where id = $1`, [box]);
    for (const [path, id, v] of [
      ['tasks', task.id, 6],
      ['documents', inner.id, 2],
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

    // the snapshot's folder is in the trash now: 409 parent_trashed (no move routes yet: the
    // document is moved through the database)
    const a = await folder(t.space, 'A');
    const b = await folder(t.space, 'B');
    const d0 = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'Doc',
      home: 'inbox',
    });
    await q(`update documents set home = 'resources', folder_id = $2 where id = $1`, [d0.id, a]);
    const d1 = json(await call('GET', `/api/documents/${d0.id}`, t.viewer));
    expect(d1).toMatchObject({ version: 2, home: 'resources', folderId: a });
    await q(`update documents set folder_id = $2 where id = $1`, [d0.id, b]);
    await call('PATCH', `/api/documents/${d0.id}`, t.editor, { baseVersion: 3, title: 'Doc 2' });
    const d2 = json(await call('GET', `/api/documents/${d0.id}`, t.viewer));
    expect(d2).toMatchObject({ version: 4, folderId: b, title: 'Doc 2' });
    await q(`update folders set deleted_at = now() where id = $1`, [a]);
    const trashed = await restore(t.editor, 'documents', d0.id, 2, 4);
    expect([trashed.statusCode, trashed.json()]).toEqual([409, { error: 'parent_trashed' }]);
    await q(`update folders set deleted_at = null where id = $1`, [a]);

    // document restore (metadata only): title, home and folder; content, ydoc, plain_text and the
    // unversioned-content flag untouched
    await q(
      `update documents set content = $2, plain_text = 'kept', ydoc = '\\x0102' where id = $1`,
      [d0.id, JSON.stringify([{ type: 'paragraph', text: 'kept' }])],
    );
    const res = await restore(t.editor, 'documents', d0.id, 2, d2.version);
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ home: 'resources', folderId: a, title: 'Doc', version: 5 });
    expect(json(res)).not.toHaveProperty('content');
    const { rows } = await q(
      `select content, plain_text, ydoc, has_unversioned_changes from documents where id = $1`,
      [d0.id],
    );
    expect(rows[0]).toEqual({
      content: [{ type: 'paragraph', text: 'kept' }],
      plain_text: 'kept',
      ydoc: Buffer.from([1, 2]),
      has_unversioned_changes: true,
    });
    // the metadata revision stores no content
    const revRows = await q(
      `select content, created_by, contributor_ids from revisions where entity_id = $1 and version = 5`,
      [d0.id],
    );
    expect(revRows.rows[0]).toEqual({
      content: null,
      created_by: t.editorId,
      contributor_ids: [t.editorId],
    });
    const detail = (
      await call('GET', `/api/documents/${d0.id}/revisions/5`, t.viewer)
    ).json() as Rev;
    expect(detail.kind).toBe('restore');
    expect(Object.keys(detail.snapshot!).sort()).toEqual(Object.keys(d0).sort());
    expect(detail.changedFields.sort()).toEqual(['folderId', 'title']);

    // back to the Inbox (version 1): no folder check, home and folder restored together
    const inbox = await restore(t.editor, 'documents', d0.id, 1, 5);
    expect(json(inbox)).toMatchObject({ home: 'inbox', folderId: null, version: 6 });
  });

  it('document content at a version (preview) and the manual mark', async () => {
    const t = await team('hc');
    const d = await create(t.editor, 'documents', { spaceId: t.space, title: 'Doc' });
    const url = (v: number | string) => `/api/documents/${d.id}/revisions/${v}/content`;
    // version 1 exists, never checkpointed: empty
    expect(json(await call('GET', url(1), t.viewer))).toEqual({ version: 1, content: [] });
    const store = (text: string) =>
      q(`select collab_store_document($1, '\\x01'::bytea, $2::jsonb, $3, now())`, [
        d.id,
        JSON.stringify([{ type: 'paragraph', content: text }]),
        text,
      ]);
    await store('one');
    await q(`select collab_create_checkpoint($1, $2, array[$2]::uuid[])`, [d.id, t.editorId]); // v2 manual
    await q(`update entities set title = 'Renamed' where id = $1`, [d.id]); // v3 metadata
    await store('two');
    await q(`select collab_create_checkpoint($1, null, array[$2]::uuid[])`, [d.id, t.editorId]); // v4 automatic
    const one = [{ type: 'paragraph', content: 'one' }];
    expect(json(await call('GET', url(2), t.viewer))).toEqual({ version: 2, content: one });
    expect(json(await call('GET', url(3), t.viewer))).toEqual({ version: 3, content: one });
    expect(json(await call('GET', url(4), t.viewer))).toEqual({
      version: 4,
      content: [{ type: 'paragraph', content: 'two' }],
    });
    expect((await call('GET', url(6), t.viewer)).statusCode).toBe(404);
    expect((await call('GET', url('x'), t.viewer)).statusCode).toBe(400);
    const outsider = await mint('hc-outsider');
    expect((await call('GET', url(2), outsider)).statusCode).toBe(404);
    // a collab content restore (with an initiator: source 'manual', restored_from 2) is not marked
    await store('one');
    await q(`select collab_create_checkpoint($1, $2, array[$2]::uuid[], 2)`, [d.id, t.editorId]); // v5
    // the list marks only the manual checkpoint
    const list = json(
      await call('GET', `/api/documents/${d.id}/revisions`, t.viewer),
    ) as unknown as {
      items: { version: number; kind: string; manual?: true }[];
    };
    expect(list.items.map((r) => [r.version, r.kind, r.manual ?? false])).toEqual([
      [5, 'restore', false],
      [4, 'checkpoint', false],
      [3, 'edit', false],
      [2, 'checkpoint', true],
      [1, 'edit', false],
    ]);
    // a trashed document: 404
    expect((await call('DELETE', `/api/documents/${d.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('GET', url(2), t.viewer)).statusCode).toBe(404);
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
