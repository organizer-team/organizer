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
import type { KyselyPlugin } from 'kysely';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('list-sorts.db.test.ts');
const DB_NAME = 'organizer_api_sorts_test';
const LOGIN = 'organizer_api_sorts_test_login';
const PASSWORD = 'organizer-api-sorts-test-login';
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

describe.skipIf(!adminUrl)('list sorts and card data: projects, areas (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let app: FastifyInstance;
  /** The same API over a Kysely that counts every query it runs (no N+1 check). */
  let countingApp: FastifyInstance;
  let queries = 0;
  const counter: KyselyPlugin = {
    transformQuery: (args) => args.node,
    transformResult: async (args) => {
      queries += 1;
      return args.result;
    },
  };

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
      now: () => clock,
    });
    countingApp = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl).withPlugin(counter),
      now: () => clock,
    });
  });

  afterAll(async () => {
    await app?.close();
    await countingApp?.close();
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

  const link = async (
    t: string,
    from: { type: string; id: string },
    to: { type: string; id: string },
  ) => {
    const res = await call('POST', '/api/links', t, { from, to });
    expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
  };
  const dayOffset = (base: string, days: number) =>
    new Date(Date.parse(`${base}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  /**
   * The list cards' clock (`buildApp({ now })`): a fixed time, never the wall clock, so `today`
   * cannot change during the run. A test that moves it restores it.
   */
  const NOW = Date.parse('2026-06-10T15:00:00Z');
  let clock = NOW;
  const today = new Date(NOW).toISOString().slice(0, 10);
  const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  /** Expected ids by a key, ties by id, in a direction; null keys last in both directions. */
  function expectedOrder<T extends { id: string }>(
    rows: T[],
    key: (r: T) => string | null,
    desc: boolean,
  ): string[] {
    const withKey = rows.filter((r) => key(r) !== null);
    const without = rows.filter((r) => key(r) === null);
    const cmp = (a: T, b: T) => {
      const ka = key(a)!;
      const kb = key(b)!;
      return (ka < kb ? -1 : ka > kb ? 1 : 0) || byId(a.id, b.id);
    };
    withKey.sort(cmp);
    without.sort((a, b) => byId(a.id, b.id));
    if (desc) {
      withKey.reverse();
      without.reverse();
    }
    return [...withKey, ...without].map((r) => r.id);
  }
  /** lower(title) in byte order (the database's lower() equals JS for these ASCII titles). */
  const titleKey = (r: Obj) => r.title.toLowerCase();

  describe('projects and areas: sorts', () => {
    let t: Awaited<ReturnType<typeof team>>;
    const pr: Obj[] = [];
    const ar: Obj[] = [];
    let done: Obj[] = [];

    beforeAll(async () => {
      t = await team('sorts');
      for (const [title, deadline] of [
        ['beta', '2027-03-01'],
        ['Alpha', null],
        ['alpha', '2027-01-15'],
        ['Zed', null],
        ['gamma', '2027-01-15'],
      ] as const) {
        pr.push(await create(t.editor, 'projects', { spaceId: t.space, title, deadline }));
      }
      for (const title of ['delta', 'Charlie', 'bravo', 'charlie', 'Echo']) {
        ar.push(await create(t.editor, 'areas', { spaceId: t.space, title }));
      }
      // activity in another order than creation: touch the first ones again
      for (const o of [pr[1]!, pr[0]!, ar[2]!, ar[0]!]) {
        const kind = pr.includes(o) ? 'projects' : 'areas';
        const res = await call('PATCH', `/api/${kind}/${o.id}`, t.editor, {
          baseVersion: o.version,
          description: 'touched',
        });
        expect(res.statusCode).toBe(200);
        Object.assign(o, res.json());
      }
      // two completed projects (not in the Active group)
      done = [
        await create(t.editor, 'projects', { spaceId: t.space, title: 'Done A' }),
        await create(t.editor, 'projects', { spaceId: t.space, title: 'Done B' }),
      ];
      for (const d of done) {
        const res = await call('POST', `/api/projects/${d.id}/complete`, t.editor, {
          baseVersion: 1,
        });
        expect(res.statusCode).toBe(200);
      }
    });

    const keyOf = {
      // 0011: the manual order is card column, then position
      manual: (r: Obj) => `${r.column as number}|${r.position}`,
      deadline: (r: Obj) => r.deadline as string | null,
      title: titleKey,
      updated: (r: Obj) => r.activityAt as string,
      created: (r: Obj) => r.createdAt as string,
    } as const;

    it('projects: every sort and order, paged across pages, deadline undated last', async () => {
      // the timestamps in the API are milliseconds: check they are distinct (else the expectation is ambiguous)
      for (const k of ['updated', 'created'] as const) {
        expect(new Set(pr.map(keyOf[k])).size).toBe(pr.length);
      }
      for (const sort of ['manual', 'deadline', 'title', 'updated', 'created'] as const) {
        for (const order of ['asc', 'desc'] as const) {
          const want = expectedOrder(pr, keyOf[sort], sort !== 'manual' && order === 'desc');
          for (const limit of [2, 100]) {
            const got = ids(
              await allPages(
                t.viewer,
                `/api/spaces/${t.space}/projects?sort=${sort}&order=${order}`,
                limit,
              ),
            );
            expect([sort, order, limit, got]).toEqual([sort, order, limit, want]);
          }
        }
      }
      const names = async (query: string) =>
        (await allPages(t.viewer, `/api/spaces/${t.space}/projects?${query}`, 2)).map(
          (p) => p.title,
        );
      expect((await names('sort=deadline')).slice(-2).sort()).toEqual(['Alpha', 'Zed']);
      expect((await names('sort=deadline&order=desc')).slice(-2).sort()).toEqual(['Alpha', 'Zed']);
      expect((await names('sort=deadline&order=desc'))[0]).toBe('beta');
      // case-insensitive title order
      const titles = await names('sort=title');
      expect(titles.slice(2)).toEqual(['beta', 'gamma', 'Zed']);
      expect(titles.slice(0, 2).sort()).toEqual(['Alpha', 'alpha']);
      // updated = activityAt: the touched ones are newest
      expect((await names('sort=updated&order=desc')).slice(0, 2)).toEqual(['beta', 'Alpha']);
      // the default is manual (position)
      expect(ids(await allPages(t.viewer, `/api/spaces/${t.space}/projects`, 2))).toEqual(
        expectedOrder(pr, keyOf.manual, false),
      );
    });

    it('completed projects: always newest completion first, sort and order ignored', async () => {
      const want = [done[1]!.id, done[0]!.id];
      for (const query of [
        '',
        '&sort=title&order=desc',
        '&sort=deadline',
        '&sort=created&order=asc',
      ]) {
        expect(
          ids(
            await allPages(t.viewer, `/api/spaces/${t.space}/projects?status=completed${query}`, 1),
          ),
        ).toEqual(want);
      }
    });

    it('areas: every sort and order, paged across pages; deadline is 400', async () => {
      for (const sort of ['manual', 'title', 'updated', 'created'] as const) {
        for (const order of ['asc', 'desc'] as const) {
          const want = expectedOrder(ar, keyOf[sort], sort !== 'manual' && order === 'desc');
          for (const limit of [2, 100]) {
            const got = ids(
              await allPages(
                t.viewer,
                `/api/spaces/${t.space}/areas?sort=${sort}&order=${order}`,
                limit,
              ),
            );
            expect([sort, order, limit, got]).toEqual([sort, order, limit, want]);
          }
        }
      }
      const titles = (await allPages(t.viewer, `/api/spaces/${t.space}/areas?sort=title`, 2)).map(
        (a) => a.title,
      );
      expect(titles[0]).toBe('bravo');
      expect(titles.slice(1, 3).sort()).toEqual(['Charlie', 'charlie']);
      expect(titles.slice(3)).toEqual(['delta', 'Echo']);
      expect(
        err(await call('GET', `/api/spaces/${t.space}/areas?sort=deadline`, t.viewer)),
      ).toEqual([400, { error: 'invalid_request' }]);
    });

    it('a cursor of another sort or order is 400; manual ignores order', async () => {
      const cursorOf = async (path: string, query: string) =>
        (
          (
            await call('GET', `/api/spaces/${t.space}/${path}?limit=1&${query}`, t.viewer)
          ).json() as {
            nextCursor: string;
          }
        ).nextCursor;
      for (const path of ['projects', 'areas']) {
        const title = await cursorOf(path, 'sort=title');
        const created = await cursorOf(path, 'sort=created&order=desc');
        const manual = await cursorOf(path, '');
        for (const query of [
          `sort=created&cursor=${title}`,
          `sort=title&order=desc&cursor=${title}`,
          `sort=created&cursor=${created}`,
          `sort=updated&order=desc&cursor=${created}`,
          `cursor=${title}`,
          `sort=title&cursor=${manual}`,
          'sort=position',
          'order=up',
          'cursor=@@@',
        ]) {
          const res = await call('GET', `/api/spaces/${t.space}/${path}?${query}`, t.viewer);
          expect([path, query, ...err(res)]).toEqual([
            path,
            query,
            400,
            { error: 'invalid_request' },
          ]);
        }
        // order is ignored for manual: a manual cursor works with order=desc too
        const res = await call(
          'GET',
          `/api/spaces/${t.space}/${path}?order=desc&cursor=${manual}`,
          t.viewer,
        );
        expect(res.statusCode).toBe(200);
      }
      // a completed-list cursor does not fit the Active list and the other way round
      const doneCursor = await cursorOf('projects', 'status=completed');
      const activeCursor = await cursorOf('projects', 'sort=title');
      for (const query of [`cursor=${doneCursor}`, `status=completed&cursor=${activeCursor}`]) {
        const res = await call('GET', `/api/spaces/${t.space}/projects?${query}`, t.viewer);
        expect([query, ...err(res)]).toEqual([query, 400, { error: 'invalid_request' }]);
      }
    });
  });

  describe('card columns (0011)', () => {
    let t: Awaited<ReturnType<typeof team>>;
    const move = (kind: string, id: string, body: object) =>
      call('POST', `/api/${kind}/${id}/move`, t.editor, body);
    const manualIds = async (kind: string, limit = 100) =>
      ids(await allPages(t.viewer, `/api/spaces/${t.space}/${kind}`, limit));

    beforeAll(async () => {
      t = await team('cols');
    });

    it('create appends to the column with fewer cards (ties: left); lists return column', async () => {
      for (const kind of ['projects', 'areas']) {
        const made: Obj[] = [];
        for (const title of ['one', 'two', 'three']) {
          made.push(await create(t.editor, kind, { spaceId: t.space, title }));
        }
        expect(made.map((o) => o.column)).toEqual([0, 1, 0]);
        // move "two" to the left: right is now empty, so the next card goes right
        expect((await move(kind, made[1]!.id, { column: 0 })).statusCode).toBe(200);
        const next = await create(t.editor, kind, { spaceId: t.space, title: 'four' });
        expect(next.column).toBe(1);
        const list = await allPages(t.viewer, `/api/spaces/${t.space}/${kind}`, 100);
        expect(list.map((o) => [o.title, o.column])).toEqual([
          ['one', 0],
          ['three', 0],
          ['two', 0],
          ['four', 1],
        ]);
      }
    });

    it('move: column alone appends to it, column with position, position alone; bad bodies 400', async () => {
      const list = await allPages(t.viewer, `/api/spaces/${t.space}/areas`, 100);
      const [one, three, two, four] = list;
      // column only: appended after the last card of the right column
      let res = await move('areas', one!.id, { column: 1 });
      expect(res.statusCode).toBe(200);
      const moved = json(res);
      expect(moved.column).toBe(1);
      expect(moved.position > four!.position).toBe(true);
      expect(await manualIds('areas')).toEqual([three!.id, two!.id, four!.id, one!.id]);
      // column and position: to the top of the left column
      const top = 'Zz'; // before every 'a…' key
      expect(top < three!.position).toBe(true);
      res = await move('areas', four!.id, { column: 0, position: top });
      expect([res.statusCode, json(res).column, json(res).position]).toEqual([200, 0, top]);
      expect(await manualIds('areas')).toEqual([four!.id, three!.id, two!.id, one!.id]);
      // position alone keeps the column
      res = await move('areas', one!.id, { position: 'a0' });
      expect([res.statusCode, json(res).column]).toEqual([200, 1]);
      for (const body of [
        {},
        { column: 2 },
        { column: '1' },
        { column: null },
        { position: '!' },
      ]) {
        const r = await move('areas', one!.id, body);
        expect([JSON.stringify(body), r.statusCode]).toEqual([JSON.stringify(body), 400]);
      }
      // a viewer cannot move
      res = await call('POST', `/api/areas/${one!.id}/move`, t.viewer, { column: 0 });
      expect(res.statusCode).toBe(403);
    });

    it('reopen appends to the shorter column; a completed project cannot be moved', async () => {
      const before = await allPages(t.viewer, `/api/spaces/${t.space}/projects`, 100);
      // projects: one, three, two (left) and four (right)
      const done = before[0]!;
      let res = await call('POST', `/api/projects/${done.id}/complete`, t.editor, {
        baseVersion: done.version,
      });
      expect(res.statusCode).toBe(200);
      const completed = json(res);
      res = await move('projects', done.id, { column: 1 });
      expect(err(res)).toEqual([422, { error: 'invalid_request' }]);
      // now left has 2 (three, two), right 1 (four): reopening goes right, at its end
      res = await call('POST', `/api/projects/${done.id}/reopen`, t.editor, {
        baseVersion: completed.version,
      });
      expect(res.statusCode).toBe(200);
      expect(json(res).column).toBe(1);
      expect((await manualIds('projects')).at(-1)).toBe(done.id);
    });

    it('manual order is column, position, id; the cursor crosses the column boundary', async () => {
      for (const kind of ['projects', 'areas']) {
        const all = await allPages(t.viewer, `/api/spaces/${t.space}/${kind}`, 100);
        const want = expectedOrder(all, (r) => `${r.column as number}|${r.position}`, false);
        expect(ids(all)).toEqual(want);
        expect(all.some((r) => r.column === 0) && all.some((r) => r.column === 1)).toBe(true);
        for (const limit of [1, 2, 3]) expect(await manualIds(kind, limit)).toEqual(want);
      }
      // a manual cursor from before the columns (key = position only) is 400
      const any = (await allPages(t.viewer, `/api/spaces/${t.space}/areas`, 100))[0]!;
      const old = Buffer.from(JSON.stringify(['manual', 'asc', any.position, any.id])).toString(
        'base64url',
      );
      const res = await call('GET', `/api/spaces/${t.space}/areas?cursor=${old}`, t.viewer);
      expect(err(res)).toEqual([400, { error: 'invalid_request' }]);
    });

    it('an archived area or project cannot change its column (409 archived)', async () => {
      for (const kind of ['areas', 'projects']) {
        const a = await create(t.editor, kind, { spaceId: t.space, title: 'Archived' });
        const res = await call('POST', `/api/${kind}/${a.id}/archive`, t.editor, {
          baseVersion: a.version,
        });
        expect(res.statusCode).toBe(200);
        const other = a.column === 0 ? 1 : 0;
        for (const body of [{ column: other, position: a.position }, { column: other }]) {
          expect([kind, ...err(await move(kind, a.id, body))]).toEqual([
            kind,
            409,
            { error: 'archived' },
          ]);
        }
      }
    });

    it('other sorts ignore the columns', async () => {
      for (const kind of ['projects', 'areas']) {
        const all = await allPages(t.viewer, `/api/spaces/${t.space}/${kind}`, 100);
        for (const order of ['asc', 'desc'] as const) {
          const want = expectedOrder(all, titleKey, order === 'desc');
          for (const limit of [1, 100]) {
            const got = await allPages(
              t.viewer,
              `/api/spaces/${t.space}/${kind}?sort=title&order=${order}`,
              limit,
            );
            expect(ids(got)).toEqual(want);
          }
        }
      }
    });
  });

  describe('include=openTasks: card data', () => {
    let t: Awaited<ReturnType<typeof team>>;
    let p1: Obj;
    let p2: Obj;
    let pDone: Obj;
    let a1: Obj;
    let a2: Obj;
    let aArchived: Obj;
    const open: Obj[] = [];

    interface CardTask {
      id: string;
      title: string;
      dueDate: string | null;
      overdue: boolean;
      isRoutine: boolean;
    }
    interface Card extends Obj {
      openTasks: CardTask[];
      openTaskCount: number;
      docCount: number;
      upcomingEventCount: number;
      areas?: { id: string; title: string }[];
      projects?: { id: string; title: string; deadline: string | null }[];
    }
    const cards = async (path: string, query = '', token?: string) => {
      const res = await call(
        'GET',
        `/api/spaces/${t.space}/${path}?include=openTasks${query.includes('&tz=') ? '' : '&tz=UTC'}${query}`,
        token ?? t.viewer,
      );
      expect(res.statusCode).toBe(200);
      return (res.json() as { items: Card[] }).items;
    };

    beforeAll(async () => {
      t = await team('cards');
      a1 = await create(t.editor, 'areas', { spaceId: t.space, title: 'A1' });
      a2 = await create(t.editor, 'areas', { spaceId: t.space, title: 'A2' });
      aArchived = await create(t.editor, 'areas', { spaceId: t.space, title: 'A archived' });
      p1 = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'P1',
        deadline: '2027-06-01',
        areaIds: [a2.id, a1.id, aArchived.id],
      });
      p2 = await create(t.editor, 'projects', { spaceId: t.space, title: 'P2', areaIds: [a1.id] });
      pDone = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'P done',
        areaIds: [a1.id],
      });
      let res = await call('POST', `/api/projects/${pDone.id}/complete`, t.editor, {
        baseVersion: 1,
      });
      expect(res.statusCode).toBe(200);
      res = await call('POST', `/api/areas/${aArchived.id}/archive`, t.editor, { baseVersion: 1 });
      expect(res.statusCode).toBe(200);

      const onP1 = [{ type: 'project', id: p1.id }];
      // 12 open tasks on P1: overdue, today, upcoming, undated, one routine, one in progress
      const specs: [string, string | null, object][] = [
        ['undated 1', null, {}],
        ['upcoming +5', dayOffset(today, 5), {}],
        ['overdue -3', dayOffset(today, -3), {}],
        ['today', today, { status: 'in_progress' }],
        ['undated 2', null, {}],
        ['overdue -1', dayOffset(today, -1), {}],
        ['routine +2', dayOffset(today, 2), { repeatRule: 'FREQ=DAILY' }],
        ['upcoming +9', dayOffset(today, 9), {}],
        ['upcoming +7', dayOffset(today, 7), {}],
        ['undated 3', null, {}],
        ['upcoming +1', dayOffset(today, 1), {}],
        ['upcoming +3', dayOffset(today, 3), {}],
      ];
      for (const [title, dueDate, extra] of specs) {
        open.push(
          await create(t.editor, 'tasks', {
            spaceId: t.space,
            title,
            dueDate,
            linkTo: onP1,
            ...extra,
          }),
        );
      }
      // excluded from P1: done, archived, trashed, under a trashed folder, under an archived folder
      await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'done',
        status: 'done',
        linkTo: onP1,
      });
      const archived = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'archived',
        linkTo: onP1,
      });
      expect(
        (await call('POST', `/api/tasks/${archived.id}/archive`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
      const trashed = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'trashed',
        linkTo: onP1,
      });
      expect((await call('DELETE', `/api/tasks/${trashed.id}`, t.editor)).statusCode).toBe(204);
      const ft = await create(t.editor, 'folders', { spaceId: t.space, title: 'Trashed folder' });
      const fa = await create(t.editor, 'folders', { spaceId: t.space, title: 'Archived folder' });
      for (const f of [ft, fa]) {
        // a document hidden by its folder (tasks are never in folders, 0008)
        const doc = await create(t.editor, 'documents', {
          spaceId: t.space,
          title: 'in folder',
          folderId: f.id,
        });
        await link(t.editor, { type: 'project', id: p1.id }, { type: 'document', id: doc.id });
      }
      expect((await call('DELETE', `/api/folders/${ft.id}`, t.editor)).statusCode).toBe(204);
      expect(
        (await call('POST', `/api/folders/${fa.id}/archive`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
      // A1: one task of its own; P1's tasks are not on A1's card (only direct links)
      await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'area task',
        linkTo: [{ type: 'area', id: a1.id }],
      });
      // documents: two on P1 (one also on A1), one trashed
      await create(t.editor, 'documents', { spaceId: t.space, title: 'd1', linkTo: onP1 });
      await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'd2',
        linkTo: [...onP1, { type: 'area', id: a1.id }],
      });
      const d3 = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'd3',
        linkTo: onP1,
      });
      expect((await call('DELETE', `/api/documents/${d3.id}`, t.editor)).statusCode).toBe(204);
      // events on P1: a weekly series started in the past (counts once), a future one, a past one
      const ev = (title: string, start: string, rrule?: string) =>
        create(t.editor, 'events', {
          spaceId: t.space,
          title,
          startLocal: `${start}T10:00`,
          endLocal: `${start}T11:00`,
          timezone: 'UTC',
          linkTo: onP1,
          ...(rrule === undefined ? {} : { rrule }),
        });
      await ev('weekly', dayOffset(today, -30), 'FREQ=WEEKLY');
      await ev('future', dayOffset(today, 4));
      await ev('past', dayOffset(today, -2));
      await ev('ended series', dayOffset(today, -30), 'FREQ=DAILY;COUNT=3');
    });

    it('project card: open tasks by due date (overdue, upcoming, undated), cap 10, counts, areas', async () => {
      const items = await cards('projects');
      const c1 = items.find((p) => p.id === p1.id)!;
      const sorted = [...open].sort(
        (a, b) =>
          String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')) ||
          byId(a.id, b.id),
      );
      expect(c1.openTaskCount).toBe(12);
      expect(c1.openTasks).toEqual(
        sorted.slice(0, 10).map((o) => ({
          id: o.id,
          title: o.title,
          dueDate: o.dueDate,
          overdue: o.dueDate !== null && (o.dueDate as string) < today,
          isRoutine: o.title === 'routine +2',
        })),
      );
      expect(c1.openTasks.slice(0, 3).map((o) => [o.title, o.overdue])).toEqual([
        ['overdue -3', true],
        ['overdue -1', true],
        ['today', false],
      ]);
      expect(c1.openTasks.find((o) => o.title === 'routine +2')!.isRoutine).toBe(true);
      expect(c1.openTasks.at(-1)!.title.startsWith('undated')).toBe(true);
      expect(c1.docCount).toBe(2);
      expect(c1.upcomingEventCount).toBe(2);
      // linked areas in the project's link order; the archived one is left out
      expect(c1.areas).toEqual([
        { id: a2.id, title: 'A2' },
        { id: a1.id, title: 'A1' },
      ]);
      const c2 = items.find((p) => p.id === p2.id)!;
      expect(c2).toMatchObject({
        openTasks: [],
        openTaskCount: 0,
        docCount: 0,
        upcomingEventCount: 0,
        areas: [{ id: a1.id, title: 'A1' }],
      });
      // the project fields are still there
      expect(c1).toMatchObject({ title: 'P1', deadline: '2027-06-01', status: 'active' });
      // completed projects get card data too
      const doneCards = await cards('projects', '&status=completed');
      expect(doneCards.map((p) => [p.id, p.openTaskCount, p.areas])).toEqual([
        [pDone.id, 0, [{ id: a1.id, title: 'A1' }]],
      ]);
    });

    it('area card: only direct links; active, not completed projects with deadline', async () => {
      const items = await cards('areas');
      expect(ids(items)).toEqual([a1.id, a2.id]);
      const c1 = items.find((a) => a.id === a1.id)!;
      expect(c1.openTaskCount).toBe(1);
      expect(c1.openTasks.map((o) => [o.title, o.dueDate, o.overdue, o.isRoutine])).toEqual([
        ['area task', null, false, false],
      ]);
      expect(c1.docCount).toBe(1);
      expect(c1.upcomingEventCount).toBe(0);
      expect(c1.projects).toEqual([
        { id: p1.id, title: 'P1', deadline: '2027-06-01' },
        { id: p2.id, title: 'P2', deadline: null },
      ]);
      expect(items.find((a) => a.id === a2.id)!.projects).toEqual([
        { id: p1.id, title: 'P1', deadline: '2027-06-01' },
      ]);
    });

    it('tz: overdue follows the date in tz; without include the shape is unchanged; bad values 400', async () => {
      // a zone whose date is tomorrow (UTC+14 at 15:00 UTC) or yesterday (UTC-12 at 05:00 UTC)
      const cases = [
        [Date.parse(`${today}T15:00:00Z`), 'Pacific/Kiritimati', dayOffset(today, 1)],
        [Date.parse(`${today}T05:00:00Z`), 'Etc/GMT%2B12', dayOffset(today, -1)],
      ] as const;
      try {
        for (const [at, tz, local] of cases) {
          clock = at;
          const c1 = (await cards('projects', `&tz=${tz}`)).find((p) => p.id === p1.id)!;
          expect([tz, c1.openTasks.filter((o) => o.overdue).map((o) => o.title)]).toEqual([
            tz,
            ['overdue -3', 'overdue -1', 'today'].filter((title) => {
              const due = {
                'overdue -3': dayOffset(today, -3),
                'overdue -1': dayOffset(today, -1),
              }[title];
              return (due ?? today) < local;
            }),
          ]);
        }
      } finally {
        clock = NOW;
      }
      for (const path of ['projects', 'areas']) {
        const res = await call('GET', `/api/spaces/${t.space}/${path}`, t.viewer);
        const item = (res.json() as { items: Record<string, unknown>[] }).items[0]!;
        for (const key of [
          'openTasks',
          'openTaskCount',
          'docCount',
          'upcomingEventCount',
          'areas',
          'projects',
        ]) {
          expect([path, key, key in item]).toEqual([path, key, false]);
        }
        for (const query of [
          'include=tasks',
          'include=openTasks',
          'include=openTasks&tz=Mars%2FBase',
          `include=openTasks&tz=${'x'.repeat(65)}`,
        ]) {
          const r = await call('GET', `/api/spaces/${t.space}/${path}?${query}`, t.viewer);
          expect([path, query, ...err(r)]).toEqual([
            path,
            query,
            400,
            { error: 'invalid_request' },
          ]);
        }
      }
    });

    it('tz: upcomingEventCount counts from local midnight in tz', async () => {
      // 10:00 UTC on 15 January 2030: Amsterdam (UTC+1) midnight is 14 January 23:00 UTC
      clock = Date.parse('2030-01-15T10:00:00Z');
      try {
        const u = await team('cards-tz');
        const p = await create(u.editor, 'projects', { spaceId: u.space, title: 'P' });
        // 14 January 23:30–23:45 UTC = 15 January 00:30–00:45 in Amsterdam: today there, yesterday in UTC
        await create(u.editor, 'events', {
          spaceId: u.space,
          title: 'late',
          startLocal: '2030-01-14T23:30',
          endLocal: '2030-01-14T23:45',
          timezone: 'UTC',
          linkTo: [{ type: 'project', id: p.id }],
        });
        const countIn = async (tz: string) => {
          const res = await call(
            'GET',
            `/api/spaces/${u.space}/projects?include=openTasks&tz=${tz}`,
            u.viewer,
          );
          expect(res.statusCode).toBe(200);
          const items = (res.json() as { items: Card[] }).items;
          return items.find((x) => x.id === p.id)!.upcomingEventCount;
        };
        expect(await countIn('Europe%2FAmsterdam')).toBe(1);
        expect(await countIn('UTC')).toBe(0);
      } finally {
        clock = NOW;
      }
    });

    it('access: a non-member gets 404; every member role sees the same counts; links never cross spaces', async () => {
      // Links are same-space only (composite FKs, t5_link_check) and RLS grants a whole space, so a
      // member reads every linked row of the space and a non-member reads nothing: the only leak would
      // be a list for a space the caller cannot see, which is 404.
      const stranger = await mint('cards-stranger');
      await newSpace(stranger, 'Stranger');
      for (const path of ['projects', 'areas']) {
        const r = await call(
          'GET',
          `/api/spaces/${t.space}/${path}?include=openTasks&tz=UTC`,
          stranger,
        );
        expect([path, ...err(r)]).toEqual([path, 404, { error: 'not_found' }]);
      }
      const strip = (xs: Card[]) =>
        xs.map((c) => [c.id, c.openTaskCount, c.docCount, c.upcomingEventCount]);
      const viewerCards = strip(await cards('projects', '', t.viewer));
      expect(strip(await cards('projects', '', t.owner))).toEqual(viewerCards);
      expect(strip(await cards('projects', '', t.editor))).toEqual(viewerCards);
    });

    it('no N+1: the number of queries does not depend on the page size', async () => {
      // five more projects and areas, each with linked tasks, documents and areas
      for (let i = 0; i < 5; i++) {
        const a = await create(t.editor, 'areas', { spaceId: t.space, title: `N area ${i}` });
        const p = await create(t.editor, 'projects', {
          spaceId: t.space,
          title: `N project ${i}`,
          areaIds: [a.id],
        });
        for (const to of [
          { type: 'project', id: p.id },
          { type: 'area', id: a.id },
        ]) {
          await create(t.editor, 'tasks', { spaceId: t.space, title: `n${i}`, linkTo: [to] });
          await create(t.editor, 'documents', { spaceId: t.space, title: `n${i}`, linkTo: [to] });
        }
      }
      const count = async (url: string) => {
        queries = 0;
        const res = await countingApp.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${t.viewer}` },
        });
        expect(res.statusCode).toBe(200);
        return { n: queries, items: (res.json() as { items: unknown[] }).items.length };
      };
      for (const path of ['projects', 'areas']) {
        const base = `/api/spaces/${t.space}/${path}`;
        const one = await count(`${base}?include=openTasks&tz=UTC&limit=1`);
        const five = await count(`${base}?include=openTasks&tz=UTC&limit=5`);
        const all = await count(`${base}?include=openTasks&tz=UTC&sort=title`);
        const plain = await count(`${base}?limit=5`);
        expect([path, one.items, five.items]).toEqual([path, 1, 5]);
        expect(all.items).toBeGreaterThan(5);
        expect([path, five.n, all.n]).toEqual([path, one.n, one.n]);
        // the card data is exactly one more query
        expect([path, five.n - plain.n]).toEqual([path, 1]);
      }
    });
  });
});
