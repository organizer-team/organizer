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
const adminUrl = dbTestAdminUrl('search.db.test.ts');
const DB_NAME = 'organizer_api_search_test';
const LOGIN = 'organizer_api_search_test_login';
const PASSWORD = 'organizer-api-search-test-login';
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

describe.skipIf(!adminUrl)('search and batch resolve (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let app: FastifyInstance;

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
    const jwk: JWK = {
      ...(await exportJWK(keys.publicKey)),
      kid: 'k1',
      alg: 'RS256',
      use: 'sig',
    };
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

  const adminQ = (text: string, params: unknown[] = []) =>
    admin(urlFor(adminUrl!, DB_NAME), (c) => c.query(text, params));
  const enc = encodeURIComponent;
  interface Hit {
    type: string;
    id: string;
    spaceId: string;
    spaceName: string;
    title: string;
    home: string;
    folderId: string | null;
    homePath: { id: string; title: string }[];
    archived: boolean;
    snippet?: { text: string; match: [number, number] };
  }
  const find = async (t: string, q: string, extra = '', limit = 100) =>
    (await allPages(t, `/api/search?q=${enc(q)}${extra}`, limit)) as unknown as Hit[];
  const titles = (xs: { title: string }[]) => xs.map((x) => x.title);
  const marker = () => Math.random().toString(36).slice(2, 8).replace(/\d/g, 'q');

  it('validation: q 2–200 characters, spaceId, limit, cursor', async () => {
    const t = await mint('val-user');
    const bad = [
      '/api/search',
      '/api/search?q=a',
      `/api/search?q=${enc('😀')}`,
      `/api/search?q=${'x'.repeat(201)}`,
      '/api/search?q=ab&spaceId=nope',
      '/api/search?q=ab&limit=0',
      '/api/search?q=ab&limit=101',
      '/api/search?q=ab&cursor=!!',
      `/api/search?q=ab&cursor=${Buffer.from('[1,2]').toString('base64url')}`,
      '/api/search?q=ab&q=cd',
      '/api/search?q=a%00b',
    ];
    for (const url of bad) {
      expect([url, ...err(await call('GET', url, t))]).toEqual([
        url,
        400,
        { error: 'invalid_request' },
      ]);
    }
    for (const [url, textSearched] of [
      [`/api/search?q=${'x'.repeat(200)}`, true],
      [`/api/search?q=${enc('😀😀')}`, false],
    ] as const) {
      expect(json(await call('GET', url, t))).toEqual({
        items: [],
        nextCursor: null,
        textSearched,
      });
    }
    expect((await app.inject({ method: 'GET', url: '/api/search?q=ab' })).statusCode).toBe(401);
  });

  it('literal substring: %, _ and \\ escaped, case-insensitive, any language', async () => {
    const t = await team('lit');
    for (const title of [
      '100% done',
      '1000 done',
      'a_b',
      'axb',
      'back\\slash',
      'backslash',
      'ПРИВЕТ мир',
    ]) {
      await create(t.editor, 'documents', { spaceId: t.space, title });
    }
    expect(titles(await find(t.owner, '0%'))).toEqual(['100% done']);
    expect(titles(await find(t.owner, 'a_b'))).toEqual(['a_b']);
    expect(titles(await find(t.owner, 'k\\s'))).toEqual(['back\\slash']);
    expect(titles(await find(t.owner, 'привет'))).toEqual(['ПРИВЕТ мир']);
    expect(titles(await find(t.owner, 'DONE')).sort()).toEqual(['100% done', '1000 done']);
    expect(await find(t.owner, '%%')).toEqual([]);
    // q is normalised to NFC: a decomposed ünï searches text and finds the composed one
    const body = await create(t.editor, 'documents', { spaceId: t.space, title: 'Umlaut body' });
    await adminQ('update documents set plain_text = $2 where id = $1', [
      body.id,
      'über ünï'.normalize('NFC'),
    ]);
    const nfd = await call('GET', `/api/search?q=${enc('ünï'.normalize('NFD'))}`, t.owner);
    expect(nfd.statusCode).toBe(200);
    const found = nfd.json() as { items: Hit[]; textSearched: boolean };
    expect(found.textSearched).toBe(true);
    expect(ids(found.items)).toEqual([body.id]);
  });

  it('six kinds, title matches before text matches, newest first, cursor pages', async () => {
    const t = await team('kinds');
    const m = marker();
    const text = await create(t.editor, 'documents', { spaceId: t.space, title: 'Plain notes' });
    await adminQ('update documents set plain_text = $2 where id = $1', [
      text.id,
      `some words about ${m} here`,
    ]);
    const made = [
      await create(t.editor, 'projects', { spaceId: t.space, title: `P ${m}` }),
      await create(t.editor, 'areas', { spaceId: t.space, title: `A ${m}` }),
      await create(t.editor, 'folders', { spaceId: t.space, title: `F ${m}` }),
      await create(t.editor, 'documents', { spaceId: t.space, title: `D ${m}` }),
      await create(t.editor, 'tasks', { spaceId: t.space, title: `T ${m}` }),
      await create(t.editor, 'events', {
        spaceId: t.space,
        title: `E ${m}`,
        startLocal: '2027-01-10T01:00',
        endLocal: '2027-01-10T02:00',
        timezone: 'Europe/Berlin',
      }),
    ];
    const all = await find(t.viewer, m);
    expect(all.map((h) => [h.type, h.title])).toEqual([
      ['event', `E ${m}`],
      ['task', `T ${m}`],
      ['document', `D ${m}`],
      ['folder', `F ${m}`],
      ['area', `A ${m}`],
      ['project', `P ${m}`],
      ['document', 'Plain notes'],
    ]);
    expect(all[0]).toEqual({
      type: 'event',
      id: made[5]!.id,
      spaceId: t.space,
      spaceName: 'kinds space',
      title: `E ${m}`,
      home: 'calendar',
      folderId: null,
      homePath: [],
      archived: false,
    });
    // tasks carry their due date and done; other kinds do not
    expect(all[1]).toMatchObject({ type: 'task', dueDate: null, done: false });
    expect(all[0]).not.toHaveProperty('dueDate');
    expect(all[6]!.snippet).toEqual({
      text: `some words about ${m} here`,
      match: [17, 17 + m.length],
    });
    // a document whose title and text both match is a title match with a snippet
    await adminQ('update documents set plain_text = $2 where id = $1', [made[3]!.id, `x ${m}`]);
    expect((await find(t.viewer, m))[2]).toMatchObject({
      id: made[3]!.id,
      snippet: { text: `x ${m}`, match: [2, 2 + m.length] },
    });
    for (const limit of [1, 2, 3]) {
      expect(ids(await find(t.viewer, m, '', limit))).toEqual(ids(all));
    }
    const first = json(await call('GET', `/api/search?q=${m}&limit=10`, t.viewer)) as unknown as {
      items: Hit[];
      nextCursor: string | null;
    };
    expect([first.items.length, first.nextCursor]).toEqual([7, null]);
  });

  it('text searched only with a run of 3 letters or digits (textSearched), else titles only', async () => {
    const t = await team('short');
    // two characters no other test's titles or texts in this team contain
    const q = 'ʒq';
    const titled = [
      await create(t.editor, 'documents', { spaceId: t.space, title: `D ${q} 1` }),
      await create(t.editor, 'tasks', { spaceId: t.space, title: `T ${q} 2` }),
      await create(t.editor, 'projects', { spaceId: t.space, title: `P ${q} 3` }),
    ];
    const body = await create(t.editor, 'documents', { spaceId: t.space, title: 'Body only' });
    await adminQ('update documents set plain_text = $2 where id = $1', [
      body.id,
      `text ${q}x here`,
    ]);
    const page = async (qq: string, extra = '') => {
      const res = await call('GET', `/api/search?q=${enc(qq)}${extra}`, t.viewer);
      expect(res.statusCode).toBe(200);
      return res.json() as { items: Hit[]; nextCursor: string | null; textSearched: boolean };
    };
    const two = await page(q);
    expect(two.textSearched).toBe(false);
    expect(ids(two.items)).toEqual(ids([...titled].reverse()));
    // the document matching only in its text is not returned, whatever the page size
    for (const limit of [1, 2, 3]) {
      expect(ids(await find(t.viewer, q, '', limit))).toEqual(ids([...titled].reverse()));
    }
    // paging stays in the title pass: every page says textSearched false, the last has no cursor
    let cursor: string | null = null;
    let pages = 0;
    do {
      const p = await page(q, `&limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      expect(p.textSearched).toBe(false);
      cursor = p.nextCursor;
      pages++;
    } while (cursor !== null);
    expect(pages).toBe(3);
    // a crafted text-pass cursor with a 2-character q: 400
    const textKey = [1, 1, '2026-12-16T10:00:00.000000Z', body.id, null, null];
    const crafted = Buffer.from(JSON.stringify(textKey)).toString('base64url');
    expect(
      (await call('GET', `/api/search?q=${enc(q)}&cursor=${crafted}`, t.viewer)).statusCode,
    ).toBe(400);
    // 3 characters: text searched, the text match returned after the title matches
    const three = await page(`${q}x`);
    expect(three.textSearched).toBe(true);
    expect(ids(three.items)).toEqual([body.id]);
    expect(three.items[0]!.snippet).toEqual({ text: `text ${q}x here`, match: [5, 8] });
    // a space or punctuation breaks the run: titles only
    const spaced = await page(` ${q}`);
    expect(spaced.textSearched).toBe(false);
    expect(ids(spaced.items)).toEqual(ids([...titled].reverse()));
    expect((await page(`${q}x`, `&cursor=${crafted}`)).textSearched).toBe(true);
    expect(
      (await call('GET', `/api/search?q=${enc(` ${q}`)}&cursor=${crafted}`, t.viewer)).statusCode,
    ).toBe(400);
    for (const short of [' ab', 'a b', '!!!', 'a-b-c', '😀😀']) {
      expect([short, (await page(short)).textSearched]).toEqual([short, false]);
    }
    // a decomposed ünï is normalised to NFC first: a run of 3 letters, text searched
    for (const long of ['abc', '123', 'x abc y', 'ünï', 'ünï'.normalize('NFD'), 'हिंदी']) {
      expect([long, (await page(long)).textSearched]).toEqual([long, true]);
    }
  });

  it('trash excluded (own, folder chain, space); archive included with the label; homePath', async () => {
    const t = await team('state');
    const m = marker();
    const mk = (path: string, title: string, extra: object = {}) =>
      create(t.editor, path, { spaceId: t.space, title: `${title} ${m}`, ...extra });
    const a = await mk('folders', 'FA');
    const b = await mk('folders', 'FB', { parentId: a.id });
    const inB = await mk('documents', 'in-b', { folderId: b.id });
    const trashed = await mk('documents', 'trashed');
    const archivedTask = await mk('tasks', 'archived');
    const x = await mk('folders', 'FX');
    const y = await mk('folders', 'FY', { parentId: x.id });
    const inY = await mk('documents', 'in-y', { folderId: y.id });
    const t2 = await mk('folders', 'FT');
    const inT = await mk('documents', 'in-t', { folderId: t2.id });
    const project = await mk('projects', 'proj');
    expect((await call('DELETE', `/api/documents/${trashed.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/folders/${t2.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (
        await call('POST', `/api/tasks/${archivedTask.id}/archive`, t.editor, {
          baseVersion: archivedTask.version,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await call('POST', `/api/folders/${x.id}/archive`, t.editor, { baseVersion: x.version }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await call('POST', `/api/projects/${project.id}/archive`, t.editor, {
          baseVersion: project.version,
        })
      ).statusCode,
    ).toBe(200);
    const got = new Map((await find(t.viewer, m)).map((h) => [h.id, h]));
    for (const gone of [trashed, t2, inT]) expect(got.has(gone.id)).toBe(false);
    expect(got.get(inB.id)).toMatchObject({
      archived: false,
      homePath: [
        { id: a.id, title: `FA ${m}` },
        { id: b.id, title: `FB ${m}` },
      ],
    });
    expect(got.get(b.id)).toMatchObject({
      archived: false,
      homePath: [{ id: a.id, title: `FA ${m}` }],
    });
    expect(got.get(a.id)).toMatchObject({ archived: false, homePath: [] });
    expect(got.get(archivedTask.id)).toMatchObject({ archived: true });
    expect(got.get(project.id)).toMatchObject({ archived: true, type: 'project' });
    expect(got.get(x.id)).toMatchObject({ archived: true });
    expect(got.get(y.id)).toMatchObject({ archived: true });
    expect(got.get(inY.id)).toMatchObject({
      archived: true,
      home: 'resources',
      folderId: y.id,
      homePath: [
        { id: x.id, title: `FX ${m}` },
        { id: y.id, title: `FY ${m}` },
      ],
    });
    expect(got.size).toBe(8);
    // a trashed space hides everything in it
    expect((await call('DELETE', `/api/spaces/${t.space}`, t.owner)).statusCode).toBe(204);
    expect(await find(t.owner, m)).toEqual([]);
  });

  it('home and folderId: Inbox, Resources root, Tasks, Calendar, folder, folder parent, project, area, archived', async () => {
    const t = await team('home');
    const m = marker();
    const mk = (path: string, title: string, extra: object = {}) =>
      create(t.editor, path, { spaceId: t.space, title: `${title} ${m}`, ...extra });
    const inbox = await mk('documents', 'inbox', { home: 'inbox' });
    const root = await mk('documents', 'root');
    const sentTask = await mk('tasks', 'sent');
    const sentEvent = await mk('events', 'sent-event', {
      startLocal: '2027-01-10T01:00',
      endLocal: '2027-01-10T02:00',
      timezone: 'Europe/Berlin',
    });
    const folder = await mk('folders', 'F');
    const sub = await mk('folders', 'S', { parentId: folder.id });
    const inFolder = await mk('documents', 'in-folder', { folderId: folder.id });
    const project = await mk('projects', 'proj');
    const area = await mk('areas', 'area');
    const archivedInbox = await mk('tasks', 'archived', {
      dueDate: '2020-01-02',
      status: 'done',
      home: 'inbox',
    });
    expect(
      (
        await call('POST', `/api/tasks/${archivedInbox.id}/archive`, t.editor, {
          baseVersion: archivedInbox.version,
        })
      ).statusCode,
    ).toBe(200);
    const got = new Map((await find(t.viewer, m)).map((h) => [h.id, h]));
    expect(got.get(inbox.id)).toMatchObject({ home: 'inbox', folderId: null });
    expect(got.get(root.id)).toMatchObject({ home: 'resources', folderId: null });
    expect(got.get(sentTask.id)).toMatchObject({ home: 'tasks', folderId: null, homePath: [] });
    expect(got.get(sentEvent.id)).toMatchObject({ home: 'calendar', folderId: null });
    expect(got.get(folder.id)).toMatchObject({ home: 'resources', folderId: null });
    expect(got.get(sub.id)).toMatchObject({ home: 'resources', folderId: folder.id });
    expect(got.get(inFolder.id)).toMatchObject({ home: 'resources', folderId: folder.id });
    expect(got.get(project.id)).toMatchObject({ home: 'project', folderId: null });
    expect(got.get(area.id)).toMatchObject({ home: 'area', folderId: null });
    expect(got.get(archivedInbox.id)).toMatchObject({
      home: 'inbox',
      folderId: null,
      archived: true,
      dueDate: '2020-01-02',
      done: true,
    });
    expect(got.size).toBe(10);
  });

  it('every space of the user, any role; never a space the user is not a member of', async () => {
    const t = await team('access');
    const m = marker();
    const stranger = await mint('access-stranger');
    const strangerSpace = (await me(stranger)).personalSpaceId;
    await create(stranger, 'documents', { spaceId: strangerSpace, title: `secret ${m}` });
    const team1 = await create(t.owner, 'tasks', { spaceId: t.space, title: `team ${m}` });
    const own = await create(t.viewer, 'documents', {
      spaceId: (await me(t.viewer)).personalSpaceId,
      title: `mine ${m}`,
    });
    // newest first across spaces; spaceId boosts that space first without filtering
    expect(ids(await find(t.viewer, m))).toEqual([own.id, team1.id]);
    expect(ids(await find(t.viewer, m, `&spaceId=${t.space}`))).toEqual([team1.id, own.id]);
    expect(ids(await find(t.viewer, m, `&spaceId=${strangerSpace}`))).toEqual([own.id, team1.id]);
    expect(ids(await find(t.viewer, m, `&spaceId=${t.space}`, 1))).toEqual([team1.id, own.id]);
    expect(titles(await find(stranger, m))).toEqual([`secret ${m}`]);
    expect(await find(t.editor, `secret ${m}`)).toEqual([]);
    // the boost works inside each pass: title matches of every space before text matches
    const body = await create(t.owner, 'documents', { spaceId: t.space, title: 'Body' });
    await adminQ('update documents set plain_text = $2 where id = $1', [body.id, `about ${m}`]);
    for (const limit of [1, 2, 100]) {
      expect(ids(await find(t.viewer, m, `&spaceId=${t.space}`, limit))).toEqual([
        team1.id,
        own.id,
        body.id,
      ]);
      expect(ids(await find(t.viewer, m, '', limit))).toEqual([own.id, team1.id, body.id]);
    }
    // a cursor of the text pass with a type, or of the title pass without one: 400
    const bad = (key: unknown[]) =>
      call(
        'GET',
        `/api/search?q=${m}&cursor=${Buffer.from(JSON.stringify(key)).toString('base64url')}`,
        t.viewer,
      );
    const at = '2026-12-16T10:00:00.000000Z';
    expect((await bad([1, 1, at, body.id, 'document', null])).statusCode).toBe(400);
    expect((await bad([0, 1, at, body.id, null, null])).statusCode).toBe(400);
    expect((await bad([0, 1, at, body.id, 'task'])).statusCode).toBe(400);
    expect((await bad([0, 1, at, body.id, 'task', null])).statusCode).toBe(200);
    // the cursor carries the boost space: another spaceId than the request's is 400
    expect((await bad([0, 1, at, body.id, 'task', t.space])).statusCode).toBe(400);
    const boosted = json(
      await call('GET', `/api/search?q=${m}&spaceId=${t.space}&limit=1`, t.viewer),
    ) as unknown as { nextCursor: string };
    const next = (extra: string) =>
      call('GET', `/api/search?q=${m}&limit=1&cursor=${boosted.nextCursor}${extra}`, t.viewer);
    expect((await next('')).statusCode).toBe(400);
    expect((await next(`&spaceId=${strangerSpace}`)).statusCode).toBe(400);
    expect((await next(`&spaceId=${t.space}`)).statusCode).toBe(200);
  });

  it('snippet: up to 160 characters around the first match, UTF-16 offsets', async () => {
    const t = await team('snip');
    const m = marker();
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'S' });
    const setText = (s: string) =>
      adminQ('update documents set plain_text = $2 where id = $1', [doc.id, s]);
    const one = async (q: string) => {
      const hits = await find(t.viewer, q);
      expect(hits).toHaveLength(1);
      return hits[0]!.snippet!;
    };
    // emoji and non-ASCII before the match: offsets count UTF-16 code units
    await setText(`😀 Ёлка ${m.toUpperCase()} 😀 конец`);
    let s = await one(m);
    expect(s.text).toBe(`😀 Ёлка ${m.toUpperCase()} 😀 конец`);
    expect(s.text.slice(s.match[0], s.match[1])).toBe(m.toUpperCase());
    expect(s.match).toEqual([8, 8 + m.length]);
    // a long text: a window around the first match, partial words dropped at the cut edges
    const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(' ');
    await setText(`${words(200, 'αλφα😀')} ${m}-first ${words(200, 'βήτα')} ${m}-second`);
    s = await one(`${m}-`);
    expect(Array.from(s.text).length).toBeLessThanOrEqual(160);
    expect(s.text.slice(s.match[0], s.match[1])).toBe(`${m}-`);
    expect(s.text).toContain(`${m}-first`);
    expect(s.text).not.toContain('second');
    expect(s.text.startsWith('αλφα😀')).toBe(true);
    expect(s.text.endsWith('βήτα')).toBe(true);
    expect(s.match[0]).toBeGreaterThan(50);
    // a query longer than the window: the window starts at the match and the match is clipped
    const long = 'ж'.repeat(170);
    await setText(`intro ${long} outro`);
    s = await one(long);
    expect(s.text).toBe('ж'.repeat(160));
    expect(s.match).toEqual([0, 160]);
    // the match at the start of a short text
    await setText(`${m} tail`);
    expect(await one(m)).toEqual({ text: `${m} tail`, match: [0, m.length] });
  });

  it('snippet absent for a text match whose position lower() cannot map', async () => {
    // lower() under an ICU collation turns 'İ' into two code points, so the match's offset in the
    // lowered text is not its offset in the text: the document is found, without a snippet. The
    // servers' libc collations keep the length; this test switches plain_text to ICU and back.
    const t = await team('nosnip');
    const m = marker();
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'N' });
    await adminQ('update documents set plain_text = $2 where id = $1', [doc.id, `İİ ${m} tail`]);
    await adminQ('alter table documents alter column plain_text type text collate "und-x-icu"');
    try {
      const hits = await find(t.viewer, m);
      expect(hits.map((h) => [h.id, h.snippet])).toEqual([[doc.id, undefined]]);
    } finally {
      await adminQ('alter table documents alter column plain_text type text collate "default"');
    }
    // with the default collation the same text has its snippet
    expect((await find(t.viewer, m))[0]!.snippet).toEqual({
      text: `İİ ${m} tail`,
      match: [3, 3 + m.length],
    });
  });

  it('a co-edited document text is found once stored (moved from collab)', async () => {
    const t = await team('cotext');
    const word = `вомбат${marker()}`;
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'Notes' });
    expect(await find(t.editor, word)).toEqual([]);
    // the collaboration server's store (collab_store_document) writes plain_text
    await adminQ(`select collab_store_document($1, '\\x00'::bytea, '[]'::jsonb, $2, now())`, [
      doc.id,
      `текст про ${word}`,
    ]);
    const hits = await find(t.editor, word.toUpperCase());
    expect(hits).toMatchObject([{ id: doc.id, snippet: { text: `текст про ${word}` } }]);
  });

  it('POST /api/items/resolve: statuses, input order, duplicates, validation, no data leak', async () => {
    const t = await team('res');
    const stranger = await mint('res-stranger');
    const strangerDoc = await create(stranger, 'documents', {
      spaceId: (await me(stranger)).personalSpaceId,
      title: 'Secret',
    });
    const ok = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Ok' });
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
    const arch = await create(t.editor, 'documents', { spaceId: t.space, title: 'Arch' });
    const trashed = await create(t.editor, 'documents', { spaceId: t.space, title: 'Gone' });
    const folder = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
    const inFolder = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'In F',
      folderId: folder.id,
    });
    const purged = await create(t.editor, 'documents', { spaceId: t.space, title: 'Purged' });
    expect(
      (await call('POST', `/api/documents/${arch.id}/archive`, t.editor, { baseVersion: 1 }))
        .statusCode,
    ).toBe(200);
    expect((await call('DELETE', `/api/documents/${trashed.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/folders/${folder.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/documents/${purged.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/trash/documents/${purged.id}`, t.owner)).statusCode).toBe(
      204,
    );
    const unknown = '00000000-0000-4000-8000-0000000000ff';
    const res = await call('POST', '/api/items/resolve', t.viewer, {
      ids: [
        ok.id,
        strangerDoc.id,
        arch.id,
        ok.id,
        trashed.id,
        inFolder.id,
        purged.id,
        unknown,
        area.id,
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      items: [
        { id: ok.id, status: 'ok', type: 'task', title: 'Ok', spaceId: t.space },
        { id: strangerDoc.id, status: 'no_access' },
        { id: arch.id, status: 'archived', type: 'document', title: 'Arch', spaceId: t.space },
        { id: ok.id, status: 'ok', type: 'task', title: 'Ok', spaceId: t.space },
        { id: trashed.id, status: 'trashed', type: 'document', title: 'Gone', spaceId: t.space },
        { id: inFolder.id, status: 'trashed', type: 'document', title: 'In F', spaceId: t.space },
        { id: purged.id, status: 'purged' },
        { id: unknown, status: 'purged' },
        { id: area.id, status: 'ok', type: 'area', title: 'Area', spaceId: t.space },
      ],
    });
    // a trashed space: its rows are trashed for its members
    expect((await call('DELETE', `/api/spaces/${t.space}`, t.owner)).statusCode).toBe(204);
    expect(json(await call('POST', '/api/items/resolve', t.owner, { ids: [ok.id] }))).toEqual({
      items: [{ id: ok.id, status: 'trashed', type: 'task', title: 'Ok', spaceId: t.space }],
    });
    for (const body of [
      {},
      { ids: [] },
      { ids: ['nope'] },
      { ids: Array(101).fill(ok.id) },
      { ids: [ok.id], more: 1 },
    ]) {
      expect(err(await call('POST', '/api/items/resolve', t.owner, body))).toEqual([
        400,
        { error: 'invalid_request' },
      ]);
    }
    // 100 ids (the maximum), all the same: 100 entries, each the full answer for that id
    const many = await call('POST', '/api/items/resolve', t.owner, { ids: Array(100).fill(ok.id) });
    expect(many.statusCode).toBe(200);
    const entries = (many.json() as { items: unknown[] }).items;
    expect(entries).toHaveLength(100);
    for (const entry of entries) {
      expect(entry).toEqual({
        id: ok.id,
        status: 'trashed',
        type: 'task',
        title: 'Ok',
        spaceId: t.space,
      });
    }
  });
});
