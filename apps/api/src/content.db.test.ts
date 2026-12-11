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
const DB_NAME = 'organizer_api_content_test';
const LOGIN = 'organizer_api_content_test_login';
const PASSWORD = 'organizer-api-content-test-login';
const ISS = 'https://auth.example.test/realms/test';
const WEB = 'https://web.example.test';

if (!adminUrl) {
  console.log('content.db.test.ts skipped: DB_TEST_ADMIN_URL is not set (see db/README.md).');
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

describe.skipIf(!adminUrl)('content: areas, documents, tasks, events (real database)', () => {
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

  interface Obj {
    id: string;
    spaceId: string;
    version: number;
    title: string;
    position: string;
    [k: string]: unknown;
  }
  const json = (res: { json: () => unknown }) => res.json() as Obj;
  const items = async (t: string, url: string) =>
    ((await call('GET', url, t)).json() as { items: Obj[] }).items;

  async function create(t: string, path: string, body: object): Promise<Obj> {
    const res = await call('POST', `/api/${path}`, t, body);
    expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
    return json(res);
  }

  const range = (from: string, to: string) =>
    `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const DAY = '2027-01-10T00:00:00.000Z';
  const EVENTS_Q = range('2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z');

  it('CRUD for areas, documents, tasks and events with the common fields', async () => {
    const t = await team('crud');
    expect((await spaces(t.owner)).map((s) => s.id)).toContain(t.space);
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'Work' });
    expect(area).toMatchObject({
      spaceId: t.space,
      parentId: t.space,
      title: 'Work',
      position: 'a0',
      version: 1,
      createdBy: t.editorId,
      updatedBy: t.editorId,
    });
    const sub = await create(t.editor, 'areas', {
      spaceId: t.space,
      parentId: area.id,
      title: 'Sub',
    });
    expect(sub.parentId).toBe(area.id);
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: '' });
    expect(doc).toMatchObject({ areaId: t.space, title: '', version: 1 });
    expect(doc).not.toHaveProperty('content');
    const task = await create(t.editor, 'tasks', {
      spaceId: t.space,
      areaId: area.id,
      title: 'Do it',
      dueAt: DAY,
      priority: 2,
    });
    expect(task).toMatchObject({
      status: 'todo',
      done: false,
      completedAt: null,
      dueAt: DAY,
      priority: 2,
      description: [],
    });
    const event = await create(t.editor, 'events', {
      spaceId: t.space,
      title: 'Meet',
      startsAt: DAY,
      endsAt: '2027-01-10T01:00:00.000Z',
      timezone: 'Europe/Berlin',
    });
    expect(event).toMatchObject({ startsAt: DAY, allDay: false, timezone: 'Europe/Berlin' });

    // GET by id (viewer reads)
    for (const [path, obj] of [
      ['areas', area],
      ['documents', doc],
      ['tasks', task],
      ['events', event],
    ] as const) {
      const res = await call('GET', `/api/${path}/${obj.id}`, t.viewer);
      expect([path, res.statusCode, res.json()]).toEqual([path, 200, obj]);
    }
    // lists
    expect((await items(t.viewer, `/api/spaces/${t.space}/areas`)).map((a) => a.id).sort()).toEqual(
      [area.id, sub.id].sort(),
    );
    expect((await items(t.viewer, `/api/spaces/${t.space}/documents`)).map((d) => d.id)).toEqual([
      doc.id,
    ]);
    expect(
      (await items(t.viewer, `/api/spaces/${t.space}/tasks?areaId=${area.id}`)).map((x) => x.id),
    ).toEqual([task.id]);
    expect((await items(t.viewer, `/api/spaces/${t.space}/events?${EVENTS_Q}`))[0]).toEqual(event);

    // PATCH
    let res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
      baseVersion: 1,
      status: 'done',
      description: [{ type: 'paragraph' }],
    });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ version: 2, status: 'done', done: true });
    expect(json(res).completedAt).not.toBeNull();
    res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
      baseVersion: 2,
      status: 'todo',
    });
    expect(json(res)).toMatchObject({ version: 3, done: false, completedAt: null });
    expect(
      (await items(t.viewer, `/api/spaces/${t.space}/tasks?done=false`)).map((x) => x.id),
    ).toEqual([task.id]);
    expect(await items(t.viewer, `/api/spaces/${t.space}/tasks?done=true`)).toEqual([]);
    expect(
      await items(t.viewer, `/api/spaces/${t.space}/tasks?dueBefore=2027-01-01T00:00:00Z`),
    ).toEqual([]);
    expect(
      (await items(t.viewer, `/api/spaces/${t.space}/tasks?dueAfter=2027-01-01T00:00:00Z`)).length,
    ).toBe(1);

    res = await call('PATCH', `/api/documents/${doc.id}`, t.editor, {
      baseVersion: 1,
      title: 'Notes',
      areaId: area.id,
    });
    expect(json(res)).toMatchObject({ version: 2, title: 'Notes', areaId: area.id });
    res = await call('PATCH', `/api/events/${event.id}`, t.editor, {
      baseVersion: 1,
      endsAt: '2027-01-09T00:00:00Z',
    });
    expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
    res = await call('PATCH', `/api/events/${event.id}`, t.editor, {
      baseVersion: 1,
      location: 'Room 1',
      allDay: true,
    });
    expect(json(res)).toMatchObject({ version: 2, location: 'Room 1', allDay: true });
    res = await call('PATCH', `/api/areas/${sub.id}`, t.editor, { baseVersion: 1, title: 'Sub 2' });
    expect(json(res)).toMatchObject({ version: 2, title: 'Sub 2' });
    // baseVersion above the current version
    res = await call('PATCH', `/api/areas/${sub.id}`, t.editor, { baseVersion: 9, title: 'x' });
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'invalid_request' }]);
    // the space itself is not reachable through /api/areas
    res = await call('GET', `/api/areas/${t.space}`, t.owner);
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
  });

  it('validation: bodies, positions, cursors, event ranges', async () => {
    const t = await team('val');
    for (const res of [
      await call('POST', '/api/tasks', t.editor, { spaceId: t.space, title: '' }),
      await call('POST', '/api/tasks', t.editor, { spaceId: t.space, title: 'x', bogus: 1 }),
      await call('POST', '/api/events', t.editor, {
        spaceId: t.space,
        title: 'x',
        startsAt: DAY,
        endsAt: '2027-01-09T00:00:00Z',
      }),
      await call('GET', `/api/spaces/${t.space}/tasks?cursor=@@@`, t.editor),
      await call(
        'GET',
        `/api/spaces/${t.space}/tasks?cursor=${Buffer.from('[1]').toString('base64url')}`,
        t.editor,
      ),
      await call('GET', `/api/spaces/${t.space}/tasks?limit=101`, t.editor),
      await call('GET', `/api/spaces/${t.space}/events`, t.editor),
      await call('GET', `/api/spaces/${t.space}/events?${range(DAY, DAY)}`, t.editor),
      await call(
        'GET',
        `/api/spaces/${t.space}/events?${range('2027-01-01T00:00:00Z', '2028-02-01T00:00:00Z')}`,
        t.editor,
      ),
      await call('GET', '/api/tasks/not-a-uuid', t.editor),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
    }
    for (const res of [
      await call('POST', '/api/tasks', t.editor, { spaceId: t.space, title: 'x', position: 'a00' }),
      await call('POST', '/api/areas', t.editor, { spaceId: t.space, title: 'x', position: '!' }),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_position' }]);
    }
  });

  it('viewer gets 403 on writes; a non-member gets 404', async () => {
    const t = await team('perm');
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
    for (const res of [
      await call('POST', '/api/tasks', t.viewer, { spaceId: t.space, title: 'v' }),
      await call('POST', '/api/areas', t.viewer, { spaceId: t.space, title: 'v' }),
      await call('POST', '/api/documents', t.viewer, { spaceId: t.space, title: 'v' }),
      await call('POST', '/api/events', t.viewer, {
        spaceId: t.space,
        title: 'v',
        startsAt: DAY,
        endsAt: DAY,
      }),
      await call('PATCH', `/api/tasks/${task.id}`, t.viewer, { baseVersion: 1, title: 'v' }),
      await call('PATCH', `/api/areas/${area.id}`, t.viewer, { baseVersion: 1, title: 'v' }),
      await call('DELETE', `/api/tasks/${task.id}`, t.viewer),
      await call('GET', `/api/spaces/${t.space}/trash`, t.viewer),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'forbidden' }]);
    }
    // restore: the viewer sees the trashed task through RLS but may not restore it
    expect((await call('DELETE', `/api/tasks/${task.id}`, t.editor)).statusCode).toBe(204);
    let r = await call('POST', `/api/tasks/${task.id}/restore`, t.viewer);
    expect([r.statusCode, r.json()]).toEqual([403, { error: 'forbidden' }]);
    r = await call('POST', `/api/tasks/${task.id}/restore`, t.editor);
    expect(r.statusCode).toBe(200);
    const stranger = await mint('perm-stranger');
    for (const res of [
      await call('GET', `/api/tasks/${task.id}`, stranger),
      await call('PATCH', `/api/tasks/${task.id}`, stranger, { baseVersion: 1, title: 'x' }),
      await call('DELETE', `/api/tasks/${task.id}`, stranger),
      await call('POST', `/api/tasks/${task.id}/restore`, stranger),
      await call('GET', `/api/areas/${area.id}`, stranger),
      await call('GET', `/api/spaces/${t.space}/tasks`, stranger),
      await call('GET', `/api/spaces/${t.space}/areas`, stranger),
      await call('POST', '/api/tasks', stranger, { spaceId: t.space, title: 'x' }),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    }
    // nothing changed by the viewer (version 3 = delete + restore by the editor)
    expect(json(await call('GET', `/api/tasks/${task.id}`, t.viewer)).version).toBe(3);
  });

  it('two edits from the same baseVersion: different fields merge, same field is a 409', async () => {
    const t = await team('conf');
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Old', priority: 0 });
    let res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
      baseVersion: 1,
      title: 'Title A',
    });
    expect(json(res)).toMatchObject({ version: 2, title: 'Title A' });
    res = await call('PATCH', `/api/tasks/${task.id}`, t.owner, { baseVersion: 1, priority: 3 });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ version: 3, title: 'Title A', priority: 3 });

    // same field from the same base: 409 with the current object; nothing changes
    res = await call('PATCH', `/api/tasks/${task.id}`, t.owner, {
      baseVersion: 1,
      title: 'Title B',
      dueAt: DAY,
    });
    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: string; current: Obj; conflictingFields: string[] };
    expect(body.error).toBe('conflict');
    expect(body.conflictingFields).toEqual(['title']);
    expect(body.current).toMatchObject({ id: task.id, version: 3, title: 'Title A' });
    const now = json(await call('GET', `/api/tasks/${task.id}`, t.viewer));
    expect(now).toMatchObject({ version: 3, title: 'Title A', dueAt: null });

    // a stale field that already holds the requested value is no conflict
    res = await call('PATCH', `/api/tasks/${task.id}`, t.owner, {
      baseVersion: 1,
      title: 'Title A',
      dueAt: DAY,
    });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ version: 4, title: 'Title A', dueAt: DAY });
    await q('update tasks set due_at = null where id = $1', [task.id]);
    expect(json(await call('GET', `/api/tasks/${task.id}`, t.viewer)).version).toBe(5);
    await q(`update tasks set title = 'Title A' where id = $1`, [task.id]);

    // concurrent: both start from version 3 at the same time, different fields
    const [a, b] = await Promise.all([
      call('PATCH', `/api/tasks/${task.id}`, t.editor, { baseVersion: 3, title: 'C' }),
      call('PATCH', `/api/tasks/${task.id}`, t.owner, { baseVersion: 3, priority: 1 }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(json(await call('GET', `/api/tasks/${task.id}`, t.viewer))).toMatchObject({
      version: 7,
      title: 'C',
      priority: 1,
    });
    // concurrent, same field: exactly one wins
    const [c, d] = await Promise.all([
      call('PATCH', `/api/tasks/${task.id}`, t.editor, { baseVersion: 7, title: 'D1' }),
      call('PATCH', `/api/tasks/${task.id}`, t.owner, { baseVersion: 7, title: 'D2' }),
    ]);
    expect([c.statusCode, d.statusCode].sort()).toEqual([200, 409]);
  });

  it('delete and restore; trashed objects are 404 and missing from lists; trash list', async () => {
    const t = await team('del');
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
    const sub = await create(t.editor, 'areas', {
      spaceId: t.space,
      parentId: area.id,
      title: 'Sub',
    });
    const inArea = await create(t.editor, 'tasks', {
      spaceId: t.space,
      areaId: sub.id,
      title: 'In sub',
    });
    const doc = await create(t.editor, 'documents', {
      spaceId: t.space,
      areaId: area.id,
      title: 'Doc',
    });
    const ev = await create(t.editor, 'events', {
      spaceId: t.space,
      areaId: area.id,
      title: 'Ev',
      startsAt: DAY,
      endsAt: DAY,
    });
    const loose = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Loose' });

    // delete a task, restore it
    expect((await call('DELETE', `/api/tasks/${loose.id}`, t.editor)).statusCode).toBe(204);
    for (const res of [
      await call('GET', `/api/tasks/${loose.id}`, t.editor),
      await call('PATCH', `/api/tasks/${loose.id}`, t.editor, { baseVersion: 2, title: 'x' }),
      await call('DELETE', `/api/tasks/${loose.id}`, t.editor),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    }
    expect((await items(t.editor, `/api/spaces/${t.space}/tasks`)).map((x) => x.id)).toEqual([
      inArea.id,
    ]);
    let res = await call('GET', `/api/spaces/${t.space}/trash`, t.editor);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: unknown[] }).items).toEqual([
      {
        type: 'task',
        id: loose.id,
        title: 'Loose',
        deletedAt: expect.any(String),
        deletedBy: t.editorId,
      },
    ]);
    res = await call('POST', `/api/tasks/${loose.id}/restore`, t.editor);
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ id: loose.id, version: 3 });
    res = await call('POST', `/api/tasks/${loose.id}/restore`, t.editor);
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);

    // trashing an area hides its sub-areas and their content (not marked) until it is restored
    expect((await call('DELETE', `/api/areas/${area.id}`, t.editor)).statusCode).toBe(204);
    expect((await items(t.editor, `/api/spaces/${t.space}/tasks`)).map((x) => x.id)).toEqual([
      loose.id,
    ]);
    expect(await items(t.editor, `/api/spaces/${t.space}/areas`)).toEqual([]);
    expect(await items(t.editor, `/api/spaces/${t.space}/documents`)).toEqual([]);
    expect(await items(t.editor, `/api/spaces/${t.space}/events?${EVENTS_Q}`)).toEqual([]);
    for (const url of [
      `/api/tasks/${inArea.id}`,
      `/api/areas/${sub.id}`,
      `/api/documents/${doc.id}`,
      `/api/events/${ev.id}`,
    ]) {
      const r = await call('GET', url, t.editor);
      expect([url, r.statusCode]).toEqual([url, 404]);
    }
    // a task under the trashed area cannot be restored or moved there
    await q('update tasks set deleted_at = now() where id = $1', [inArea.id]);
    res = await call('POST', `/api/tasks/${inArea.id}/restore`, t.editor);
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'parent_trashed' }]);
    res = await call('POST', '/api/tasks', t.editor, {
      spaceId: t.space,
      areaId: area.id,
      title: 'x',
    });
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'parent_trashed' }]);
    await q('update tasks set deleted_at = null where id = $1', [inArea.id]);

    res = await call('POST', `/api/areas/${area.id}/restore`, t.editor);
    expect(res.statusCode).toBe(200);
    expect((await items(t.editor, `/api/spaces/${t.space}/tasks`)).map((x) => x.id).sort()).toEqual(
      [inArea.id, loose.id].sort(),
    );
    expect((await call('GET', `/api/events/${ev.id}`, t.editor)).statusCode).toBe(200);
  });

  it('trash list: owner and editor read it, newest first, paginated across pages', async () => {
    const t = await team('trashlist');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const x = await create(t.editor, 'tasks', { spaceId: t.space, title: `T${i}` });
      expect((await call('DELETE', `/api/tasks/${x.id}`, t.editor)).statusCode).toBe(204);
      ids.push(x.id);
    }
    const all = await items(t.owner, `/api/spaces/${t.space}/trash`);
    expect(all.map((x) => x.id)).toEqual([...ids].reverse());
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/api/spaces/${t.space}/trash?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const body = (await call('GET', url, t.editor)).json() as {
        items: Obj[];
        nextCursor: string | null;
      };
      seen.push(...body.items.map((x) => x.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.map((x) => x.id));
  });

  it('DELETE of the personal space: 422 personal_space, nothing trashed', async () => {
    const tok = await mint('personal-del');
    const { personalSpaceId } = await me(tok);
    const res = await call('DELETE', `/api/spaces/${personalSpaceId}`, tok);
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'personal_space' }]);
    expect((await spaces(tok)).map((s) => s.id)).toContain(personalSpaceId);
  });

  it('a trashed space hides its content; only the owner restores it', async () => {
    const t = await team('sptrash');
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
    expect((await call('DELETE', `/api/spaces/${t.space}`, t.editor)).statusCode).toBe(403);
    expect((await call('DELETE', `/api/spaces/${t.space}`, t.owner)).statusCode).toBe(204);
    for (const res of [
      await call('GET', `/api/tasks/${task.id}`, t.owner),
      await call('GET', `/api/spaces/${t.space}/tasks`, t.owner),
      await call('GET', `/api/spaces/${t.space}/trash`, t.owner),
      await call('POST', '/api/tasks', t.owner, { spaceId: t.space, title: 'x' }),
      await call('DELETE', `/api/tasks/${task.id}`, t.owner),
    ]) {
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    }
    expect((await call('POST', `/api/spaces/${t.space}/restore`, t.editor)).statusCode).toBe(403);
    expect((await call('POST', `/api/spaces/${t.space}/restore`, t.owner)).statusCode).toBe(200);
    expect((await call('GET', `/api/tasks/${task.id}`, t.viewer)).statusCode).toBe(200);
  });

  it('area moves: same space only, no cycles, appended at the end of the new parent', async () => {
    const t = await team('move');
    const other = await newSpace(t.owner, 'Other');
    const otherArea = await create(t.owner, 'areas', { spaceId: other, title: 'O' });
    const a = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
    const b = await create(t.editor, 'areas', { spaceId: t.space, parentId: a.id, title: 'B' });
    const c = await create(t.editor, 'areas', { spaceId: t.space, title: 'C' });
    expect([a.position, c.position]).toEqual(['a0', 'a1']);
    let res = await call('PATCH', `/api/areas/${a.id}`, t.editor, {
      baseVersion: 1,
      parentId: b.id,
    });
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'cycle' }]);
    res = await call('PATCH', `/api/areas/${a.id}`, t.editor, { baseVersion: 1, parentId: a.id });
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'cycle' }]);
    for (const parentId of [otherArea.id, other]) {
      res = await call('PATCH', `/api/areas/${b.id}`, t.owner, { baseVersion: 1, parentId });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'cross_space' }]);
    }
    res = await call(
      'PATCH',
      `/api/tasks/${(await create(t.editor, 'tasks', { spaceId: t.space, title: 'x' })).id}`,
      t.owner,
      {
        baseVersion: 1,
        areaId: otherArea.id,
      },
    );
    expect([res.statusCode, res.json()]).toEqual([422, { error: 'cross_space' }]);
    res = await call('PATCH', `/api/areas/${c.id}`, t.editor, { baseVersion: 1, parentId: a.id });
    expect(json(res)).toMatchObject({ parentId: a.id, position: 'a1' });
    const list = await items(t.editor, `/api/spaces/${t.space}/areas`);
    expect(list.filter((x) => x.parentId === a.id).map((x) => x.id)).toEqual([b.id, c.id]);
  });

  it('task order: inserting between two tasks with a client position', async () => {
    const t = await team('order');
    const first = await create(t.editor, 'tasks', { spaceId: t.space, title: '1' });
    const second = await create(t.editor, 'tasks', { spaceId: t.space, title: '2' });
    expect([first.position, second.position]).toEqual(['a0', 'a1']);
    const { generateKeyBetween } = await import('fractional-indexing');
    const between = generateKeyBetween(first.position, second.position);
    const mid = await create(t.editor, 'tasks', {
      spaceId: t.space,
      title: '1.5',
      position: between,
    });
    const last = await create(t.editor, 'tasks', { spaceId: t.space, title: '3' });
    expect(last.position).toBe('a2');
    expect((await items(t.viewer, `/api/spaces/${t.space}/tasks`)).map((x) => x.title)).toEqual([
      '1',
      '1.5',
      '2',
      '3',
    ]);
    // move the last one to the front
    const front = generateKeyBetween(null, first.position);
    const res = await call('PATCH', `/api/tasks/${last.id}`, t.editor, {
      baseVersion: 1,
      position: front,
    });
    expect(json(res).position).toBe(front);
    expect((await items(t.viewer, `/api/spaces/${t.space}/tasks`)).map((x) => x.id)).toEqual([
      last.id,
      first.id,
      mid.id,
      second.id,
    ]);
  });

  it('pagination returns every item exactly once (250 tasks, limit 100)', async () => {
    const t = await team('page');
    // bulk insert through the database (as the editor's space content), positions with ties
    const { generateNKeysBetween } = await import('fractional-indexing');
    const keys = generateNKeysBetween(null, null, 250).map((k, i, all) =>
      i % 3 === 0 ? all[0]! : k,
    );
    await q(
      `insert into tasks (space_id, area_id, title, position, created_by)
       select $1, $1, 'T' || u.i, u.k, $2 from unnest($3::text[]) with ordinality as u(k, i)`,
      [t.space, t.editorId, keys],
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string = `/api/spaces/${t.space}/tasks?limit=100${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await call('GET', url, t.viewer);
      expect(res.statusCode).toBe(200);
      const body = res.json() as { items: Obj[]; nextCursor: string | null };
      seen.push(...body.items.map((x) => x.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(250);
    expect(new Set(seen).size).toBe(250);
    // default limit 100
    const res = await call('GET', `/api/spaces/${t.space}/tasks`, t.viewer);
    expect((res.json() as { items: unknown[] }).items).toHaveLength(100);
  });

  it('events: range filter returns overlapping events, ordered by start, paginated', async () => {
    const t = await team('ev');
    const mk = (title: string, startsAt: string, endsAt: string) =>
      create(t.editor, 'events', { spaceId: t.space, title, startsAt, endsAt });
    await mk('before', '2027-03-01T08:00:00Z', '2027-03-01T09:00:00Z');
    await mk('overlaps start', '2027-03-01T23:00:00Z', '2027-03-02T01:00:00Z');
    await mk('inside', '2027-03-02T10:00:00Z', '2027-03-02T11:00:00Z');
    await mk('point at from', '2027-03-02T00:00:00Z', '2027-03-02T00:00:00Z');
    await mk('spans', '2027-03-01T00:00:00Z', '2027-03-05T00:00:00Z');
    await mk('at to', '2027-03-03T00:00:00Z', '2027-03-03T02:00:00Z');
    await mk('ends at from', '2027-03-01T22:00:00Z', '2027-03-02T00:00:00Z');
    const q2 = range('2027-03-02T00:00:00Z', '2027-03-03T00:00:00Z');
    const all = await items(t.viewer, `/api/spaces/${t.space}/events?${q2}`);
    expect(all.map((e) => e.title)).toEqual(['spans', 'overlaps start', 'point at from', 'inside']);
    const p1 = (
      await call('GET', `/api/spaces/${t.space}/events?${q2}&limit=3`, t.viewer)
    ).json() as {
      items: Obj[];
      nextCursor: string;
    };
    const p2 = (
      await call(
        'GET',
        `/api/spaces/${t.space}/events?${q2}&limit=3&cursor=${p1.nextCursor}`,
        t.viewer,
      )
    ).json() as { items: Obj[]; nextCursor: string | null };
    expect([...p1.items, ...p2.items].map((e) => e.title)).toEqual(all.map((e) => e.title));
    expect(p2.nextCursor).toBeNull();
  });
});
