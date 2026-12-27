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
const adminUrl = dbTestAdminUrl('tasks.db.test.ts');
const DB_NAME = 'organizer_api_tasks_test';
const LOGIN = 'organizer_api_tasks_test_login';
const PASSWORD = 'organizer-api-tasks-test-login';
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

describe.skipIf(!adminUrl)(
  'tasks: columns, assignees, former members, the Tasks view (real database)',
  () => {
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
      version: number;
      title: string;
      [k: string]: unknown;
    }
    interface Entry {
      id: string;
      title: string;
      status: string;
      done: boolean;
      dueDate: string | null;
      home: string;
      folderId: string | null;
      homePath: { id: string; title: string }[];
      assignee: { id: string; name: string; former: boolean } | null;
      description: string;
      links: { id: string; title: string; kind: string }[];
      version: number;
      createdAt: string;
      updatedAt: string;
    }
    const json = (res: { json: () => unknown }) => res.json() as Obj;

    async function create(t: string, path: string, body: object): Promise<Obj> {
      const res = await call('POST', `/api/${path}`, t, body);
      expect([path, res.statusCode, res.json()]).toEqual([path, 201, expect.anything()]);
      return json(res);
    }

    /** Every page of the Tasks view (`limit` per page), checking each page's size. */
    async function list(t: string, space: string, query = '', limit = 100): Promise<Entry[]> {
      const out: Entry[] = [];
      let cursor: string | null = null;
      do {
        const sep = query ? `&${query}` : '';
        const url: string = `/api/spaces/${space}/tasks?limit=${limit}${sep}${cursor ? `&cursor=${cursor}` : ''}`;
        const res = await call('GET', url, t);
        expect([url, res.statusCode]).toEqual([url, 200]);
        const page = res.json() as { items: Entry[]; nextCursor: string | null };
        expect(page.items.length).toBeLessThanOrEqual(limit);
        out.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return out;
    }
    const ids = (entries: Entry[]) => entries.map((e) => e.id);

    it('create and patch: dueDate, status, plain description, assignee; old fields rejected', async () => {
      const t = await team('cols');
      const task = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'T',
        dueDate: '2027-03-01',
        status: 'in_progress',
        description: 'Plain\ntext',
        assigneeId: t.editorId,
      });
      expect(task).toMatchObject({
        dueDate: '2027-03-01',
        status: 'in_progress',
        done: false,
        description: 'Plain\ntext',
        assigneeId: t.editorId,
      });
      expect(task).not.toHaveProperty('dueAt');
      let res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
        baseVersion: 1,
        dueDate: null,
        assigneeId: t.viewerId,
        status: 'done',
      });
      expect(json(res)).toMatchObject({
        version: 2,
        dueDate: null,
        assigneeId: t.viewerId,
        status: 'done',
        done: true,
      });
      expect(json(res).completedAt).not.toBeNull();
      expect(json(res).completedBy).toBe(t.editorId);
      res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
        baseVersion: 2,
        status: 'todo',
        assigneeId: null,
      });
      expect(json(res)).toMatchObject({
        version: 3,
        completedAt: null,
        completedBy: null,
        assigneeId: null,
      });
      res = await call('GET', `/api/tasks/${task.id}`, t.editor);
      expect(json(res).completedBy).toBeNull();

      // validation: 400 before anything is written
      const bad: object[] = [
        { dueAt: '2027-03-01T00:00:00Z' },
        { dueDate: '2027-03-01T00:00:00Z' },
        { dueDate: '2027-02-30' },
        { status: 'cancelled' },
        { description: 'x'.repeat(10001) },
        { description: [] },
        { assigneeId: 'me' },
      ];
      for (const b of bad) {
        const c = await call('POST', '/api/tasks', t.editor, {
          spaceId: t.space,
          title: 'x',
          ...b,
        });
        expect([b, c.statusCode, c.json()]).toEqual([b, 400, { error: 'invalid_request' }]);
        const p = await call('PATCH', `/api/tasks/${task.id}`, t.editor, { baseVersion: 3, ...b });
        expect([b, p.statusCode, p.json()]).toEqual([b, 400, { error: 'invalid_request' }]);
      }
      expect(
        json(
          await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
            baseVersion: 3,
            description: 'y'.repeat(10000),
          }),
        ).version,
      ).toBe(4);

      // a non-member assignee: 422 not_a_member (create and patch), nothing written
      const stranger = await mint('cols-stranger');
      const strangerId = (await me(stranger)).id;
      res = await call('POST', '/api/tasks', t.editor, {
        spaceId: t.space,
        title: 'x',
        assigneeId: strangerId,
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'not_a_member' }]);
      res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
        baseVersion: 4,
        assigneeId: strangerId,
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'not_a_member' }]);
      expect(json(await call('GET', `/api/tasks/${task.id}`, t.viewer)).version).toBe(4);

      // personal space: only its owner can be assigned
      const personal = (await me(t.owner)).personalSpaceId;
      expect(
        (
          await create(t.owner, 'tasks', {
            spaceId: personal,
            title: 'Mine',
            assigneeId: t.ownerId,
          })
        ).assigneeId,
      ).toBe(t.ownerId);
      res = await call('POST', '/api/tasks', t.owner, {
        spaceId: personal,
        title: 'x',
        assigneeId: t.editorId,
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'not_a_member' }]);

      // conflict check on dueDate and assigneeId (FIELD_COLUMNS)
      res = await call('PATCH', `/api/tasks/${task.id}`, t.owner, {
        baseVersion: 4,
        dueDate: '2027-04-01',
      });
      expect(json(res).version).toBe(5);
      res = await call('PATCH', `/api/tasks/${task.id}`, t.editor, {
        baseVersion: 4,
        dueDate: '2027-05-01',
        assigneeId: t.editorId,
      });
      expect([
        res.statusCode,
        (res.json() as { conflictingFields: string[] }).conflictingFields,
      ]).toEqual([409, ['dueDate']]);
      // history names the new fields
      res = await call('GET', `/api/tasks/${task.id}/revisions?limit=1`, t.viewer);
      expect(
        (res.json() as { items: { changedFields: string[] }[] }).items[0]!.changedFields,
      ).toEqual(['dueDate']);
      res = await call('GET', `/api/tasks/${task.id}/revisions/2`, t.viewer);
      expect((res.json() as { snapshot: Obj }).snapshot).toMatchObject({
        dueDate: null,
        assigneeId: t.viewerId,
      });
    });

    it('former members: kept as assignee, listed with ?former=true, removed on rejoin', async () => {
      const t = await team('former');
      const leaver = await mint('former-leaver');
      const leaverId = (await me(leaver)).id;
      const inv = await invite(t.owner, t.space, 'former-leaver@example.com', 'editor');
      expect(
        (await call('POST', '/api/invites/accept', leaver, { token: inv.token })).statusCode,
      ).toBe(200);
      const task = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Theirs',
        assigneeId: leaverId,
      });
      let res = await call('GET', `/api/spaces/${t.space}/members?former=true`, t.viewer);
      expect([res.statusCode, res.json()]).toEqual([200, { members: [] }]);
      // removed by the owner
      expect(
        (await call('DELETE', `/api/spaces/${t.space}/members/${leaverId}`, t.owner)).statusCode,
      ).toBe(204);
      expect(json(await call('GET', `/api/tasks/${task.id}`, t.viewer))).toMatchObject({
        assigneeId: leaverId,
        version: 1,
      });
      // the editor leaves on their own
      expect(
        (await call('DELETE', `/api/spaces/${t.space}/members/${t.editorId}`, t.editor)).statusCode,
      ).toBe(204);
      res = await call('GET', `/api/spaces/${t.space}/members?former=true`, t.viewer);
      expect(res.statusCode).toBe(200);
      const formers = (
        res.json() as { members: { userId: string; name: string; email: string; leftAt: string }[] }
      ).members;
      expect(formers.map((m) => m.userId)).toEqual([t.editorId, leaverId]);
      expect(formers[1]).toMatchObject({
        name: 'former-leaver',
        email: 'former-leaver@example.com',
      });
      expect(Date.parse(formers[0]!.leftAt)).toBeGreaterThanOrEqual(Date.parse(formers[1]!.leftAt));
      // the current members are unchanged without `former`
      res = await call('GET', `/api/spaces/${t.space}/members?former=false`, t.viewer);
      expect(
        (res.json() as { members: { userId: string }[] }).members.map((m) => m.userId).sort(),
      ).toEqual([t.ownerId, t.viewerId].sort());
      res = await call('GET', `/api/spaces/${t.space}/members?former=yes`, t.viewer);
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
      // a former member cannot read the list
      res = await call('GET', `/api/spaces/${t.space}/members?former=true`, leaver);
      expect(res.statusCode).toBe(404);

      // the task stays editable; the former assignee cannot be set on another task
      res = await call('PATCH', `/api/tasks/${task.id}`, t.owner, {
        baseVersion: 1,
        title: 'Still',
      });
      expect(json(res)).toMatchObject({ version: 2, assigneeId: leaverId });
      const other = await create(t.owner, 'tasks', { spaceId: t.space, title: 'Other' });
      res = await call('PATCH', `/api/tasks/${other.id}`, t.owner, {
        baseVersion: 1,
        assigneeId: leaverId,
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'not_a_member' }]);
      // the list shows the former member's name
      const [entry] = (await list(t.viewer, t.space, 'assignee=former')).filter(
        (e) => e.id === task.id,
      );
      expect(entry?.assignee).toEqual({
        id: leaverId,
        name: 'former-leaver',
        avatarUrl: null,
        former: true,
      });

      // restore a version: the departed assignee is kept while current, else null
      res = await call('PATCH', `/api/tasks/${task.id}`, t.owner, {
        baseVersion: 2,
        assigneeId: t.ownerId,
      });
      expect(json(res).version).toBe(3);
      res = await call('POST', `/api/tasks/${task.id}/revisions/1/restore`, t.owner, {
        baseVersion: 3,
      });
      expect(json(res)).toMatchObject({ version: 4, title: 'Theirs', assigneeId: null });

      // rejoining drops the former member row
      const again = await invite(t.owner, t.space, 'former-leaver@example.com', 'viewer');
      expect(
        (await call('POST', '/api/invites/accept', leaver, { token: again.token })).statusCode,
      ).toBe(200);
      res = await call('GET', `/api/spaces/${t.space}/members?former=true`, t.owner);
      expect(
        (res.json() as { members: { userId: string }[] }).members.map((m) => m.userId),
      ).toEqual([t.editorId]);
    });

    describe('the Tasks view', () => {
      let t: Awaited<ReturnType<typeof team>>;
      let formerId: string;
      const tk: Record<string, Obj> = {};
      const fo: Record<string, Obj> = {};
      let project: Obj;
      let area: Obj;

      beforeAll(async () => {
        t = await team('view');
        const former = await mint('view-former');
        formerId = (await me(former)).id;
        const inv = await invite(t.owner, t.space, 'view-former@example.com', 'editor');
        await call('POST', '/api/invites/accept', former, { token: inv.token });

        fo.A = await create(t.editor, 'folders', { spaceId: t.space, title: 'A' });
        fo.B = await create(t.editor, 'folders', {
          spaceId: t.space,
          title: 'B',
          parentId: fo.A.id,
        });
        fo.C = await create(t.editor, 'folders', {
          spaceId: t.space,
          title: 'C',
          parentId: fo.B.id,
        });
        fo.D = await create(t.editor, 'folders', { spaceId: t.space, title: 'D archived' });
        fo.T = await create(t.editor, 'folders', { spaceId: t.space, title: 'T trashed' });
        const mk = async (key: string, body: object) => {
          tk[key] = await create(t.editor, 'tasks', { spaceId: t.space, ...body });
        };
        await mk('t1', { title: 'beta', dueDate: '2027-01-05', assigneeId: t.ownerId });
        await mk('t2', {
          title: 'Alpha',
          dueDate: '2027-01-10',
          assigneeId: t.editorId,
          status: 'in_progress',
          folderId: fo.A.id,
        });
        await mk('t3', { title: 'alpha', folderId: fo.B.id });
        await mk('t4', {
          title: 'Zed',
          dueDate: '2027-01-10',
          assigneeId: formerId,
          folderId: fo.C.id,
        });
        await mk('t5', {
          title: 'done one',
          dueDate: '2027-01-01',
          assigneeId: t.editorId,
          status: 'done',
        });
        await mk('t6', { title: '_root', home: 'resources' });
        await mk('t7', { title: 'archived', dueDate: '2027-01-02' });
        await mk('t8', { title: 'trashed' });
        await mk('t9', { title: 'in archived folder', folderId: fo.D.id });
        await mk('t10', { title: 'in trashed folder', folderId: fo.T.id });
        expect(
          (await call('POST', `/api/tasks/${tk.t7!.id}/archive`, t.editor, { baseVersion: 1 }))
            .statusCode,
        ).toBe(200);
        expect((await call('DELETE', `/api/tasks/${tk.t8!.id}`, t.editor)).statusCode).toBe(204);
        expect(
          (await call('POST', `/api/folders/${fo.D.id}/archive`, t.editor, { baseVersion: 1 }))
            .statusCode,
        ).toBe(200);
        expect((await call('DELETE', `/api/folders/${fo.T.id}`, t.editor)).statusCode).toBe(204);
        expect(
          (await call('DELETE', `/api/spaces/${t.space}/members/${formerId}`, t.owner)).statusCode,
        ).toBe(204);

        project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
        area = await create(t.editor, 'areas', { spaceId: t.space, title: 'R' });
        for (const [from, task] of [
          [{ type: 'project', id: project.id }, tk.t1!],
          [{ type: 'project', id: project.id }, tk.t3!],
          [{ type: 'project', id: project.id }, tk.t6!],
          [{ type: 'area', id: area.id }, tk.t2!],
        ] as const) {
          const res = await call('POST', '/api/links', t.editor, {
            from,
            to: { type: 'task', id: task.id },
          });
          expect(res.statusCode).toBe(201);
        }
        // t6 leaves the project again (a removed link does not count)
        const links = (await call('GET', `/api/projects/${project.id}/links`, t.viewer)).json() as {
          items: { linkId: string; id: string }[];
        };
        const l6 = links.items.find((i) => i.id === tk.t6!.id)!;
        expect((await call('DELETE', `/api/links/${l6.linkId}`, t.editor)).statusCode).toBe(204);
      });

      const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      const RANK = { todo: 0, in_progress: 1, done: 2 } as Record<string, number>;
      /** Status first (todo, in progress, done; stable inside a group): TK-07. */
      const statusFirst = (order: string[]) => {
        const rank = (id: string) =>
          RANK[String(Object.values(tk).find((o) => o.id === id)!.status)]!;
        return [...order].sort((a, b) => rank(a) - rank(b));
      };
      /** Expected due order: status groups; dated ascending, ties by id, then undated by id (desc: all reversed per group). */
      function dueOrder(keys: string[], desc = false): string[] {
        const rows = keys.map((k) => tk[k]!);
        const dated = rows.filter((r) => r.dueDate !== null);
        const undated = rows.filter((r) => r.dueDate === null);
        const cmp = (a: Obj, b: Obj) =>
          String(a.dueDate).localeCompare(String(b.dueDate)) || byId(a.id, b.id);
        dated.sort(cmp);
        undated.sort((a, b) => byId(a.id, b.id));
        if (desc) {
          dated.reverse();
          undated.reverse();
        }
        return statusFirst([...dated, ...undated].map((r) => r.id));
      }
      const ACTIVE = ['t1', 't2', 't3', 't4', 't6'];

      it('default: active, not done, by due date with undated last; ties by id', async () => {
        const all = await list(t.viewer, t.space);
        expect(ids(all)).toEqual(dueOrder(ACTIVE));
        const desc = await list(t.viewer, t.space, 'order=desc');
        expect(ids(desc)).toEqual(dueOrder(ACTIVE, true));
        // paging with limit 1 and 2 gives the same lists
        for (const limit of [1, 2]) {
          expect(ids(await list(t.viewer, t.space, '', limit))).toEqual(dueOrder(ACTIVE));
          expect(ids(await list(t.viewer, t.space, 'order=desc', limit))).toEqual(
            dueOrder(ACTIVE, true),
          );
        }
      });

      it('done: hidden unless includeDone or status names done', async () => {
        expect(ids(await list(t.viewer, t.space, 'includeDone=true'))).toEqual(
          dueOrder([...ACTIVE, 't5']),
        );
        expect(ids(await list(t.viewer, t.space, 'includeDone=false'))).toEqual(dueOrder(ACTIVE));
        expect(ids(await list(t.viewer, t.space, 'status=done'))).toEqual([tk.t5!.id]);
        // completedAt: set on done rows, null on open ones
        const withDone = (await list(t.viewer, t.space, 'includeDone=true')) as unknown as {
          id: string;
          completedAt: string | null;
        }[];
        for (const e of withDone) {
          if (e.id === tk.t5!.id) expect(e.completedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
          else expect(e.completedAt).toBeNull();
        }
        expect(ids(await list(t.viewer, t.space, 'status=done,in_progress'))).toEqual(
          dueOrder(['t2', 't5']),
        );
        expect(ids(await list(t.viewer, t.space, 'status=todo&includeDone=true'))).toEqual(
          dueOrder(['t1', 't3', 't4', 't6']),
        );
      });

      it('assignee: me, none, former, ids, combined', async () => {
        expect(ids(await list(t.owner, t.space, 'assignee=me'))).toEqual([tk.t1!.id]);
        expect(ids(await list(t.editor, t.space, 'assignee=me'))).toEqual([tk.t2!.id]);
        expect(ids(await list(t.editor, t.space, 'assignee=me&includeDone=true'))).toEqual(
          dueOrder(['t2', 't5']),
        );
        expect(ids(await list(t.viewer, t.space, 'assignee=none'))).toEqual(dueOrder(['t3', 't6']));
        expect(ids(await list(t.viewer, t.space, 'assignee=former'))).toEqual([tk.t4!.id]);
        expect(ids(await list(t.viewer, t.space, `assignee=${t.ownerId},${t.editorId}`))).toEqual(
          dueOrder(['t1', 't2']),
        );
        expect(ids(await list(t.owner, t.space, 'assignee=me,none,former'))).toEqual(
          dueOrder(['t1', 't3', 't4', 't6']),
        );
      });

      it('due dates: inclusive range, noDue', async () => {
        expect(ids(await list(t.viewer, t.space, 'dueBefore=2027-01-05'))).toEqual([tk.t1!.id]);
        expect(ids(await list(t.viewer, t.space, 'dueAfter=2027-01-10'))).toEqual(
          dueOrder(['t2', 't4']),
        );
        expect(
          ids(await list(t.viewer, t.space, 'dueAfter=2027-01-05&dueBefore=2027-01-09')),
        ).toEqual([tk.t1!.id]);
        expect(ids(await list(t.viewer, t.space, 'noDue=true'))).toEqual(dueOrder(['t3', 't6']));
      });

      it('scope: project, area, folder, folder with subfolders', async () => {
        expect(ids(await list(t.viewer, t.space, `projectId=${project.id}`))).toEqual(
          dueOrder(['t1', 't3']),
        );
        expect(ids(await list(t.viewer, t.space, `areaId=${area.id}`))).toEqual([tk.t2!.id]);
        expect(ids(await list(t.viewer, t.space, `folderId=${fo.A!.id}`))).toEqual([tk.t2!.id]);
        expect(ids(await list(t.viewer, t.space, `folderId=${fo.A!.id}&subfolders=true`))).toEqual(
          dueOrder(['t2', 't3', 't4']),
        );
        expect(ids(await list(t.viewer, t.space, `folderId=${fo.B!.id}&subfolders=true`))).toEqual(
          dueOrder(['t3', 't4']),
        );
        expect(ids(await list(t.viewer, t.space, `folderId=${fo.B!.id}&subfolders=false`))).toEqual(
          [tk.t3!.id],
        );
        // combined with other filters
        expect(
          ids(await list(t.viewer, t.space, `folderId=${fo.A!.id}&subfolders=true&assignee=none`)),
        ).toEqual([tk.t3!.id]);
      });

      it('subfolders: the walk stops at trashed and archived folders, results unchanged', async () => {
        const before = ids(await list(t.viewer, t.space, `folderId=${fo.A!.id}&subfolders=true`));
        // under B: an archived folder E with a live folder G below it, and a trashed folder F
        const e = await create(t.editor, 'folders', {
          spaceId: t.space,
          title: 'E',
          parentId: fo.B!.id,
        });
        const g = await create(t.editor, 'folders', {
          spaceId: t.space,
          title: 'G',
          parentId: e.id,
        });
        const f = await create(t.editor, 'folders', {
          spaceId: t.space,
          title: 'F',
          parentId: fo.B!.id,
        });
        for (const folder of [e, g, f]) {
          await create(t.editor, 'tasks', {
            spaceId: t.space,
            title: 'hidden',
            folderId: folder.id,
          });
        }
        let res = await call('POST', `/api/folders/${e.id}/archive`, t.editor, { baseVersion: 1 });
        expect(res.statusCode).toBe(200);
        res = await call('DELETE', `/api/folders/${f.id}`, t.editor);
        expect(res.statusCode).toBe(204);
        expect(ids(await list(t.viewer, t.space, `folderId=${fo.A!.id}&subfolders=true`))).toEqual(
          before,
        );
        expect(ids(await list(t.viewer, t.space, `folderId=${fo.B!.id}&subfolders=true`))).toEqual(
          dueOrder(['t3', 't4']),
        );
        // the archived and trashed folders themselves are not a scope (404)
        res = await call(
          'GET',
          `/api/spaces/${t.space}/tasks?folderId=${e.id}&subfolders=true`,
          t.viewer,
        );
        expect(res.statusCode).toBe(404);
        res = await call(
          'GET',
          `/api/spaces/${t.space}/tasks?folderId=${g.id}&subfolders=true`,
          t.viewer,
        );
        expect(res.statusCode).toBe(404);
      });

      it('scope: not visible, not active or another space is 404; invalid combinations 400', async () => {
        const other = await newSpace(t.owner, 'View other');
        const otherFolder = await create(t.owner, 'folders', { spaceId: other, title: 'O' });
        const otherProject = await create(t.owner, 'projects', { spaceId: other, title: 'O' });
        const archivedArea = await create(t.editor, 'areas', { spaceId: t.space, title: 'Old' });
        await call('POST', `/api/areas/${archivedArea.id}/archive`, t.editor, { baseVersion: 1 });
        for (const query of [
          `folderId=${otherFolder.id}`,
          `projectId=${otherProject.id}`,
          `areaId=${archivedArea.id}`,
          `folderId=${fo.D!.id}`,
          `folderId=${fo.T!.id}`,
          `projectId=${crypto.randomUUID()}`,
        ]) {
          const res = await call('GET', `/api/spaces/${t.space}/tasks?${query}`, t.owner);
          expect([query, res.statusCode, res.json()]).toEqual([query, 404, { error: 'not_found' }]);
        }
        const cursorOf = async (query: string) =>
          (
            (
              await call('GET', `/api/spaces/${t.space}/tasks?limit=1&${query}`, t.viewer)
            ).json() as {
              nextCursor: string;
            }
          ).nextCursor;
        const dueCursor = await cursorOf('sort=due');
        const titleCursor = await cursorOf('sort=title');
        for (const query of [
          `projectId=${project.id}&areaId=${area.id}`,
          `projectId=${project.id}&folderId=${fo.A!.id}`,
          `areaId=${area.id}&folderId=${fo.A!.id}`,
          'subfolders=true',
          'noDue=true&dueBefore=2027-01-01',
          'noDue=true&dueAfter=2027-01-01',
          'status=cancelled',
          'assignee=someone',
          'dueBefore=2027-01-01T00:00:00Z',
          'sort=position',
          'order=up',
          'includeDone=yes',
          `sort=title&cursor=${dueCursor}`,
          `sort=due&cursor=${titleCursor}`,
          `sort=due&order=desc&cursor=${dueCursor}`,
          'cursor=@@@',
        ]) {
          const res = await call('GET', `/api/spaces/${t.space}/tasks?${query}`, t.viewer);
          expect([query, res.statusCode, res.json()]).toEqual([
            query,
            400,
            { error: 'invalid_request' },
          ]);
        }
      });

      it('sorts: created and title, both orders, paged', async () => {
        const { rows } = await q(
          `select id from tasks where id = any($1::uuid[]) order by created_at, id`,
          [ACTIVE.map((k) => tk[k]!.id)],
        );
        const createdAsc = (rows as { id: string }[]).map((r) => r.id);
        const created = statusFirst(createdAsc);
        const byte = (s: string) => Buffer.from(s, 'utf8');
        const titleAsc = ACTIVE.map((k) => tk[k]!)
          .sort((a, b) => Buffer.compare(byte(a.title), byte(b.title)) || byId(a.id, b.id))
          .map((r) => r.id);
        const titled = statusFirst(titleAsc);
        expect(titled.map((id) => ACTIVE.find((k) => tk[k]!.id === id))).toEqual([
          't4', // Zed (todo group first)
          't6', // _root
          't3', // alpha
          't1', // beta
          't2', // Alpha (in progress)
        ]);
        for (const limit of [2, 100]) {
          expect(ids(await list(t.viewer, t.space, 'sort=created', limit))).toEqual(created);
          expect(ids(await list(t.viewer, t.space, 'sort=created&order=desc', limit))).toEqual(
            statusFirst([...createdAsc].reverse()),
          );
          expect(ids(await list(t.viewer, t.space, 'sort=title', limit))).toEqual(titled);
          expect(ids(await list(t.viewer, t.space, 'sort=title&order=desc', limit))).toEqual(
            statusFirst([...titleAsc].reverse()),
          );
        }
      });

      it('status first across pages: every sort and order, page breaks inside and between groups', async () => {
        const keys = [...ACTIVE, 't5'];
        const all = keys.map((k) => tk[k]!.id);
        const order = async (col: string, dir: string) => {
          const { rows } = await q(
            `select id from tasks where id = any($1::uuid[])
              order by status, ${col} ${dir} nulls last, id ${dir}`,
            [all],
          );
          return (rows as { id: string }[]).map((r) => r.id);
        };
        const expected: Record<string, string[]> = {
          'sort=due': dueOrder(keys),
          'sort=due&order=desc': dueOrder(keys, true),
          'sort=updated': await order('updated_at', 'asc'),
          'sort=updated&order=desc': await order('updated_at', 'desc'),
          'sort=created': await order('created_at', 'asc'),
          'sort=created&order=desc': await order('created_at', 'desc'),
          'sort=title': await order('title collate "C"', 'asc'),
          'sort=title&order=desc': await order('title collate "C"', 'desc'),
        };
        // todo first, then in progress, then done; undated last inside the todo group in both orders
        const names = (xs: string[]) => xs.map((id) => keys.find((k) => tk[k]!.id === id));
        expect(names(expected['sort=due']!).slice(-2)).toEqual(['t2', 't5']);
        expect(names(expected['sort=due&order=desc']!).slice(-2)).toEqual(['t2', 't5']);
        for (const e of [expected['sort=due']!, expected['sort=due&order=desc']!]) {
          expect(names(e.slice(2, 4)).sort()).toEqual(['t3', 't6']);
        }
        for (const [query, want] of Object.entries(expected)) {
          for (const limit of [1, 2, 3, 100]) {
            const got = ids(await list(t.viewer, t.space, `includeDone=true&${query}`, limit));
            expect([query, limit, got]).toEqual([query, limit, want]);
          }
        }
        // the cursor carries the status; an old-format cursor (no status) is 400
        const res = await call('GET', `/api/spaces/${t.space}/tasks?limit=4`, t.viewer);
        const cursor = (res.json() as { nextCursor: string }).nextCursor;
        const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown[];
        expect(decoded.slice(0, 3)).toEqual(['due', 'asc', 'todo']);
        const old = Buffer.from(
          JSON.stringify([decoded[0], decoded[1], decoded[3], decoded[4]]),
        ).toString('base64url');
        const upd = await call(
          'GET',
          `/api/spaces/${t.space}/tasks?limit=1&sort=updated`,
          t.viewer,
        );
        const updCursor = (upd.json() as { nextCursor: string }).nextCursor;
        for (const query of [
          `cursor=${old}`,
          `cursor=${updCursor}`,
          `sort=created&cursor=${updCursor}`,
        ]) {
          const r = await call('GET', `/api/spaces/${t.space}/tasks?${query}`, t.viewer);
          expect([query, r.statusCode, r.json()]).toEqual([
            query,
            400,
            { error: 'invalid_request' },
          ]);
        }
      }, 30_000);

      it('entries: homePath, home, assignee with former flag', async () => {
        const all = await list(t.viewer, t.space);
        const get = (k: string) => all.find((e) => e.id === tk[k]!.id)!;
        expect(get('t4')).toMatchObject({
          title: 'Zed',
          status: 'todo',
          done: false,
          dueDate: '2027-01-10',
          home: 'resources',
          folderId: fo.C!.id,
          homePath: [
            { id: fo.A!.id, title: 'A' },
            { id: fo.B!.id, title: 'B' },
            { id: fo.C!.id, title: 'C' },
          ],
          assignee: { id: formerId, name: 'view-former', avatarUrl: null, former: true },
          version: 1,
        });
        expect(get('t2')).toMatchObject({
          status: 'in_progress',
          homePath: [{ id: fo.A!.id, title: 'A' }],
          assignee: { id: t.editorId, name: 'view-editor', avatarUrl: null, former: false },
        });
        expect(get('t1')).toMatchObject({ home: 'inbox', folderId: null, homePath: [] });
        expect(get('t6')).toMatchObject({
          home: 'resources',
          folderId: null,
          homePath: [],
          assignee: null,
          dueDate: null,
        });
        expect(Object.keys(get('t1')).sort()).toEqual(
          [
            'assignee',
            'completedAt',
            'createdAt',
            'done',
            'dueDate',
            'folderId',
            'home',
            'homePath',
            'id',
            'description',
            'links',
            'repeatMode',
            'repeatRule',
            'status',
            'title',
            'updatedAt',
            'version',
          ].sort(),
        );
      });

      it('entries: description and the direct links to active projects and areas', async () => {
        const all = await list(t.viewer, t.space);
        const get = (k: string) => all.find((e) => e.id === tk[k]!.id)!;
        expect(get('t1').links).toEqual([{ id: project.id, title: 'P', kind: 'project' }]);
        expect(get('t2').links).toEqual([{ id: area.id, title: 'R', kind: 'area' }]);
        // t6's link was removed
        expect(get('t6').links).toEqual([]);
        expect(get('t1').description).toBe('');
        // a description; a second link in link order; an archived project is not listed
        const res = await call('PATCH', `/api/tasks/${tk.t3!.id}`, t.editor, {
          baseVersion: 1,
          description: 'line one\nline two',
        });
        expect(res.statusCode).toBe(200);
        const area2 = await create(t.editor, 'areas', { spaceId: t.space, title: 'R2' });
        const p2 = await create(t.editor, 'projects', { spaceId: t.space, title: 'P2' });
        const area3 = await create(t.editor, 'areas', { spaceId: t.space, title: 'R3 trashed' });
        for (const from of [
          { type: 'area', id: area2.id },
          { type: 'project', id: p2.id },
          { type: 'area', id: area3.id },
        ])
          expect(
            (
              await call('POST', '/api/links', t.editor, {
                from,
                to: { type: 'task', id: tk.t3!.id },
              })
            ).statusCode,
          ).toBe(201);
        // excluded: an archived project, a trashed area, a folder link (t6 from folder A)
        expect(
          (await call('POST', `/api/projects/${p2.id}/archive`, t.editor, { baseVersion: 1 }))
            .statusCode,
        ).toBe(200);
        expect((await call('DELETE', `/api/areas/${area3.id}`, t.editor)).statusCode).toBe(204);
        expect(
          (
            await call('POST', '/api/links', t.editor, {
              from: { type: 'folder', id: fo.A!.id },
              to: { type: 'task', id: tk.t6!.id },
            })
          ).statusCode,
        ).toBe(201);
        const again = await list(t.viewer, t.space);
        const t3 = again.find((e) => e.id === tk.t3!.id)!;
        expect(t3.description).toBe('line one\nline two');
        expect(again.find((e) => e.id === tk.t6!.id)!.links).toEqual([]);
        // the order is defined: each link's position in its owner's list, then the owner id
        const pos = async (owner: string, id: string) => {
          const body = (await call('GET', `/api/${owner}/${id}/links`, t.viewer)).json() as {
            items: { id: string; position: string }[];
          };
          return body.items.find((i) => i.id === tk.t3!.id)!.position;
        };
        const expected = [
          {
            id: project.id,
            title: 'P',
            kind: 'project',
            position: await pos('projects', project.id),
          },
          { id: area2.id, title: 'R2', kind: 'area', position: await pos('areas', area2.id) },
        ]
          .sort((a, b) =>
            a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1,
          )
          .map(({ id, title, kind }) => ({ id, title, kind }));
        expect(t3.links).toEqual(expected);
      });

      it('a trashed space or a non-member: 404', async () => {
        const stranger = await mint('view-stranger');
        let res = await call('GET', `/api/spaces/${t.space}/tasks`, stranger);
        expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
        // a trashed space (last test of this block: restored afterwards anyway)
        expect((await call('DELETE', `/api/spaces/${t.space}`, t.owner)).statusCode).toBe(204);
        res = await call('GET', `/api/spaces/${t.space}/tasks`, t.owner);
        expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
        expect((await call('POST', `/api/spaces/${t.space}/restore`, t.owner)).statusCode).toBe(
          200,
        );
        expect((await list(t.owner, t.space)).length).toBeGreaterThan(0);
      });
    });
  },
);
