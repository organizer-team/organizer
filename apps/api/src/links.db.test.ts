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
const adminUrl = dbTestAdminUrl('links.db.test.ts');
const DB_NAME = 'organizer_api_links_test';
const LOGIN = 'organizer_api_links_test_login';
const PASSWORD = 'organizer-api-links-test-login';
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

describe.skipIf(!adminUrl)('links: routes, link_log, history, undo, lists (real database)', () => {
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

  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  const err = (res: { statusCode: number; json: () => unknown }) => [res.statusCode, res.json()];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function allPages(t: string, url: string, limit: number): Promise<Obj[]> {
    const out: Obj[] = [];
    let cursor: string | null = null;
    do {
      const sep = url.includes('?') ? '&' : '?';
      const res = await call(
        'GET',
        `${url}${sep}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`,
        t,
      );
      expect(res.statusCode).toBe(200);
      const p = res.json() as { items: Obj[]; nextCursor: string | null };
      out.push(...p.items);
      cursor = p.nextCursor;
    } while (cursor !== null);
    return out;
  }

  interface LinkJson {
    id: string;
    spaceId: string;
    from: { type: string; id: string };
    to: { type: string; id: string };
    position: string;
    toPosition?: string;
  }
  interface Entry {
    kind: string;
    version?: number;
    op?: string;
    target?: { type: string; id: string };
    authorIds: string[];
    logId?: number;
  }

  const link = async (t: string, from: object, to: object, extra: object = {}) => {
    const res = await call('POST', '/api/links', t, { from, to, ...extra });
    expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
    return res.json() as LinkJson;
  };
  const P = (id: string) => ({ type: 'project', id });
  const A = (id: string) => ({ type: 'area', id });
  const F = (id: string) => ({ type: 'folder', id });
  const T = (id: string) => ({ type: 'task', id });
  const D = (id: string) => ({ type: 'document', id });
  const E = (id: string) => ({ type: 'event', id });
  const logCount = async () => Number((await q('select count(*) as n from link_log')).rows[0].n);
  const history = (t: string, path: string, id: string) =>
    allPages(t, `/api/${path}/${id}/revisions`, 100) as unknown as Promise<Entry[]>;

  /**
   * A team with a project, two areas, two folders, a task in Tasks, an Inbox document, an event in the
   * Calendar, a document at the Resources root and one in G (folders link documents only, 0008).
   */
  async function world(prefix: string) {
    const t = await team(prefix);
    const s = t.space;
    const project = await create(t.editor, 'projects', { spaceId: s, title: 'P' });
    const a1 = await create(t.editor, 'areas', { spaceId: s, title: 'A1' });
    const a2 = await create(t.editor, 'areas', { spaceId: s, title: 'A2' });
    const f = await create(t.editor, 'folders', { spaceId: s, title: 'F' });
    const g = await create(t.editor, 'folders', { spaceId: s, title: 'G' });
    const task = await create(t.editor, 'tasks', { spaceId: s, title: 'T' });
    const doc = await create(t.editor, 'documents', { spaceId: s, title: 'D', home: 'inbox' });
    const event = await create(t.editor, 'events', {
      spaceId: s,
      title: 'E',
      timezone: 'UTC',
      startLocal: '2027-01-10T00:00',
      endLocal: '2027-01-10T01:00',
    });
    const rdoc = await create(t.editor, 'documents', { spaceId: s, title: 'R' });
    const gdoc = await create(t.editor, 'documents', { spaceId: s, title: 'GD', folderId: g.id });
    return { ...t, project, a1, a2, f, g, task, doc, event, rdoc, gdoc };
  }

  it('POST /api/links: pairs, positions (both sides, folder order) and every error', async () => {
    const w = await world('add');
    const pa1 = await link(w.editor, P(w.project.id), A(w.a1.id));
    expect(pa1).toEqual({
      id: expect.any(String),
      spaceId: w.space,
      from: P(w.project.id),
      to: A(w.a1.id),
      position: 'a0',
      toPosition: 'a0',
    });
    const pa2 = await link(w.editor, P(w.project.id), A(w.a2.id));
    expect([pa2.position, pa2.toPosition]).toEqual(['a1', 'a0']);
    const pt = await link(w.editor, P(w.project.id), T(w.task.id));
    expect(pt.position).toBe('a0');
    expect(pt).not.toHaveProperty('toPosition');
    expect((await link(w.editor, P(w.project.id), D(w.doc.id), { position: 'a5' })).position).toBe(
      'a5',
    );
    expect((await link(w.owner, A(w.a1.id), E(w.event.id))).position).toBe('a0');
    // folder link: appended in the folder's shared order; a new item of the folder comes after it
    const ft = await link(w.editor, F(w.f.id), D(w.rdoc.id));
    expect(ft.position).toBe('a0');
    const inF = await create(w.editor, 'documents', {
      spaceId: w.space,
      title: 'In F',
      folderId: w.f.id,
    });
    expect(inF.position).toBe('a1');
    expect((await link(w.editor, F(w.f.id), D(w.gdoc.id))).position).toBe('a2');

    const other = await newSpace(w.editor, 'Other');
    const foreign = await create(w.editor, 'projects', { spaceId: other, title: 'X' });
    const gone = await create(w.editor, 'tasks', { spaceId: w.space, title: 'Gone' });
    await call('DELETE', `/api/tasks/${gone.id}`, w.editor);
    const stranger = await mint('add-stranger');
    const cases: [string, object, unknown[]][] = [
      ['area → area', { from: A(w.a1.id), to: A(w.a2.id) }, [400, { error: 'invalid_request' }]],
      ['folder → area', { from: F(w.f.id), to: A(w.a2.id) }, [400, { error: 'invalid_request' }]],
      [
        'task → task',
        { from: T(w.task.id), to: T(w.task.id) },
        [400, { error: 'invalid_request' }],
      ],
      [
        'bad position',
        { from: A(w.a2.id), to: T(w.task.id), position: 'a10' },
        [400, { error: 'invalid_position' }],
      ],
      [
        'folder → Inbox item',
        { from: F(w.f.id), to: D(w.doc.id) },
        [422, { error: 'invalid_request' }],
      ],
      [
        'folder → its own item',
        { from: F(w.g.id), to: D(w.gdoc.id) },
        [422, { error: 'invalid_request' }],
      ],
      ['folder → task', { from: F(w.f.id), to: T(w.task.id) }, [422, { error: 'invalid_request' }]],
      [
        'folder → event',
        { from: F(w.f.id), to: E(w.event.id) },
        [422, { error: 'invalid_request' }],
      ],
      [
        'duplicate project ↔ area',
        { from: P(w.project.id), to: A(w.a1.id) },
        [409, { error: 'already_linked' }],
      ],
      [
        'duplicate item link',
        { from: P(w.project.id), to: T(w.task.id) },
        [409, { error: 'already_linked' }],
      ],
      [
        'unknown end',
        { from: P(crypto.randomUUID()), to: T(w.task.id) },
        [404, { error: 'not_found' }],
      ],
      ['trashed end', { from: P(w.project.id), to: T(gone.id) }, [404, { error: 'not_found' }]],
      ['cross space', { from: P(foreign.id), to: T(w.task.id) }, [422, { error: 'cross_space' }]],
    ];
    for (const [name, body, expected] of cases) {
      const res = await call('POST', '/api/links', w.editor, body);
      expect([name, ...err(res)]).toEqual([name, ...expected]);
    }
    let res = await call('POST', '/api/links', w.viewer, { from: A(w.a2.id), to: T(w.task.id) });
    expect(err(res)).toEqual([403, { error: 'forbidden' }]);
    res = await call('POST', '/api/links', stranger, { from: A(w.a2.id), to: T(w.task.id) });
    expect(err(res)).toEqual([404, { error: 'not_found' }]);
    const { rows } = await q('select created_by from item_links where id = $1', [ft.id]);
    expect(rows[0].created_by).toBe(w.editorId);
  });

  it('a link add or remove moves activityAt of projects and areas, not their version', async () => {
    const w = await world('activity');
    const getObj = async (path: string, id: string) =>
      json(await call('GET', `/api/${path}/${id}`, w.editor));
    const p0 = await getObj('projects', w.project.id);
    const a0 = await getObj('areas', w.a1.id);
    expect(typeof p0.activityAt).toBe('string');
    expect(typeof a0.activityAt).toBe('string');
    await sleep(5);
    const pa = await link(w.editor, P(w.project.id), A(w.a1.id));
    const p1 = await getObj('projects', w.project.id);
    const a1 = await getObj('areas', w.a1.id);
    expect(Date.parse(p1.activityAt as string)).toBeGreaterThan(
      Date.parse(p0.activityAt as string),
    );
    expect(Date.parse(a1.activityAt as string)).toBeGreaterThan(
      Date.parse(a0.activityAt as string),
    );
    expect([p1.version, p1.updatedAt, a1.version]).toEqual([p0.version, p0.updatedAt, a0.version]);
    // a rename with the old baseVersion still succeeds (no 409)
    let res = await call('PATCH', `/api/projects/${w.project.id}`, w.editor, {
      baseVersion: p0.version,
      title: 'P renamed',
    });
    expect(res.statusCode).toBe(200);
    const p2 = json(res);
    await sleep(5);
    // a change of a linked task does not move it; removing the link does
    const at = await link(w.editor, A(w.a1.id), T(w.task.id));
    const a2 = await getObj('areas', w.a1.id);
    res = await call('PATCH', `/api/tasks/${w.task.id}`, w.editor, {
      baseVersion: w.task.version,
      title: 'T2',
    });
    expect(res.statusCode).toBe(200);
    expect((await getObj('areas', w.a1.id)).activityAt).toBe(a2.activityAt);
    await sleep(5);
    expect((await call('DELETE', `/api/links/${at.id}`, w.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/links/${pa.id}`, w.editor)).statusCode).toBe(204);
    const a3 = await getObj('areas', w.a1.id);
    const p3 = await getObj('projects', w.project.id);
    expect(Date.parse(a3.activityAt as string)).toBeGreaterThan(
      Date.parse(a2.activityAt as string),
    );
    expect(Date.parse(p3.activityAt as string)).toBeGreaterThan(
      Date.parse(p2.activityAt as string),
    );
    expect([p3.version, a3.version]).toEqual([p2.version, a0.version]);
  });

  it('PATCH and DELETE /api/links/:id', async () => {
    const w = await world('edit');
    const stranger = await mint('edit-stranger');
    const pa = await link(w.editor, P(w.project.id), A(w.a1.id));
    const pt = await link(w.editor, P(w.project.id), T(w.task.id));
    const before = await logCount();
    let res = await call('PATCH', `/api/links/${pa.id}`, w.editor, {
      side: 'area',
      position: 'a3',
    });
    expect([res.statusCode, res.json()]).toEqual([200, { ...pa, toPosition: 'a3' }]);
    res = await call('PATCH', `/api/links/${pa.id}`, w.owner, { side: 'project', position: 'a7' });
    expect((res.json() as LinkJson).position).toBe('a7');
    res = await call('PATCH', `/api/links/${pt.id}`, w.editor, { position: 'a9' });
    expect([res.statusCode, (res.json() as LinkJson).position]).toEqual([200, 'a9']);
    expect(await logCount()).toBe(before); // position changes are not logged
    for (const [id, body, expected] of [
      [pa.id, { position: 'a1' }, [400, { error: 'invalid_request' }]],
      [pt.id, { side: 'project', position: 'a1' }, [400, { error: 'invalid_request' }]],
      [pt.id, { position: 'a10' }, [400, { error: 'invalid_position' }]],
      [pt.id, { baseVersion: 1, position: 'a1' }, [400, { error: 'invalid_request' }]],
      [crypto.randomUUID(), { position: 'a1' }, [404, { error: 'not_found' }]],
    ] as const) {
      expect(err(await call('PATCH', `/api/links/${id}`, w.editor, body))).toEqual(expected);
    }
    expect(err(await call('PATCH', `/api/links/${pt.id}`, w.viewer, { position: 'a1' }))).toEqual([
      403,
      { error: 'forbidden' },
    ]);
    expect(err(await call('PATCH', `/api/links/${pt.id}`, stranger, { position: 'a1' }))).toEqual([
      404,
      { error: 'not_found' },
    ]);

    expect(err(await call('DELETE', `/api/links/${pt.id}`, w.viewer))).toEqual([
      403,
      { error: 'forbidden' },
    ]);
    expect(err(await call('DELETE', `/api/links/${pt.id}`, stranger))).toEqual([
      404,
      { error: 'not_found' },
    ]);
    expect((await call('DELETE', `/api/links/${pt.id}`, w.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/links/${pa.id}`, w.owner)).statusCode).toBe(204);
    expect(err(await call('DELETE', `/api/links/${pt.id}`, w.editor))).toEqual([
      404,
      { error: 'not_found' },
    ]);
    expect(await logCount()).toBe(before + 2);
    // the item never moves when unlinked
    expect((await call('GET', `/api/tasks/${w.task.id}`, w.viewer)).json()).toMatchObject({
      home: 'tasks',
      folderId: null,
    });
  });

  it('POST /api/links/batch: entries succeed or fail on their own', async () => {
    const w = await world('batch');
    const existing = await link(w.editor, P(w.project.id), T(w.task.id));
    let res = await call('POST', '/api/links/batch', w.editor, {
      add: [
        { from: P(w.project.id), to: A(w.a1.id) },
        { from: P(w.project.id), to: T(w.task.id) },
        { from: F(w.f.id), to: D(w.doc.id) },
        { from: A(w.a2.id), to: D(w.doc.id) },
      ],
      remove: [existing.id, crypto.randomUUID()],
    });
    expect(res.statusCode).toBe(200);
    const { results } = res.json() as { results: { ok?: true; link?: LinkJson; error?: string }[] };
    expect(results.map((r) => r.error ?? (r.link ? 'link' : 'ok'))).toEqual([
      'link',
      'already_linked',
      'invalid_request',
      'link',
      'ok',
      'not_found',
    ]);
    expect(results[0]!.link).toMatchObject({ from: P(w.project.id), to: A(w.a1.id) });
    const links = (await call('GET', `/api/projects/${w.project.id}/links`, w.viewer)).json() as {
      areas: { id: string }[];
      items: unknown[];
    };
    expect([ids(links.areas), links.items]).toEqual([[w.a1.id], []]);

    res = await call('POST', '/api/links/batch', w.viewer, {
      add: [{ from: P(w.project.id), to: A(w.a2.id) }],
      remove: [results[0]!.link!.id],
    });
    expect(res.json()).toEqual({ results: [{ error: 'forbidden' }, { error: 'forbidden' }] });
    const pair = { from: P(w.project.id), to: A(w.a2.id) };
    for (const body of [
      { add: Array(60).fill(pair), remove: Array(41).fill(existing.id) },
      { add: [{ from: A(w.a1.id), to: A(w.a2.id) }] },
    ]) {
      expect(err(await call('POST', '/api/links/batch', w.editor, body))).toEqual([
        400,
        { error: 'invalid_request' },
      ]);
    }
  });

  it('to.type is optional (the live kind from the registry); a wrong one is 404', async () => {
    const w = await world('untyped');
    let res = await call('POST', '/api/links', w.editor, {
      from: P(w.project.id),
      to: { id: w.task.id },
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as LinkJson).to).toEqual(T(w.task.id));
    res = await call('POST', '/api/links', w.editor, {
      from: P(w.project.id),
      to: { id: w.a1.id },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ to: A(w.a1.id), toPosition: 'a0' });
    expect(
      err(await call('POST', '/api/links', w.editor, { from: F(w.f.id), to: { id: w.a2.id } })),
    ).toEqual([400, { error: 'invalid_request' }]);
    for (const to of [T(w.doc.id), { type: 'event', id: w.task.id }, { id: w.project.id }]) {
      expect(err(await call('POST', '/api/links', w.editor, { from: A(w.a1.id), to }))).toEqual([
        404,
        { error: 'not_found' },
      ]);
    }
    res = await call('POST', '/api/links/batch', w.editor, {
      add: [
        { from: A(w.a1.id), to: { id: w.doc.id } },
        { from: A(w.a1.id), to: T(w.event.id) },
      ],
    });
    const { results } = res.json() as { results: { link?: LinkJson; error?: string }[] };
    expect(results[0]!.link).toMatchObject({ from: A(w.a1.id), to: D(w.doc.id) });
    expect(results[1]).toEqual({ error: 'not_found' });
    const items = (await call('GET', `/api/areas/${w.a1.id}/links`, w.viewer)).json() as {
      items: { type: string; id: string }[];
    };
    expect(items.items.map((i) => [i.type, i.id])).toEqual([['document', w.doc.id]]);
  });

  it('history merges revisions and link entries; undo of linked and unlinked', async () => {
    const w = await world('hist');
    const stranger = await mint('hist-stranger');
    const pa = await link(w.editor, P(w.project.id), A(w.a1.id));
    const pt = await link(w.editor, P(w.project.id), T(w.task.id));
    await call('PATCH', `/api/projects/${w.project.id}`, w.editor, { baseVersion: 1, title: 'P2' });
    expect((await call('DELETE', `/api/links/${pt.id}`, w.owner)).statusCode).toBe(204);
    const ft = await link(w.editor, F(w.f.id), D(w.rdoc.id));

    let h = await history(w.viewer, 'projects', w.project.id);
    expect(
      h.map((e) => (e.kind === 'link' ? `${e.op}:${e.target!.type}` : `v${e.version}`)),
    ).toEqual(['unlinked:task', 'v2', 'linked:task', 'linked:area', 'v1']);
    expect(h[0]).toMatchObject({ authorIds: [w.ownerId], target: T(w.task.id) });
    expect(h[0]!.logId).toEqual(expect.any(Number));
    // the area sees the project ↔ area change with the project as target
    const ha = await history(w.viewer, 'areas', w.a1.id);
    expect(ha.map((e) => e.kind)).toEqual(['link', 'edit']);
    expect(ha[0]).toMatchObject({ op: 'linked', target: P(w.project.id), authorIds: [w.editorId] });
    const hf = await history(w.viewer, 'folders', w.f.id);
    expect(hf.map((e) => e.kind)).toEqual(['link', 'edit']);
    expect(hf[0]).toMatchObject({ target: D(w.rdoc.id) });
    // pagination over the merged order returns every entry once
    const paged = (await allPages(
      w.viewer,
      `/api/projects/${w.project.id}/revisions`,
      1,
    )) as unknown as Entry[];
    expect(paged).toEqual(h);
    // item histories have no link entries
    expect((await history(w.viewer, 'tasks', w.task.id)).every((e) => e.kind !== 'link')).toBe(
      true,
    );

    // undo "unlinked": the link comes back at the end of the project
    const unlinked = h[0]!;
    expect(err(await call('POST', `/api/link-log/${unlinked.logId}/undo`, w.viewer))).toEqual([
      403,
      { error: 'forbidden' },
    ]);
    expect(err(await call('POST', `/api/link-log/${unlinked.logId}/undo`, stranger))).toEqual([
      404,
      { error: 'not_found' },
    ]);
    let res = await call('POST', `/api/link-log/${unlinked.logId}/undo`, w.editor);
    expect(res.statusCode).toBe(200);
    const back = (res.json() as { link: LinkJson }).link;
    expect(back).toMatchObject({ from: P(w.project.id), to: T(w.task.id), position: 'a0' });
    res = await call('POST', `/api/link-log/${unlinked.logId}/undo`, w.editor);
    expect(err(res)).toEqual([409, { error: 'already_linked' }]);
    // undo "linked" (the project ↔ area link): removed; a second undo is already_unlinked
    const linkedPa = h.find((e) => e.op === 'linked' && e.target!.type === 'area')!;
    res = await call('POST', `/api/link-log/${linkedPa.logId}/undo`, w.owner);
    expect([res.statusCode, res.json()]).toEqual([200, { link: null }]);
    expect((await q('select 1 from project_areas where id = $1', [pa.id])).rowCount).toBe(0);
    res = await call('POST', `/api/link-log/${linkedPa.logId}/undo`, w.owner);
    expect(err(res)).toEqual([409, { error: 'already_unlinked' }]);
    // the undos are logged too, never rewritten
    h = await history(w.viewer, 'projects', w.project.id);
    expect(h.slice(0, 2).map((e) => `${e.op}:${e.target!.type}`)).toEqual([
      'unlinked:area',
      'linked:task',
    ]);
    // undo "unlinked" with an end in the trash: 404
    const hf2 = await history(w.viewer, 'folders', w.f.id);
    expect((await call('DELETE', `/api/links/${ft.id}`, w.editor)).statusCode).toBe(204);
    const unlinkedF = (await history(w.viewer, 'folders', w.f.id))[0]!;
    expect(unlinkedF.op).toBe('unlinked');
    expect(hf2[0]!.op).toBe('linked');
    await call('DELETE', `/api/documents/${w.rdoc.id}`, w.editor);
    expect(err(await call('POST', `/api/link-log/${unlinkedF.logId}/undo`, w.editor))).toEqual([
      404,
      { error: 'not_found' },
    ]);
    for (const [logId, status] of [
      ['999999999', 404],
      ['0', 400],
      ['x', 400],
    ] as const) {
      expect((await call('POST', `/api/link-log/${logId}/undo`, w.editor)).statusCode).toBe(status);
    }
  });

  it('version restore never touches links', async () => {
    const w = await world('restore');
    await link(w.editor, P(w.project.id), A(w.a1.id));
    await call('PATCH', `/api/projects/${w.project.id}`, w.editor, { baseVersion: 1, title: 'P2' });
    const before = await logCount();
    const res = await call('POST', `/api/projects/${w.project.id}/revisions/1/restore`, w.editor, {
      baseVersion: 2,
    });
    expect(json(res)).toMatchObject({ version: 3, title: 'P' });
    const links = (await call('GET', `/api/projects/${w.project.id}/links`, w.viewer)).json() as {
      areas: { id: string }[];
    };
    expect(ids(links.areas)).toEqual([w.a1.id]);
    expect(await logCount()).toBe(before);
  });

  it('link lists of projects, areas, items and Resources show only active ends', async () => {
    const w = await world('lists');
    const stranger = await mint('lists-stranger');
    const sub = await create(w.editor, 'folders', {
      spaceId: w.space,
      parentId: w.g.id,
      title: 'Sub',
    });
    const deep = await create(w.editor, 'documents', {
      spaceId: w.space,
      title: 'Deep',
      folderId: sub.id,
    });
    const p2 = await create(w.editor, 'projects', { spaceId: w.space, title: 'P2' });
    await link(w.editor, P(w.project.id), A(w.a1.id));
    const pa2 = await link(w.editor, P(w.project.id), A(w.a2.id));
    await link(w.editor, P(p2.id), A(w.a1.id));
    await link(w.editor, P(w.project.id), T(w.task.id));
    await link(w.editor, P(w.project.id), D(w.doc.id));
    await link(w.editor, A(w.a1.id), D(deep.id));
    await link(w.editor, A(w.a1.id), E(w.event.id));
    // reorder: A2 before A1 on the project's side
    await call('PATCH', `/api/links/${pa2.id}`, w.editor, { side: 'project', position: 'Zz' });

    let res = await call('GET', `/api/projects/${w.project.id}/links`, w.viewer);
    expect(res.statusCode).toBe(200);
    const pl = res.json() as { areas: Record<string, unknown>[]; items: Record<string, unknown>[] };
    expect(pl.areas.map((a) => a.title)).toEqual(['A2', 'A1']);
    expect(pl.areas[0]).toEqual({
      linkId: pa2.id,
      position: 'Zz',
      otherPosition: 'a0',
      type: 'area',
      id: w.a2.id,
      title: 'A2',
    });
    expect(pl.items.map((i) => [i.type, i.title])).toEqual([
      ['task', 'T'],
      ['document', 'D'],
    ]);
    // task entries carry the task's status and version (read only); other items do not
    expect(pl.items[0]).toMatchObject({
      type: 'task',
      status: 'todo',
      version: expect.any(Number),
    });
    expect(pl.items[1]).not.toHaveProperty('status');
    expect(pl.items[1]).not.toHaveProperty('version');

    const al = (await call('GET', `/api/areas/${w.a1.id}/links`, w.viewer)).json() as {
      projects: Record<string, unknown>[];
      items: Record<string, unknown>[];
    };
    expect(al.projects.map((p) => [p.title, p.status])).toEqual([
      ['P', 'active'],
      ['P2', 'active'],
    ]);
    expect(al.items.map((i) => i.title)).toEqual(['Deep', 'E']);
    expect(al.items[0]).not.toHaveProperty('version');
    expect(al.items[1]).not.toHaveProperty('version');

    const il = (await call('GET', `/api/documents/${deep.id}/links`, w.viewer)).json() as {
      home: unknown;
      projects: unknown[];
      areas: Record<string, unknown>[];
    };
    expect(il.home).toEqual({
      type: 'resources',
      folderPath: [
        { id: w.g.id, title: 'G' },
        { id: sub.id, title: 'Sub' },
      ],
    });
    expect([il.projects, il.areas.map((a) => a.id)]).toEqual([[], [w.a1.id]]);
    // a task's home is Tasks, an event's the Calendar (0008)
    expect((await call('GET', `/api/tasks/${w.task.id}/links`, w.viewer)).json()).toMatchObject({
      home: { type: 'tasks', folderPath: [] },
    });
    expect((await call('GET', `/api/events/${w.event.id}/links`, w.viewer)).json()).toMatchObject({
      home: { type: 'calendar', folderPath: [] },
    });
    expect((await call('GET', `/api/documents/${w.doc.id}/links`, w.viewer)).json()).toMatchObject({
      home: { type: 'inbox', folderPath: [] },
      projects: [{ id: w.project.id, type: 'project', status: 'active' }],
      areas: [],
    });

    // trashed ends are hidden (the links stay)
    await call('DELETE', `/api/areas/${w.a2.id}`, w.editor);
    await call('DELETE', `/api/folders/${sub.id}`, w.editor); // hides Deep
    await call('DELETE', `/api/projects/${p2.id}`, w.editor);
    await call('DELETE', `/api/documents/${w.doc.id}`, w.editor);
    res = await call('GET', `/api/projects/${w.project.id}/links`, w.viewer);
    expect([
      ids((res.json() as { areas: { id: string }[] }).areas),
      ids((res.json() as { items: { id: string }[] }).items),
    ]).toEqual([[w.a1.id], [w.task.id]]);
    res = await call('GET', `/api/areas/${w.a1.id}/links`, w.viewer);
    expect([
      ids((res.json() as { projects: { id: string }[] }).projects),
      ids((res.json() as { items: { id: string }[] }).items),
    ]).toEqual([[w.project.id], [w.event.id]]);
    expect(
      (await q('select count(*)::int as n from item_links where item_id = $1', [deep.id])).rows[0]
        .n,
    ).toBe(1);
    for (const url of [
      `/api/projects/${p2.id}/links`,
      `/api/documents/${w.doc.id}/links`,
      `/api/documents/${deep.id}/links`,
      `/api/areas/${crypto.randomUUID()}/links`,
    ]) {
      expect([url, (await call('GET', url, w.viewer)).statusCode]).toEqual([url, 404]);
    }
    expect((await call('GET', `/api/projects/${w.project.id}/links`, stranger)).statusCode).toBe(
      404,
    );

    // Resources: a folder's links in its shared order; hidden while the item is in the Inbox
    const inF = await create(w.editor, 'documents', {
      spaceId: w.space,
      title: 'In F',
      folderId: w.f.id,
    });
    const fl = await link(w.editor, F(w.f.id), D(w.rdoc.id));
    const sf = await create(w.editor, 'folders', {
      spaceId: w.space,
      parentId: w.f.id,
      title: 'SF',
    });
    await link(w.editor, F(w.f.id), D(w.gdoc.id));
    const url = `/api/spaces/${w.space}/resources?folderId=${w.f.id}`;
    const entries = (await allPages(w.viewer, url, 1)) as unknown as Record<string, unknown>[];
    expect(entries.map((e) => [e.entry, e.linkId ?? e.id])).toEqual([
      ['item', inF.id],
      ['link', fl.id],
      ['folder', sf.id],
      ['link', expect.any(String)],
    ]);
    expect(entries[1]).toMatchObject({
      position: 'a1',
      item: { id: w.rdoc.id, type: 'document', title: 'R' },
    });
    // the root lists no links
    const root = (await allPages(w.viewer, `/api/spaces/${w.space}/resources`, 100)) as unknown as {
      entry: string;
    }[];
    expect(root.some((e) => e.entry === 'link')).toBe(false);
    await call('POST', `/api/documents/${w.rdoc.id}/move`, w.editor, { home: 'inbox' });
    await call('DELETE', `/api/documents/${w.gdoc.id}`, w.editor);
    expect(
      ((await allPages(w.viewer, url, 100)) as unknown as { entry: string }[]).map((e) => e.entry),
    ).toEqual(['item', 'folder']);
    expect((await q('select 1 from item_links where id = $1', [fl.id])).rowCount).toBe(1);
  });

  it('link lists carry the per-kind summary fields (due date, rule, assignee, edited, times, deadline)', async () => {
    const w = await world('summary');
    const routine = await create(w.editor, 'tasks', {
      spaceId: w.space,
      title: 'R',
      dueDate: '2027-02-01',
      repeatRule: 'FREQ=WEEKLY',
      assigneeId: w.editorId,
    });
    const allDay = await create(w.editor, 'events', {
      spaceId: w.space,
      title: 'AD',
      timezone: 'UTC',
      allDay: true,
      startDate: '2027-03-04',
      endDate: '2027-03-04',
    });
    const dl = await create(w.editor, 'projects', {
      spaceId: w.space,
      title: 'Dated',
      deadline: '2027-02-27',
    });
    await link(w.editor, P(w.project.id), T(w.task.id));
    await link(w.editor, P(w.project.id), T(routine.id));
    await link(w.editor, P(w.project.id), D(w.doc.id));
    await link(w.editor, P(w.project.id), E(w.event.id));
    await link(w.editor, P(w.project.id), E(allDay.id));
    await link(w.editor, P(w.project.id), A(w.a1.id));
    await link(w.editor, P(dl.id), A(w.a1.id));

    const pl = (await call('GET', `/api/projects/${w.project.id}/links`, w.viewer)).json() as {
      areas: Record<string, unknown>[];
      items: Record<string, unknown>[];
    };
    expect(pl.items).toEqual([
      expect.objectContaining({ id: w.task.id, dueDate: null, repeatRule: null, assigneeId: null }),
      expect.objectContaining({
        id: routine.id,
        dueDate: '2027-02-01',
        repeatRule: 'FREQ=WEEKLY',
        assigneeId: w.editorId,
      }),
      expect.objectContaining({ id: w.doc.id, updatedAt: w.doc.updatedAt }),
      expect.objectContaining({
        id: w.event.id,
        startsAt: '2027-01-10T00:00:00.000Z',
        endsAt: '2027-01-10T01:00:00.000Z',
        allDay: false,
        startDate: null,
      }),
      expect.objectContaining({ id: allDay.id, allDay: true, startDate: '2027-03-04' }),
    ]);
    // only the fields of the entry's own kind
    expect(pl.items[0]).not.toHaveProperty('startsAt');
    expect(pl.items[2]).not.toHaveProperty('dueDate');
    expect(pl.items[3]).not.toHaveProperty('updatedAt');
    expect(pl.areas[0]).not.toHaveProperty('deadline');

    const al = (await call('GET', `/api/areas/${w.a1.id}/links`, w.viewer)).json() as {
      projects: Record<string, unknown>[];
    };
    expect(al.projects.map((p) => [p.title, p.deadline])).toEqual([
      ['P', null],
      ['Dated', '2027-02-27'],
    ]);
  });

  it("linkTo on create: the kind's home or the folder; any invalid target writes nothing", async () => {
    const w = await world('linkto');
    let res = await call('POST', '/api/tasks', w.editor, {
      spaceId: w.space,
      title: 'Linked',
      linkTo: [P(w.project.id), A(w.a1.id)],
    });
    expect(res.statusCode).toBe(201);
    const task = json(res);
    expect(task).toMatchObject({ home: 'tasks', folderId: null });
    res = await call('GET', `/api/tasks/${task.id}/links`, w.viewer);
    expect(res.json()).toMatchObject({
      projects: [{ id: w.project.id }],
      areas: [{ id: w.a1.id }],
    });
    const doc = await create(w.editor, 'documents', {
      spaceId: w.space,
      title: '',
      folderId: w.f.id,
      linkTo: [A(w.a1.id)],
    });
    expect(doc).toMatchObject({ home: 'resources', folderId: w.f.id });
    const ev = await create(w.editor, 'events', {
      spaceId: w.space,
      title: 'Ev',
      timezone: 'UTC',
      startLocal: '2027-01-10T00:00',
      endLocal: '2027-01-10T01:00',
      linkTo: [P(w.project.id)],
    });
    expect(ev).toMatchObject({ home: 'calendar', folderId: null });
    const rootDoc = await create(w.editor, 'documents', {
      spaceId: w.space,
      title: '',
      linkTo: [P(w.project.id)],
    });
    expect(rootDoc).toMatchObject({ home: 'resources', folderId: null });

    const other = await newSpace(w.editor, 'Other');
    const foreign = await create(w.editor, 'areas', { spaceId: other, title: 'X' });
    const trashed = await create(w.editor, 'areas', { spaceId: w.space, title: 'Trashed' });
    await call('DELETE', `/api/areas/${trashed.id}`, w.editor);
    const before = await logCount();
    for (const [linkTo, expected] of [
      [
        [P(w.project.id), A(crypto.randomUUID())],
        [404, { error: 'not_found' }],
      ],
      [
        [P(w.project.id), A(foreign.id)],
        [422, { error: 'cross_space' }],
      ],
      [[A(trashed.id)], [404, { error: 'not_found' }]],
      [
        [P(w.project.id), P(w.project.id)],
        [409, { error: 'already_linked' }],
      ],
    ] as const) {
      res = await call('POST', '/api/tasks', w.editor, { spaceId: w.space, title: 'Fail', linkTo });
      expect(err(res)).toEqual(expected);
    }
    expect(
      (await q(`select 1 from entities where kind = 'task' and title = 'Fail'`)).rowCount,
    ).toBe(0);
    expect(await logCount()).toBe(before);
    res = await call('POST', '/api/tasks', w.viewer, {
      spaceId: w.space,
      title: 'Fail',
      linkTo: [P(w.project.id)],
    });
    expect(res.statusCode).toBe(403);
  });

  it('review fixes: undo by link id, own-folder links hidden, viewer 403 first, trashed space, paging', async () => {
    const w = await world('fix');
    // undo of "linked" removes exactly the link it added: relinked pair → 409, the new link stays
    const l1 = await link(w.editor, P(w.project.id), T(w.task.id));
    const linked1 = (await history(w.viewer, 'projects', w.project.id)).find(
      (e) => e.op === 'linked' && e.target!.type === 'task',
    )!;
    expect((await call('DELETE', `/api/links/${l1.id}`, w.editor)).statusCode).toBe(204);
    const l3 = await link(w.editor, P(w.project.id), T(w.task.id));
    expect(err(await call('POST', `/api/link-log/${linked1.logId}/undo`, w.editor))).toEqual([
      409,
      { error: 'already_unlinked' },
    ]);
    expect((await q('select 1 from item_links where id = $1', [l3.id])).rowCount).toBe(1);

    // a folder link whose item moved directly into that folder is listed once, as the item
    await link(w.editor, F(w.f.id), D(w.rdoc.id));
    await call('POST', `/api/documents/${w.rdoc.id}/move`, w.editor, { folderId: w.f.id });
    const entries = (await allPages(
      w.viewer,
      `/api/spaces/${w.space}/resources?folderId=${w.f.id}`,
      100,
    )) as unknown as Record<string, unknown>[];
    expect(entries.map((e) => [e.entry, e.id ?? (e.item as { id: string }).id])).toEqual([
      ['item', w.rdoc.id],
    ]);

    // a viewer gets 403 before the target's 409 / 422 / 404
    const other = await newSpace(w.owner, 'Other');
    const foreign = await create(w.owner, 'tasks', { spaceId: other, title: 'X' });
    for (const to of [T(w.task.id), T(foreign.id), T(crypto.randomUUID())]) {
      const res = await call('POST', '/api/links', w.viewer, { from: P(w.project.id), to });
      expect(err(res)).toEqual([403, { error: 'forbidden' }]);
    }
    const res = await call('POST', '/api/links/batch', w.viewer, {
      add: [{ from: P(w.project.id), to: T(w.task.id) }],
    });
    expect(res.json()).toEqual({ results: [{ error: 'forbidden' }] });

    // history paging: the page boundary falls between link entries and v1 of the same instant
    const p2 = (
      await call('POST', '/api/projects', w.editor, {
        spaceId: w.space,
        title: 'Two',
        areaIds: [w.a1.id, w.a2.id],
      })
    ).json() as { id: string };
    const full = await history(w.viewer, 'projects', p2.id);
    expect(full.map((e) => e.kind)).toEqual(['link', 'link', 'edit']);
    expect(new Set(full.map((e) => (e as unknown as { createdAt: string }).createdAt)).size).toBe(
      1,
    );
    expect(await allPages(w.viewer, `/api/projects/${p2.id}/revisions`, 1)).toEqual(full);
    expect(await allPages(w.viewer, `/api/projects/${p2.id}/revisions`, 2)).toEqual(full);

    // undo in a trashed space: 404
    expect((await call('DELETE', `/api/spaces/${w.space}`, w.owner)).statusCode).toBe(204);
    expect(err(await call('POST', `/api/link-log/${full[0]!.logId}/undo`, w.owner))).toEqual([
      404,
      { error: 'not_found' },
    ]);
  });

  it('notifies link.created, link.updated and link.deleted (version null)', async () => {
    const w = await world('live');
    const listener = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
    await listener.connect();
    const got: { type: string; id: string; spaceId: string; version: unknown }[] = [];
    listener.on('notification', (m) => {
      const p = JSON.parse(m.payload!) as (typeof got)[number];
      if (p.type.startsWith('link.')) got.push(p);
    });
    await listener.query('listen organizer_changes');
    try {
      const l = await link(w.editor, P(w.project.id), A(w.a1.id));
      await call('PATCH', `/api/links/${l.id}`, w.editor, { side: 'area', position: 'a4' });
      await call('DELETE', `/api/links/${l.id}`, w.editor);
      for (let i = 0; i < 50 && got.length < 3; i++) await sleep(20);
      expect(got).toEqual(
        ['link.created', 'link.updated', 'link.deleted'].map((type) => ({
          type,
          id: l.id,
          spaceId: w.space,
          version: null,
        })),
      );
    } finally {
      await listener.end();
    }
  });
});
