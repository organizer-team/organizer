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
import { sql } from 'kysely';
import { buildApp } from './app.js';
import { activeInList, liveFoldersCte, lockLive } from './content/store.js';
import { withUserTx } from './db/with-user-tx.js';
import { mapDbError } from './errors.js';
import { loadConfig } from './config.js';
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('para.db.test.ts');
const DB_NAME = 'organizer_api_para_test';
const LOGIN = 'organizer_api_para_test_login';
const PASSWORD = 'organizer-api-para-test-login';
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

describe.skipIf(!adminUrl)('PARA: projects, areas, folders, homes, moves (real database)', () => {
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

  /** The API's clock (`buildApp({ now })`): the wall clock unless a test fixes it (and restores it). */
  let clock: number | undefined;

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
      now: () => clock ?? Date.now(),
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

  const page = async (t: string, url: string) =>
    (await call('GET', url, t)).json() as { items: Obj[]; nextCursor: string | null };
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

  it('projects: create (deadline string, appended, areaIds), get, patch, complete, reopen, lists, move', async () => {
    const t = await team('proj');
    const a1 = await create(t.editor, 'areas', { spaceId: t.space, title: 'Health' });
    const a2 = await create(t.editor, 'areas', {
      spaceId: t.space,
      title: 'Work',
      description: 'd',
    });
    // 0011: each new card goes to the column with fewer cards (ties: left), appended there
    expect([a1.column, a1.position, a2.column, a2.position]).toEqual([0, 'a0', 1, 'a0']);
    const p1 = await create(t.editor, 'projects', {
      spaceId: t.space,
      title: 'Launch',
      deadline: '2027-03-01',
      areaIds: [a2.id, a1.id],
    });
    expect(p1).toMatchObject({
      spaceId: t.space,
      version: 1,
      title: 'Launch',
      description: '',
      deadline: '2027-03-01',
      status: 'active',
      completedAt: null,
      position: 'a0',
      createdBy: t.editorId,
    });
    const links = await q(
      `select area_id, project_position, area_position from project_areas where project_id = $1
        order by project_position`,
      [p1.id],
    );
    expect(links.rows).toEqual([
      { area_id: a2.id, project_position: 'a0', area_position: 'a0' },
      { area_id: a1.id, project_position: 'a1', area_position: 'a0' },
    ]);
    const p2 = await create(t.editor, 'projects', {
      spaceId: t.space,
      title: 'Second',
      areaIds: [a2.id],
    });
    expect([p2.column, p2.position]).toEqual([1, 'a0']);
    expect(
      (await q(`select area_position from project_areas where project_id = $1`, [p2.id])).rows,
    ).toEqual([{ area_position: 'a1' }]);
    const p3 = await create(t.editor, 'projects', { spaceId: t.space, title: 'Third' });
    expect(json(await call('GET', `/api/projects/${p1.id}`, t.viewer))).toEqual(p1);

    // areaIds: an unknown or trashed area is 404, an area of another of my spaces is 422; nothing created
    const other = await newSpace(t.editor, 'Other');
    const foreign = await create(t.editor, 'areas', { spaceId: other, title: 'Foreign' });
    const trashedArea = await create(t.editor, 'areas', { spaceId: t.space, title: 'Gone' });
    expect((await call('DELETE', `/api/areas/${trashedArea.id}`, t.editor)).statusCode).toBe(204);
    const before = (await q(`select count(*)::int as n from projects`)).rows[0];
    for (const [areaIds, expected] of [
      [[crypto.randomUUID()], [404, { error: 'not_found' }]],
      [[trashedArea.id], [404, { error: 'not_found' }]],
      [
        [a1.id, foreign.id],
        [422, { error: 'cross_space' }],
      ],
    ] as const) {
      const res = await call('POST', '/api/projects', t.editor, {
        spaceId: t.space,
        title: 'Bad',
        areaIds,
      });
      expect(err(res)).toEqual(expected);
    }
    expect((await q(`select count(*)::int as n from projects`)).rows[0]).toEqual(before);

    // validation, roles
    for (const body of [
      { spaceId: t.space, title: ' ' },
      { spaceId: t.space, title: 'x', deadline: '2027-02-30' },
      { spaceId: t.space, title: 'x', deadline: '2027-02-01T00:00:00Z' },
      { spaceId: t.space, title: 'x', status: 'completed' },
      { spaceId: t.space, title: 'x', description: 'x'.repeat(10001) },
    ]) {
      expect(err(await call('POST', '/api/projects', t.editor, body))).toEqual([
        400,
        { error: 'invalid_request' },
      ]);
    }
    expect(
      err(await call('POST', '/api/projects', t.viewer, { spaceId: t.space, title: 'x' })),
    ).toEqual([403, { error: 'forbidden' }]);
    const stranger = await mint('proj-stranger');
    expect(
      (await call('POST', '/api/projects', stranger, { spaceId: t.space, title: 'x' })).statusCode,
    ).toBe(404);
    expect((await call('GET', `/api/projects/${p1.id}`, stranger)).statusCode).toBe(404);

    // PATCH: deadline as a string; null clears it; status and position are not PATCH fields
    let res = await call('PATCH', `/api/projects/${p1.id}`, t.editor, {
      baseVersion: 1,
      deadline: '2027-04-15',
      description: 'Plan',
    });
    expect(json(res)).toMatchObject({ version: 2, deadline: '2027-04-15', description: 'Plan' });
    expect(
      (await q(`select deadline::text as d from projects where id = $1`, [p1.id])).rows[0],
    ).toEqual({ d: '2027-04-15' });
    res = await call('PATCH', `/api/projects/${p1.id}`, t.editor, {
      baseVersion: 2,
      status: 'completed',
    });
    expect(err(res)).toEqual([400, { error: 'invalid_request' }]);
    res = await call('PATCH', `/api/projects/${p1.id}`, t.editor, {
      baseVersion: 2,
      position: 'a5',
    });
    expect(err(res)).toEqual([400, { error: 'invalid_request' }]);
    // a stale edit of the same field is 409, of another field merges
    res = await call('PATCH', `/api/projects/${p1.id}`, t.editor, {
      baseVersion: 1,
      deadline: null,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'conflict', conflictingFields: ['deadline'] });
    res = await call('PATCH', `/api/projects/${p1.id}`, t.editor, {
      baseVersion: 1,
      title: 'Launch 2',
    });
    expect(json(res)).toMatchObject({ version: 3, title: 'Launch 2', deadline: '2027-04-15' });
    res = await call('PATCH', `/api/projects/${p1.id}`, t.viewer, { baseVersion: 3, title: 'v' });
    expect(err(res)).toEqual([403, { error: 'forbidden' }]);

    // complete / reopen with baseVersion
    res = await call('POST', `/api/projects/${p1.id}/complete`, t.editor, { baseVersion: 2 });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'conflict', conflictingFields: ['title'] });
    res = await call('POST', `/api/projects/${p1.id}/complete`, t.editor, { baseVersion: 9 });
    expect(err(res)).toEqual([422, { error: 'invalid_request' }]);
    res = await call('POST', `/api/projects/${p1.id}/complete`, t.viewer, { baseVersion: 3 });
    expect(err(res)).toEqual([403, { error: 'forbidden' }]);
    res = await call('POST', `/api/projects/${p1.id}/complete`, t.editor, { baseVersion: 3 });
    expect(json(res)).toMatchObject({
      version: 4,
      status: 'completed',
      completedAt: expect.any(String),
    });
    await sleep(5);
    res = await call('POST', `/api/projects/${p2.id}/complete`, t.editor, { baseVersion: 1 });
    expect(json(res)).toMatchObject({ status: 'completed' });
    // active by position; completed by completed_at desc
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/projects`)).items)).toEqual([p3.id]);
    expect(
      ids((await page(t.viewer, `/api/spaces/${t.space}/projects?status=active`)).items),
    ).toEqual([p3.id]);
    expect(
      ids(await allPages(t.viewer, `/api/spaces/${t.space}/projects?status=completed`, 1)),
    ).toEqual([p2.id, p1.id]);
    // a completed project cannot be reordered
    res = await call('POST', `/api/projects/${p1.id}/move`, t.editor, { position: 'a5' });
    expect(err(res)).toEqual([422, { error: 'invalid_request' }]);
    // reopen appends at the end of the shorter column of Active (0011: p3 is alone on the left)
    res = await call('POST', `/api/projects/${p1.id}/reopen`, t.editor, { baseVersion: 4 });
    expect(json(res)).toMatchObject({ version: 5, status: 'active', completedAt: null, column: 1 });
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/projects`)).items)).toEqual([
      p3.id,
      p1.id,
    ]);
    // reopening an active project changes nothing
    res = await call('POST', `/api/projects/${p1.id}/reopen`, t.editor, { baseVersion: 5 });
    expect(json(res)).toMatchObject({ version: 5 });

    // reorder (no baseVersion), invalid key, viewer
    res = await call('POST', `/api/projects/${p1.id}/move`, t.editor, {
      column: 0,
      position: 'Zz',
    });
    expect(json(res)).toMatchObject({ position: 'Zz', column: 0, version: 6 });
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/projects`)).items)).toEqual([
      p1.id,
      p3.id,
    ]);
    expect(
      err(await call('POST', `/api/projects/${p1.id}/move`, t.editor, { position: 'a00' })),
    ).toEqual([400, { error: 'invalid_position' }]);
    expect(
      err(await call('POST', `/api/projects/${p1.id}/move`, t.viewer, { position: 'a3' })),
    ).toEqual([403, { error: 'forbidden' }]);

    // trash hides it from the list and GET; restore brings it back
    expect((await call('DELETE', `/api/projects/${p3.id}`, t.viewer)).statusCode).toBe(403);
    expect((await call('DELETE', `/api/projects/${p3.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('GET', `/api/projects/${p3.id}`, t.editor)).statusCode).toBe(404);
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/projects`)).items)).toEqual([p1.id]);
    expect(json(await call('POST', `/api/projects/${p3.id}/restore`, t.editor))).toMatchObject({
      id: p3.id,
    });

    // history: revisions in API names; restore of the first version brings the deadline back
    const revs = await page(t.viewer, `/api/projects/${p1.id}/revisions`);
    // the two areaIds links of the create are link entries, after version 1 (same instant)
    expect(revs.items.map((r) => (r.kind === 'link' ? r.kind : r.version))).toEqual([
      6,
      5,
      4,
      3,
      2,
      'link',
      'link',
      1,
    ]);
    expect([...(revs.items[2]!.changedFields as string[])].sort()).toEqual([
      'completedAt',
      'status',
    ]);
    res = await call('GET', `/api/projects/${p1.id}/revisions/2`, t.viewer);
    expect(res.json()).toMatchObject({ snapshot: { deadline: '2027-04-15', version: 2 } });
    res = await call('POST', `/api/projects/${p1.id}/revisions/1/restore`, t.editor, {
      baseVersion: 6,
    });
    expect(json(res)).toMatchObject({
      version: 7,
      title: 'Launch',
      deadline: '2027-03-01',
      position: 'a0',
    });
    expect(res.json()).not.toHaveProperty('movedToInbox');
  });

  it('areas: create, list by position, patch, move, trash', async () => {
    const t = await team('area');
    const a = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
    const b = await create(t.editor, 'areas', { spaceId: t.space, title: 'B' });
    const c = await create(t.editor, 'areas', { spaceId: t.space, title: 'C' });
    // manual order (0011): column, position; a and c on the left, b on the right
    expect(ids(await allPages(t.viewer, `/api/spaces/${t.space}/areas`, 2))).toEqual([
      a.id,
      c.id,
      b.id,
    ]);
    let res = await call('POST', `/api/areas/${c.id}/move`, t.editor, { position: 'Z0' });
    expect(json(res)).toMatchObject({ position: 'Z0', version: 2 });
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/areas`)).items)).toEqual([
      c.id,
      a.id,
      b.id,
    ]);
    res = await call('PATCH', `/api/areas/${a.id}`, t.editor, {
      baseVersion: 1,
      description: 'Desc',
    });
    expect(json(res)).toMatchObject({ version: 2, description: 'Desc', title: 'A' });
    res = await call('PATCH', `/api/areas/${a.id}`, t.editor, { baseVersion: 1, position: 'a9' });
    expect(err(res)).toEqual([400, { error: 'invalid_request' }]);
    expect(
      err(await call('POST', '/api/areas', t.viewer, { spaceId: t.space, title: 'x' })),
    ).toEqual([403, { error: 'forbidden' }]);
    expect((await call('DELETE', `/api/areas/${b.id}`, t.editor)).statusCode).toBe(204);
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/areas`)).items)).toEqual([c.id, a.id]);
    expect((await call('GET', `/api/areas/${b.id}`, t.viewer)).statusCode).toBe(404);
    expect(
      (await call('GET', `/api/spaces/${t.space}/areas?cursor=bad!`, t.viewer)).statusCode,
    ).toBe(400);
    const stranger = await mint('area-stranger');
    expect((await call('GET', `/api/spaces/${t.space}/areas`, stranger)).statusCode).toBe(404);
  });

  it('folders: create, parent rules, depth, moves (cycle, depth, parent_trashed), tree, trash', async () => {
    const t = await team('fold');
    const root1 = await create(t.editor, 'folders', { spaceId: t.space, title: 'R1' });
    const root2 = await create(t.editor, 'folders', { spaceId: t.space, title: 'R2' });
    expect([root1.parentId, root1.position, root2.position]).toEqual([null, 'a0', 'a1']);
    const child = await create(t.editor, 'folders', {
      spaceId: t.space,
      title: 'C',
      parentId: root1.id,
    });
    expect(child).toMatchObject({ parentId: root1.id, position: 'a0' });

    // parent rules: unknown 404, other space 422, trashed 409; viewer 403
    const other = await newSpace(t.editor, 'Other');
    const foreign = await create(t.editor, 'folders', { spaceId: other, title: 'F' });
    const bin = await create(t.editor, 'folders', { spaceId: t.space, title: 'Bin' });
    expect((await call('DELETE', `/api/folders/${bin.id}`, t.editor)).statusCode).toBe(204);
    for (const [parentId, expected] of [
      [crypto.randomUUID(), [404, { error: 'not_found' }]],
      [foreign.id, [422, { error: 'cross_space' }]],
      [bin.id, [409, { error: 'parent_trashed' }]],
    ] as const) {
      expect(
        err(
          await call('POST', '/api/folders', t.editor, { spaceId: t.space, title: 'x', parentId }),
        ),
      ).toEqual(expected);
    }
    expect(
      err(await call('POST', '/api/folders', t.viewer, { spaceId: t.space, title: 'x' })),
    ).toEqual([403, { error: 'forbidden' }]);
    expect(
      err(
        await call('POST', '/api/folders', t.editor, {
          spaceId: t.space,
          title: 'x',
          position: 'a00',
        }),
      ),
    ).toEqual([400, { error: 'invalid_position' }]);

    // depth: 20 levels below the root, the 21st is 422
    let parent: string | null = null;
    const chain: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const f = await create(t.editor, 'folders', {
        spaceId: t.space,
        title: `L${i}`,
        parentId: parent,
      });
      chain.push(f.id);
      parent = f.id;
    }
    expect(
      err(
        await call('POST', '/api/folders', t.editor, {
          spaceId: t.space,
          title: 'L21',
          parentId: parent,
        }),
      ),
    ).toEqual([422, { error: 'folder_too_deep' }]);

    // moves: cycle, into itself, depth, trashed target, to the root; no baseVersion
    let res = await call('POST', `/api/folders/${root1.id}/move`, t.editor, { parentId: child.id });
    expect(err(res)).toEqual([422, { error: 'cycle' }]);
    res = await call('POST', `/api/folders/${root1.id}/move`, t.editor, { parentId: root1.id });
    expect(err(res)).toEqual([422, { error: 'cycle' }]);
    res = await call('POST', `/api/folders/${root1.id}/move`, t.editor, { parentId: chain[18] });
    expect(err(res)).toEqual([422, { error: 'folder_too_deep' }]);
    res = await call('POST', `/api/folders/${root1.id}/move`, t.editor, { parentId: bin.id });
    expect(err(res)).toEqual([409, { error: 'parent_trashed' }]);
    res = await call('POST', `/api/folders/${root1.id}/move`, t.viewer, { parentId: root2.id });
    expect(err(res)).toEqual([403, { error: 'forbidden' }]);
    res = await call('POST', `/api/folders/${root1.id}/move`, t.editor, { parentId: root2.id });
    expect(json(res)).toMatchObject({ parentId: root2.id, version: 2 });
    res = await call('POST', `/api/folders/${child.id}/move`, t.editor, {
      parentId: null,
      position: 'Z1',
    });
    expect(json(res)).toMatchObject({ parentId: null, position: 'Z1' });
    res = await call('POST', `/api/folders/${root1.id}/move`, t.editor, { parentId: null });
    expect(json(res)).toMatchObject({ parentId: null });
    // PATCH changes the title only
    res = await call('PATCH', `/api/folders/${root1.id}`, t.editor, {
      baseVersion: 1,
      title: 'Renamed',
    });
    expect(json(res)).toMatchObject({ title: 'Renamed' });
    res = await call('PATCH', `/api/folders/${root1.id}`, t.editor, {
      baseVersion: 4,
      parentId: null,
    });
    expect(err(res)).toEqual([400, { error: 'invalid_request' }]);

    // the tree hides a trashed folder and everything below it
    const tree = async () =>
      (
        (await call('GET', `/api/spaces/${t.space}/folders`, t.viewer)).json() as {
          folders: { id: string; parentId: string | null }[];
        }
      ).folders;
    expect((await tree()).map((f) => f.id)).toContain(chain[19]);
    expect((await call('DELETE', `/api/folders/${chain[0]}`, t.editor)).statusCode).toBe(204);
    const after = (await tree()).map((f) => f.id);
    for (const id of chain) expect(after).not.toContain(id);
    expect(after).not.toContain(bin.id);
    expect(after).toEqual(expect.arrayContaining([root1.id, root2.id, child.id]));
    // a folder below a trashed one is 404 and cannot be restored on its own: parent_trashed
    expect((await call('GET', `/api/folders/${chain[5]}`, t.viewer)).statusCode).toBe(404);
    await q(`update folders set deleted_at = now() where id = $1`, [chain[5]]);
    expect(err(await call('POST', `/api/folders/${chain[5]}/restore`, t.editor))).toEqual([
      409,
      { error: 'parent_trashed', folderId: chain[0], folderTitle: expect.any(String) },
    ]);
    expect((await call('POST', `/api/folders/${chain[0]}/restore`, t.editor)).statusCode).toBe(200);
    expect((await call('POST', `/api/folders/${chain[5]}/restore`, t.editor)).statusCode).toBe(200);
    expect((await tree()).map((f) => f.id)).toContain(chain[19]);
    // folder history: parentId in API names; restore brings the parent back
    const revs = await page(t.viewer, `/api/folders/${root1.id}/revisions`);
    expect(revs.items.find((r) => r.version === 2)).toMatchObject({ changedFields: ['parentId'] });
    res = await call('POST', `/api/folders/${root1.id}/revisions/2/restore`, t.editor, {
      baseVersion: 4,
    });
    expect(json(res)).toMatchObject({ parentId: root2.id, version: 5 });
  });

  it('item create rules: Inbox, Resources root, a folder; 404/409/422/400; linkTo checks', async () => {
    const t = await team('place');
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
    const inbox = await create(t.editor, 'tasks', { spaceId: t.space, title: 'In', home: 'inbox' });
    expect(inbox).toMatchObject({ home: 'inbox', folderId: null });
    // no place: the kind's home (ADR-037)
    expect(await create(t.editor, 'tasks', { spaceId: t.space, title: 'K' })).toMatchObject({
      home: 'tasks',
      folderId: null,
    });
    const rootDoc = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: '',
      home: 'resources',
    });
    expect(rootDoc).toMatchObject({ home: 'resources', folderId: null });
    // folders and items share one order at the root: the document follows the folder
    expect(rootDoc.position > f.position).toBe(true);
    const inF = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'E',
      folderId: f.id,
    });
    expect(inF).toMatchObject({ home: 'resources', folderId: f.id, position: 'a0' });
    const inF2 = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'T',
      home: 'resources',
      folderId: f.id,
    });
    expect(inF2).toMatchObject({ folderId: f.id, position: 'a1' });

    const other = await newSpace(t.editor, 'Other');
    const foreign = await create(t.editor, 'folders', { spaceId: other, title: 'X' });
    const bin = await create(t.editor, 'folders', { spaceId: t.space, title: 'Bin' });
    await call('DELETE', `/api/folders/${bin.id}`, t.editor);
    for (const [body, expected] of [
      [{ folderId: crypto.randomUUID() }, [404, { error: 'not_found' }]],
      [{ folderId: foreign.id }, [422, { error: 'cross_space' }]],
      [{ folderId: bin.id }, [409, { error: 'parent_trashed' }]],
      [{ home: 'inbox', folderId: f.id }, [400, { error: 'invalid_request' }]],
      [{ linkTo: [{ type: 'project', id: crypto.randomUUID() }] }, [404, { error: 'not_found' }]],
      [
        { home: 'inbox', linkTo: [{ type: 'project', id: crypto.randomUUID() }] },
        [400, { error: 'invalid_request' }],
      ],
      [
        { linkTo: [{ type: 'folder', id: crypto.randomUUID() }] },
        [400, { error: 'invalid_request' }],
      ],
    ] as const) {
      const res = await call('POST', '/api/documents', t.editor, {
        spaceId: t.space,
        title: 'x',
        ...body,
      });
      expect([body, ...err(res)]).toEqual([body, ...expected]);
    }
    // an empty linkTo is no link: the kind's home
    expect(
      await create(t.editor, 'documents', { spaceId: t.space, title: 'L', linkTo: [] }),
    ).toMatchObject({
      home: 'resources',
    });
    expect(
      (
        await q(
          `select count(*)::int as n from entities where space_id = $1 and kind = 'document' and title = 'x'`,
          [t.space],
        )
      ).rows[0],
    ).toEqual({ n: 0 });
  });

  it('item moves: Inbox, root, folder; positions; last write wins; a revision per move', async () => {
    const t = await team('move');
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
    const g = await create(t.editor, 'folders', { spaceId: t.space, title: 'G', parentId: f.id });
    const task = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'T',
      home: 'inbox',
    });
    let res = await call('POST', `/api/documents/${task.id}/move`, t.editor, { folderId: g.id });
    expect(json(res)).toMatchObject({
      home: 'resources',
      folderId: g.id,
      version: 2,
      position: 'a0',
    });
    res = await call('POST', `/api/documents/${task.id}/move`, t.editor, { home: 'resources' });
    expect(json(res)).toMatchObject({ home: 'resources', folderId: null, version: 3 });
    expect(json(res).position > f.position).toBe(true);
    res = await call('POST', `/api/documents/${task.id}/move`, t.editor, { home: 'inbox' });
    expect(json(res)).toMatchObject({ home: 'inbox', folderId: null, version: 4 });
    // the same home without a position: nothing changes
    res = await call('POST', `/api/documents/${task.id}/move`, t.editor, {});
    expect(json(res)).toMatchObject({ version: 4 });
    // every move is a revision (edit) with the home fields
    const revs = await page(t.viewer, `/api/documents/${task.id}/revisions`);
    expect(
      revs.items
        .slice(0, 3)
        .map((r) => [r.version, r.kind, [...(r.changedFields as string[])].sort()]),
    ).toEqual([
      [4, 'edit', ['home', 'position']],
      [3, 'edit', ['folderId', 'position']],
      [2, 'edit', ['folderId', 'home']],
    ]);
    // last write wins: two moves without baseVersion both apply
    res = await call('POST', `/api/documents/${task.id}/move`, t.editor, {
      folderId: f.id,
      position: 'a5',
    });
    expect(json(res)).toMatchObject({ folderId: f.id, position: 'a5', version: 5 });
    res = await call('POST', `/api/documents/${task.id}/move`, t.owner, { position: 'a7' });
    expect(json(res)).toMatchObject({ folderId: f.id, position: 'a7', version: 6 });
    // errors
    const bin = await create(t.editor, 'folders', { spaceId: t.space, title: 'Bin' });
    await call('DELETE', `/api/folders/${bin.id}`, t.editor);
    for (const [who, body, expected] of [
      [t.editor, { folderId: bin.id }, [409, { error: 'parent_trashed' }]],
      [t.editor, { folderId: crypto.randomUUID() }, [404, { error: 'not_found' }]],
      [t.editor, { position: 'a00' }, [400, { error: 'invalid_position' }]],
      [t.editor, { home: 'inbox', folderId: f.id }, [400, { error: 'invalid_request' }]],
      [t.editor, { baseVersion: 6 }, [400, { error: 'invalid_request' }]],
      [t.editor, { folderId: null }, [400, { error: 'invalid_request' }]],
      [t.viewer, { home: 'inbox' }, [403, { error: 'forbidden' }]],
    ] as const) {
      expect(err(await call('POST', `/api/documents/${task.id}/move`, who, body))).toEqual(
        expected,
      );
    }
    // another document moves the same way (tasks and events: content.db.test.ts, homes per kind)
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'D' });
    expect(
      json(await call('POST', `/api/documents/${doc.id}/move`, t.editor, { folderId: g.id })),
    ).toMatchObject({ home: 'resources', folderId: g.id });
    // moving an item into a trashed folder's subtree is refused; an item there is 404
    expect((await call('DELETE', `/api/folders/${f.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (await call('POST', `/api/documents/${doc.id}/move`, t.editor, { home: 'inbox' })).statusCode,
    ).toBe(404);
  });

  it('Inbox: newest arrival first, paginated, counts; trashed items hidden', async () => {
    const t = await team('inbox');
    const made: Obj[] = [];
    for (const [path, extra] of [
      ['tasks', {}],
      ['documents', {}],
      ['events', { timezone: 'UTC', startLocal: '2027-01-10T00:00', endLocal: '2027-01-10T00:00' }],
      ['tasks', {}],
      ['documents', {}],
    ] as const) {
      made.push(
        await create(t.editor, path, {
          spaceId: t.space,
          title: `${path}-${made.length}`,
          home: 'inbox',
          ...extra,
        }),
      );
      await sleep(3);
    }
    const order = [...made].reverse().map((x) => x.id);
    expect(ids(await allPages(t.viewer, `/api/spaces/${t.space}/inbox`, 2))).toEqual(order);
    const first = (await page(t.viewer, `/api/spaces/${t.space}/inbox`)).items;
    expect(first.map((x) => x.type)).toEqual(['document', 'task', 'event', 'document', 'task']);
    expect(first[0]).toMatchObject({ home: 'inbox', title: 'documents-4' });
    // unsent tasks without a due date are only in the Inbox: not in counts.tasks (capture-classify 3)
    expect(json(await call('GET', `/api/spaces/${t.space}/counts`, t.viewer))).toEqual({
      inbox: 5,
      inboxReady: 5,
      projects: 0,
      areas: 0,
      tasks: 0,
    });
    // moved out (to Tasks) and back: first again
    await call('POST', `/api/tasks/${made[0]!.id}/move`, t.editor, { home: 'tasks' });
    expect(json(await call('GET', `/api/spaces/${t.space}/counts`, t.viewer))).toEqual({
      inbox: 4,
      inboxReady: 4,
      projects: 0,
      areas: 0,
      tasks: 1,
    });
    await sleep(3);
    await call('POST', `/api/tasks/${made[0]!.id}/move`, t.editor, { home: 'inbox' });
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/inbox`)).items)[0]).toBe(made[0]!.id);
    // trashed items are hidden from the Inbox and the count
    await call('DELETE', `/api/documents/${made[4]!.id}`, t.editor);
    const now = ids((await page(t.viewer, `/api/spaces/${t.space}/inbox`)).items);
    expect(now).not.toContain(made[4]!.id);
    // an unsent task with a due date counts
    await call('PATCH', `/api/tasks/${made[3]!.id}`, t.editor, {
      baseVersion: made[3]!.version,
      dueDate: '2027-01-10',
    });
    expect(json(await call('GET', `/api/spaces/${t.space}/counts`, t.viewer))).toEqual({
      inbox: 4,
      inboxReady: 4,
      projects: 0,
      areas: 0,
      tasks: 1,
    });
    expect((await call('GET', `/api/spaces/${t.space}/inbox?cursor=x`, t.viewer)).statusCode).toBe(
      400,
    );
    const stranger = await mint('inbox-stranger');
    expect((await call('GET', `/api/spaces/${t.space}/inbox`, stranger)).statusCode).toBe(404);
    expect((await call('GET', `/api/spaces/${t.space}/counts`, stranger)).statusCode).toBe(404);
  });

  it('counts: active projects, active areas, open tasks; trashed, archived, completed, done excluded', async () => {
    const t = await team('counts4');
    const counts = async () => json(await call('GET', `/api/spaces/${t.space}/counts`, t.viewer));
    expect(await counts()).toEqual({ inbox: 0, inboxReady: 0, projects: 0, areas: 0, tasks: 0 });
    await create(t.editor, 'projects', { spaceId: t.space, title: 'P1' });
    const p2 = await create(t.editor, 'projects', { spaceId: t.space, title: 'P2' });
    const p3 = await create(t.editor, 'projects', { spaceId: t.space, title: 'P3' });
    const p4 = await create(t.editor, 'projects', { spaceId: t.space, title: 'P4' });
    await create(t.editor, 'areas', { spaceId: t.space, title: 'A1' });
    const a2 = await create(t.editor, 'areas', { spaceId: t.space, title: 'A2' });
    const a3 = await create(t.editor, 'areas', { spaceId: t.space, title: 'A3' });
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'todo' });
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'doing', status: 'in_progress' });
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'done', status: 'done' });
    const trashedTask = await create(t.editor, 'tasks', { spaceId: t.space, title: 'trashed' });
    const archivedTask = await create(t.editor, 'tasks', { spaceId: t.space, title: 'archived' });
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
    await create(t.editor, 'documents', { spaceId: t.space, title: 'under', folderId: f.id });
    await create(t.editor, 'documents', { spaceId: t.space, title: 'inbox', home: 'inbox' });
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'unsent', home: 'inbox' });
    // the Inbox counts every live item there; an unsent task without a date is not in tasks
    expect(await counts()).toEqual({ inbox: 2, inboxReady: 2, projects: 4, areas: 3, tasks: 4 });
    // completed, trashed and archived projects; trashed and archived areas
    expect(
      (await call('POST', `/api/projects/${p2.id}/complete`, t.editor, { baseVersion: p2.version }))
        .statusCode,
    ).toBe(200);
    expect((await call('DELETE', `/api/projects/${p3.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (await call('POST', `/api/projects/${p4.id}/archive`, t.editor, { baseVersion: p4.version }))
        .statusCode,
    ).toBe(200);
    expect((await call('DELETE', `/api/areas/${a2.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (await call('POST', `/api/areas/${a3.id}/archive`, t.editor, { baseVersion: a3.version }))
        .statusCode,
    ).toBe(200);
    // a trashed task, an archived task
    expect((await call('DELETE', `/api/tasks/${trashedTask.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (
        await call('POST', `/api/tasks/${archivedTask.id}/archive`, t.editor, {
          baseVersion: archivedTask.version,
        })
      ).statusCode,
    ).toBe(200);
    expect((await call('DELETE', `/api/folders/${f.id}`, t.editor)).statusCode).toBe(204);
    expect(await counts()).toEqual({ inbox: 2, inboxReady: 2, projects: 1, areas: 1, tasks: 2 });
    const stranger = await mint('counts4-stranger');
    expect((await call('GET', `/api/spaces/${t.space}/counts`, stranger)).statusCode).toBe(404);
  });

  it('counts with tz: open tasks overdue and due today in that zone; unknown tz 400', async () => {
    const t = await team('counts-tz');
    // a fixed clock: 22:30 UTC on 10 June 2026 is already 11 June in Auckland
    clock = Date.parse('2026-06-10T22:30:00Z');
    try {
      const today = '2026-06-10';
      const base = `/api/spaces/${t.space}/counts`;
      expect(json(await call('GET', `${base}?tz=UTC`, t.viewer))).toEqual({
        inbox: 0,
        inboxReady: 0,
        projects: 0,
        areas: 0,
        tasks: 0,
        tasksOverdue: 0,
        tasksToday: 0,
      });
      const mk = (title: string, extra: object) =>
        create(t.editor, 'tasks', { spaceId: t.space, title, ...extra });
      await mk('late', { dueDate: '2020-01-01' });
      await mk('late doing', { dueDate: '2020-01-02', status: 'in_progress' });
      await mk('late done', { dueDate: '2020-01-01', status: 'done' });
      await mk('today', { dueDate: today });
      await mk('later', { dueDate: '2099-01-01' });
      await mk('undated', {});
      const trashed = await mk('late trashed', { dueDate: '2020-01-01' });
      expect((await call('DELETE', `/api/tasks/${trashed.id}`, t.editor)).statusCode).toBe(204);
      expect(json(await call('GET', `${base}?tz=UTC`, t.viewer))).toMatchObject({
        tasks: 5,
        tasksOverdue: 2,
        tasksToday: 1,
      });
      // without tz the response is unchanged
      expect(json(await call('GET', base, t.viewer))).not.toHaveProperty('tasksOverdue');
      // in Auckland it is already the next day: the task due 10 June is overdue there
      expect(json(await call('GET', `${base}?tz=Pacific/Auckland`, t.viewer))).toMatchObject({
        tasksOverdue: 3,
        tasksToday: 0,
      });
      expect((await call('GET', `${base}?tz=Mars/Base`, t.viewer)).statusCode).toBe(400);
    } finally {
      clock = undefined;
    }
  });

  it('Inbox links: direct links to active projects and areas; trashed or archived ends not listed', async () => {
    const t = await team('inbox-links');
    const task = await create(t.editor, 'tasks', {
      spaceId: t.space,
      title: 'Linked',
      home: 'inbox',
    });
    const doc = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'Plain',
      home: 'inbox',
    });
    const p1 = await create(t.editor, 'projects', { spaceId: t.space, title: 'Trip' });
    const a1 = await create(t.editor, 'areas', { spaceId: t.space, title: 'Home' });
    const gone = await create(t.editor, 'projects', { spaceId: t.space, title: 'Gone' });
    const old = await create(t.editor, 'areas', { spaceId: t.space, title: 'Old' });
    for (const from of [
      { type: 'project', id: p1.id },
      { type: 'area', id: a1.id },
      { type: 'project', id: gone.id },
      { type: 'area', id: old.id },
    ]) {
      const res = await call('POST', '/api/links', t.editor, {
        from,
        to: { type: 'task', id: task.id },
      });
      expect(res.statusCode).toBe(201);
    }
    expect((await call('DELETE', `/api/projects/${gone.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (await call('POST', `/api/areas/${old.id}/archive`, t.editor, { baseVersion: old.version }))
        .statusCode,
    ).toBe(200);
    const items = (await page(t.viewer, `/api/spaces/${t.space}/inbox`)).items;
    const byId = new Map(items.map((i) => [i.id, i]));
    const links = byId.get(task.id)!.links as unknown[];
    expect(links).toHaveLength(2);
    expect(links).toEqual(
      expect.arrayContaining([
        { id: p1.id, title: 'Trip', kind: 'project' },
        { id: a1.id, title: 'Home', kind: 'area' },
      ]),
    );
    expect(byId.get(doc.id)!.links).toEqual([]);
  });

  it('Resources item entries carry their direct links to active projects and areas', async () => {
    const t = await team('res-links');
    const task = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'Filed',
      home: 'resources',
    });
    const doc = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'Plain',
      home: 'resources',
    });
    const a1 = await create(t.editor, 'areas', { spaceId: t.space, title: 'Home' });
    const old = await create(t.editor, 'areas', { spaceId: t.space, title: 'Old' });
    for (const from of [a1, old]) {
      expect(
        (
          await call('POST', '/api/links', t.editor, {
            from: { type: 'area', id: from.id },
            to: { type: 'document', id: task.id },
          })
        ).statusCode,
      ).toBe(201);
    }
    expect((await call('DELETE', `/api/areas/${old.id}`, t.editor)).statusCode).toBe(204);
    const items = (await page(t.viewer, `/api/spaces/${t.space}/resources`)).items;
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(task.id)!.links).toEqual([{ id: a1.id, title: 'Home', kind: 'area' }]);
    expect(byId.get(doc.id)!.links).toEqual([]);
  });

  it('Resources: folders and items in one order, paginated; trashed folders hide their content', async () => {
    const t = await team('res');
    const f1 = await create(t.editor, 'folders', { spaceId: t.space, title: 'F1' }); // a0
    const d1 = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'D1',
      home: 'resources',
    }); // a1
    const f2 = await create(t.editor, 'folders', { spaceId: t.space, title: 'F2' }); // a2
    const t1 = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'T1',
      home: 'resources',
      position: 'a0V',
    });
    const inside = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'In',
      folderId: f2.id,
    });
    const sub = await create(t.editor, 'folders', {
      spaceId: t.space,
      title: 'Sub',
      parentId: f2.id,
    });
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'Inbox only', home: 'inbox' });
    // tasks and events (Tasks, the Calendar) are never in Resources (0008)
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'In Tasks' });
    const root = await allPages(t.viewer, `/api/spaces/${t.space}/resources`, 2);
    expect(root.map((e) => [e.entry, e.id])).toEqual([
      ['folder', f1.id],
      ['item', t1.id],
      ['item', d1.id],
      ['folder', f2.id],
    ]);
    expect(root[1]).toMatchObject({ type: 'document', title: 'T1' });
    expect(root[0]).toMatchObject({ title: 'F1', parentId: null, folderCount: 0, itemCount: 0 });
    // folder cards count active subfolders and items directly inside (not trashed, not archived)
    const gone = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'Gone',
      folderId: f2.id,
    });
    const old = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'Old',
      folderId: f2.id,
    });
    const gf = await create(t.editor, 'folders', { spaceId: t.space, title: 'G', parentId: f2.id });
    await create(t.editor, 'documents', { spaceId: t.space, title: 'Deep', folderId: sub.id });
    expect((await call('DELETE', `/api/documents/${gone.id}`, t.editor)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/folders/${gf.id}`, t.editor)).statusCode).toBe(204);
    expect(
      (
        await call('POST', `/api/documents/${old.id}/archive`, t.editor, {
          baseVersion: old.version,
        })
      ).statusCode,
    ).toBe(200);
    const again = await allPages(t.viewer, `/api/spaces/${t.space}/resources`, 2);
    expect(again.find((e) => e.id === f2.id)).toMatchObject({ folderCount: 1, itemCount: 1 });
    const inF2 = (await page(t.viewer, `/api/spaces/${t.space}/resources?folderId=${f2.id}`)).items;
    expect(inF2.map((e) => [e.entry, e.id])).toEqual([
      ['item', inside.id],
      ['folder', sub.id],
    ]);
    // trashing F2 hides it from the root, and its folder list is 404 (also for its subfolder)
    expect((await call('DELETE', `/api/folders/${f2.id}`, t.editor)).statusCode).toBe(204);
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/resources`)).items)).toEqual([
      f1.id,
      t1.id,
      d1.id,
    ]);
    for (const id of [f2.id, sub.id, crypto.randomUUID()]) {
      const res = await call('GET', `/api/spaces/${t.space}/resources?folderId=${id}`, t.viewer);
      expect(err(res)).toEqual([404, { error: 'not_found' }]);
    }
    // the item lists hide the document under the trashed folder too
    expect(ids((await page(t.viewer, `/api/spaces/${t.space}/documents`)).items)).not.toContain(
      inside.id,
    );
    // a folder of another space is 404 here
    const other = await newSpace(t.editor, 'Other');
    const foreign = await create(t.editor, 'folders', { spaceId: other, title: 'X' });
    expect(
      (await call('GET', `/api/spaces/${t.space}/resources?folderId=${foreign.id}`, t.viewer))
        .statusCode,
    ).toBe(404);
  });

  it('restore of a version whose folder was deleted forever goes to the Inbox (movedToInbox)', async () => {
    const t = await team('purged');
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'Doomed' });
    const g = await create(t.editor, 'folders', { spaceId: t.space, title: 'Kept' });
    const task = await create(t.editor, 'documents', {
      spaceId: t.space,
      title: 'T',
      home: 'inbox',
    });
    await call('POST', `/api/documents/${task.id}/move`, t.editor, { folderId: f.id }); // v2
    await call('POST', `/api/documents/${task.id}/move`, t.editor, { folderId: g.id }); // v3
    await call('POST', `/api/documents/${task.id}/move`, t.editor, { home: 'inbox' }); // v4
    // a trashed folder that still exists: 409 parent_trashed
    await call('DELETE', `/api/folders/${g.id}`, t.editor);
    let res = await call('POST', `/api/documents/${task.id}/revisions/3/restore`, t.editor, {
      baseVersion: 4,
    });
    expect(err(res)).toEqual([409, { error: 'parent_trashed' }]);
    // deleted forever: restored into the Inbox
    await q(`update folders set deleted_at = now() - interval '40 days' where id = $1`, [f.id]);
    await q(`select purge_trash(interval '30 days')`);
    res = await call('PATCH', `/api/documents/${task.id}`, t.editor, {
      baseVersion: 4,
      title: 'T2',
    }); // v5
    expect(res.statusCode).toBe(200);
    res = await call('POST', `/api/documents/${task.id}/revisions/2/restore`, t.editor, {
      baseVersion: 5,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      home: 'inbox',
      folderId: null,
      title: 'T',
      version: 6,
      movedToInbox: true,
    });
    // a normal restore carries no movedToInbox
    res = await call('POST', `/api/documents/${task.id}/revisions/5/restore`, t.editor, {
      baseVersion: 6,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty('movedToInbox');
  });

  it("restore of a task or event version from a folder (before 0008) goes to its kind's home", async () => {
    const t = await team('oldhome');
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'Old' });
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
    expect(
      (await call('PATCH', `/api/tasks/${task.id}`, t.editor, { baseVersion: 1, title: 'T2' }))
        .statusCode,
    ).toBe(200);
    // the version 1 snapshot as the migration left it: in a folder of Resources
    await q(
      `update revisions set snapshot = snapshot || jsonb_build_object('home', 'resources', 'folder_id', $2::text)
        where entity_id = $1 and version = 1`,
      [task.id, f.id],
    );
    await call('DELETE', `/api/folders/${f.id}`, t.editor);
    const res = await call('POST', `/api/tasks/${task.id}/revisions/1/restore`, t.editor, {
      baseVersion: 2,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ home: 'tasks', folderId: null, title: 'T', version: 3 });
    expect(res.json()).not.toHaveProperty('movedToInbox');
  });

  it('two concurrent folder moves cannot form a cycle or exceed 20 levels (advisory lock)', async () => {
    const t = await team('race');
    const folder = async (title: string, parentId: string | null = null) =>
      (await create(t.editor, 'folders', { spaceId: t.space, title, parentId })).id;
    const a = await folder('A');
    const b = await folder('B');
    const chain = async (p: string, n: number) => {
      const out = [await folder(`${p}1`)];
      for (let i = 2; i <= n; i++) out.push(await folder(`${p}${i}`, out.at(-1)!));
      return out;
    };
    const x = await chain('X', 8);
    const y = await chain('Y', 8);
    const z = await chain('Z', 8);

    /** tx1 runs `first` and holds its transaction; tx2 runs `second` meanwhile; then tx1 commits. */
    async function race(first: [string, unknown[]], second: [string, unknown[]]) {
      const c1 = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
      const c2 = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
      await c1.connect();
      await c2.connect();
      try {
        await c1.query('begin');
        await c1.query(...first);
        await c2.query('begin');
        const pending = c2.query(...second).then(
          () => null,
          (e: { code?: string; constraint?: string }) => [e.code, e.constraint],
        );
        await sleep(300);
        // tx2 is blocked on the advisory lock, not finished
        const waiting = await c1.query(
          `select count(*)::int as n from pg_locks
            where locktype = 'advisory' and not granted
              and database = (select oid from pg_database where datname = current_database())`,
        );
        expect(waiting.rows[0]).toEqual({ n: 1 });
        await c1.query('commit');
        const result = await pending;
        await c2.query(result === null ? 'commit' : 'rollback');
        return result;
      } finally {
        await c1.end();
        await c2.end();
      }
    }

    const move = 'update folders set parent_id = $2 where id = $1';
    // A under B and B under A at the same time: the second is a cycle
    expect(await race([move, [a, b]], [move, [b, a]])).toEqual(['23514', 'cycle']);
    // Y (8 levels) under X8 and Z (8 levels) under Y8: each alone fits, together 24 levels
    expect(await race([move, [y[0], x[7]]], [move, [z[0], y[7]]])).toEqual([
      '23514',
      'folder_too_deep',
    ]);
    const { rows } = await q(`select id, parent_id from folders where id = any($1::uuid[])`, [
      [a, b, z[0]],
    ]);
    const parents = Object.fromEntries(
      rows.map((r: { id: string; parent_id: string | null }) => [r.id, r.parent_id]),
    );
    expect(parents).toEqual({ [a]: b, [b]: null, [z[0]!]: null });
  });

  it('restore of a folder version whose parent was deleted forever goes to the root (movedToRoot)', async () => {
    const t = await team('root');
    const p = await create(t.editor, 'folders', { spaceId: t.space, title: 'P' });
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F', parentId: p.id }); // v1
    await call('POST', `/api/folders/${f.id}/move`, t.editor, { parentId: null }); // v2
    await call('PATCH', `/api/folders/${f.id}`, t.editor, { baseVersion: 2, title: 'F2' }); // v3
    await q(`update folders set deleted_at = now() - interval '40 days' where id = $1`, [p.id]);
    await q(`select purge_trash(interval '30 days')`);
    let res = await call('POST', `/api/folders/${f.id}/revisions/1/restore`, t.editor, {
      baseVersion: 3,
    });
    expect([res.statusCode, res.json()]).toEqual([
      200,
      expect.objectContaining({ parentId: null, title: 'F', version: 4, movedToRoot: true }),
    ]);
    expect(res.json()).not.toHaveProperty('movedToInbox');
    // viewers cannot restore a folder version
    res = await call('POST', `/api/folders/${f.id}/revisions/3/restore`, t.viewer, {
      baseVersion: 4,
    });
    expect(err(res)).toEqual([403, { error: 'forbidden' }]);
    res = await call('POST', `/api/folders/${f.id}/revisions/3/restore`, t.editor, {
      baseVersion: 4,
    });
    expect(json(res)).toMatchObject({ title: 'F2', version: 5 });
    expect(res.json()).not.toHaveProperty('movedToRoot');
  });

  it('two concurrent API folder moves through lockLive: one applies, the other is 422 cycle, no deadlock', async () => {
    const t = await team('race2');
    const a = (await create(t.editor, 'folders', { spaceId: t.space, title: 'A' })).id;
    const b = (await create(t.editor, 'folders', { spaceId: t.space, title: 'B' })).id;
    const appDb = createDb(urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD }));
    try {
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      let lockedA!: () => void;
      const aLocked = new Promise<void>((r) => (lockedA = r));
      let lockedB!: () => void;
      const bLocked = new Promise<void>((r) => (lockedB = r));
      const move = (
        id: string,
        parent: string,
        locked: () => void,
        other: Promise<void>,
        hold: boolean,
      ) =>
        withUserTx(appDb, t.editorId, async (trx) => {
          await lockLive(trx, 'folder', id);
          locked();
          await other; // both rows locked before either update
          await sql`update folders set parent_id = ${parent} where id = ${id}`.execute(trx);
          if (hold) await released;
        }).then(
          () => 'ok',
          (e: unknown) => {
            const mapped = mapDbError(e);
            return mapped
              ? `${mapped.status} ${mapped.code}`
              : `unmapped ${(e as { code?: string }).code}`;
          },
        );
      const first = move(a, b, lockedA, bLocked, true);
      const second = (async () => {
        await aLocked;
        // B is locked while A's update runs (its FK check needs KEY SHARE on B), then B's update
        // waits for the advisory lock that A's transaction holds
        const r = move(
          b,
          a,
          lockedB,
          sleep(150).then(() => undefined),
          false,
        );
        return r;
      })();
      await sleep(400);
      release();
      expect([await first, await second]).toEqual(['ok', '422 cycle']);
    } finally {
      await appDb.destroy();
    }
    const { rows } = await q(`select id, parent_id from folders where id = any($1::uuid[])`, [
      [a, b],
    ]);
    expect(
      Object.fromEntries(
        rows.map((r: { id: string; parent_id: string | null }) => [r.id, r.parent_id]),
      ),
    ).toEqual({ [a]: b, [b]: null });
  });

  it('activeInList agrees with item_is_active and folder_state', async () => {
    const t = await team('agree');
    const top = await create(t.editor, 'folders', { spaceId: t.space, title: 'Top' });
    const mid = await create(t.editor, 'folders', {
      spaceId: t.space,
      title: 'Mid',
      parentId: top.id,
    });
    const leaf = await create(t.editor, 'folders', {
      spaceId: t.space,
      title: 'Leaf',
      parentId: mid.id,
    });
    const live = await create(t.editor, 'folders', { spaceId: t.space, title: 'Live' });
    // documents: the only items in folders (0008)
    const docs = [
      await create(t.editor, 'documents', { spaceId: t.space, title: 'inbox', home: 'inbox' }),
      await create(t.editor, 'documents', { spaceId: t.space, title: 'root', home: 'resources' }),
      await create(t.editor, 'documents', { spaceId: t.space, title: 'leaf', folderId: leaf.id }),
      await create(t.editor, 'documents', { spaceId: t.space, title: 'live', folderId: live.id }),
      await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'trashed',
        folderId: live.id,
      }),
    ];
    await call('DELETE', `/api/documents/${docs[4]!.id}`, t.editor);
    await call('DELETE', `/api/folders/${mid.id}`, t.editor);
    const adminDb = createDb(urlFor(adminUrl!, DB_NAME));
    try {
      const items = await sql<{ id: string; list: boolean; fn: boolean }>`
        ${liveFoldersCte(t.space)}
        select t.id, ${activeInList('document')} as list, item_is_active('document', t.id) as fn
          from documents t where t.space_id = ${t.space}`.execute(adminDb);
      expect(items.rows).toHaveLength(5);
      for (const r of items.rows) expect([r.id, r.list]).toEqual([r.id, r.fn]);
      expect(items.rows.filter((r) => r.list).length).toBe(3);
      const folders = await sql<{ id: string; list: boolean; fn: boolean }>`
        ${liveFoldersCte(t.space)}
        select t.id, ${activeInList('folder')} as list, folder_state(t.id) = 'live' as fn
          from folders t where t.space_id = ${t.space}`.execute(adminDb);
      expect(folders.rows).toHaveLength(4);
      for (const r of folders.rows) expect([r.id, r.list]).toEqual([r.id, r.fn]);
      expect(
        folders.rows
          .filter((r) => r.list)
          .map((r) => r.id)
          .sort(),
      ).toEqual([top.id, live.id].sort());
    } finally {
      await adminDb.destroy();
    }
  });

  it('more errors: areas, folders, projects (409, 400, 403, 404, 422), non-members, area history', async () => {
    const t = await team('errs');
    const stranger = await mint('errs-stranger');
    const a = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
    const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
    // PATCH conflicts on the same field
    await call('PATCH', `/api/areas/${a.id}`, t.editor, { baseVersion: 1, title: 'A2' });
    let res = await call('PATCH', `/api/areas/${a.id}`, t.owner, { baseVersion: 1, title: 'A3' });
    expect([res.statusCode, res.json()]).toEqual([
      409,
      expect.objectContaining({ error: 'conflict', conflictingFields: ['title'] }),
    ]);
    await call('PATCH', `/api/folders/${f.id}`, t.editor, { baseVersion: 1, title: 'F2' });
    res = await call('PATCH', `/api/folders/${f.id}`, t.owner, { baseVersion: 1, title: 'F3' });
    expect([res.statusCode, res.json()]).toEqual([
      409,
      expect.objectContaining({ error: 'conflict', conflictingFields: ['title'] }),
    ]);
    // area move
    expect(
      err(await call('POST', `/api/areas/${a.id}/move`, t.editor, { position: 'a00' })),
    ).toEqual([400, { error: 'invalid_position' }]);
    expect(
      err(await call('POST', `/api/areas/${a.id}/move`, t.viewer, { position: 'a5' })),
    ).toEqual([403, { error: 'forbidden' }]);
    // area history: revisions and restore
    const revs = await page(t.viewer, `/api/areas/${a.id}/revisions`);
    expect(revs.items.map((r) => [r.version, r.changedFields])).toEqual([
      [2, ['title']],
      [1, []],
    ]);
    res = await call('POST', `/api/areas/${a.id}/revisions/1/restore`, t.editor, {
      baseVersion: 2,
    });
    expect(json(res)).toMatchObject({ title: 'A', version: 3 });
    await call('DELETE', `/api/areas/${a.id}`, t.editor);
    expect(
      err(await call('POST', `/api/areas/${a.id}/move`, t.editor, { position: 'a5' })),
    ).toEqual([404, { error: 'not_found' }]);
    // complete / reopen of a trashed or invisible project
    const p = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
    for (const who of [stranger]) {
      expect(
        err(await call('POST', `/api/projects/${p.id}/complete`, who, { baseVersion: 1 })),
      ).toEqual([404, { error: 'not_found' }]);
    }
    await call('DELETE', `/api/projects/${p.id}`, t.editor);
    for (const op of ['complete', 'reopen']) {
      expect(
        err(await call('POST', `/api/projects/${p.id}/${op}`, t.editor, { baseVersion: 2 })),
      ).toEqual([404, { error: 'not_found' }]);
    }
    // folder move into an unknown, invisible or other-space parent
    const other = await newSpace(t.editor, 'Other');
    const foreign = await create(t.editor, 'folders', { spaceId: other, title: 'X' });
    const theirs = await newSpace(stranger, 'Theirs');
    const hidden = await create(stranger, 'folders', { spaceId: theirs, title: 'H' });
    for (const [parentId, expected] of [
      [crypto.randomUUID(), [404, { error: 'not_found' }]],
      [hidden.id, [404, { error: 'not_found' }]],
      [foreign.id, [422, { error: 'cross_space' }]],
    ] as const) {
      expect(err(await call('POST', `/api/folders/${f.id}/move`, t.editor, { parentId }))).toEqual(
        expected,
      );
    }
    // non-members get 404 on the space lists
    for (const path of ['projects', 'resources', 'folders', 'areas', 'inbox', 'counts']) {
      const r = await call('GET', `/api/spaces/${t.space}/${path}`, stranger);
      expect([path, ...err(r)]).toEqual([path, 404, { error: 'not_found' }]);
    }
  });
});
