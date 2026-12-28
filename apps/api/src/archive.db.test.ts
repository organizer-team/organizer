import { readFile } from 'node:fs/promises';
import { createDb } from '@organizer/db';
import { sql } from 'kysely';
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
import { activeInList, archivedInList, liveFoldersCte } from './content/store.js';
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('archive.db.test.ts');
const DB_NAME = 'organizer_api_archive_test';
const LOGIN = 'organizer_api_archive_test_login';
const PASSWORD = 'organizer-api-archive-test-login';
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
  'archive: routes, read only, dialog, list, trash (real database)',
  () => {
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

    const archive = (t: string, path: string, o: Obj, extra: object = {}) =>
      call('POST', `/api/${path}/${o.id}/archive`, t, { baseVersion: o.version, ...extra });
    const unarchive = (t: string, path: string, o: Obj) =>
      call('POST', `/api/${path}/${o.id}/unarchive`, t);
    const get = async (t: string, path: string, o: Obj) =>
      json(await call('GET', `/api/${path}/${o.id}`, t));

    it('items: archive, read only, hidden from working views, unarchive', async () => {
      const t = await team('item');
      const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T', home: 'inbox' });
      expect(task).toMatchObject({ archivedAt: null, archivedBy: null });
      expect(
        err(await call('POST', `/api/tasks/${task.id}/archive`, t.viewer, { baseVersion: 1 })),
      ).toEqual([403, { error: 'forbidden' }]);
      const stranger = await mint('item-stranger');
      expect(err(await archive(stranger, 'tasks', task))).toEqual([404, { error: 'not_found' }]);
      expect(err(await archive(t.editor, 'tasks', { ...task, version: 9 }))).toEqual([
        422,
        { error: 'invalid_request' },
      ]);
      expect(err(await call('POST', `/api/tasks/${task.id}/archive`, t.editor, {}))).toEqual([
        400,
        { error: 'invalid_request' },
      ]);
      const res = await archive(t.editor, 'tasks', task);
      expect(res.statusCode).toBe(200);
      const archived = json(res);
      expect(archived).toMatchObject({ version: 2, archivedBy: t.editorId, title: 'T' });
      expect(typeof archived.archivedAt).toBe('string');
      // readable by id, hidden from the working views
      expect(await get(t.viewer, 'tasks', task)).toEqual(archived);
      expect(
        ids((await allPages(t.editor, `/api/spaces/${t.space}/inbox`, 50)) as Obj[]),
      ).not.toContain(task.id);
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/tasks`, 50))).not.toContain(
        task.id,
      );
      expect(json(await call('GET', `/api/spaces/${t.space}/counts`, t.editor))).toMatchObject({
        inbox: 0,
      });
      // read only
      expect(
        err(await call('PATCH', `/api/tasks/${task.id}`, t.owner, { baseVersion: 2, title: 'x' })),
      ).toEqual([409, { error: 'archived' }]);
      expect(
        err(await call('POST', `/api/tasks/${task.id}/move`, t.owner, { home: 'tasks' })),
      ).toEqual([409, { error: 'archived' }]);
      expect(
        err(
          await call('POST', `/api/tasks/${task.id}/revisions/1/restore`, t.owner, {
            baseVersion: 2,
          }),
        ),
      ).toEqual([409, { error: 'archived' }]);
      expect(err(await archive(t.editor, 'tasks', archived))).toEqual([409, { error: 'archived' }]);
      // a stale baseVersion is a PATCH-shaped conflict
      const stale = await call('POST', `/api/tasks/${task.id}/archive`, t.editor, {
        baseVersion: 1,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({
        error: 'conflict',
        current: archived,
        conflictingFields: ['archivedAt'],
      });
      const revs = (await call('GET', `/api/tasks/${task.id}/revisions`, t.viewer)).json() as {
        items: { version: number; changedFields: string[] }[];
      };
      expect(revs.items[0]).toMatchObject({ version: 2, changedFields: ['archivedAt'] });
      // unarchive
      expect(err(await unarchive(t.viewer, 'tasks', task))).toEqual([403, { error: 'forbidden' }]);
      const back = await unarchive(t.owner, 'tasks', task);
      expect(back.statusCode).toBe(200);
      expect(json(back)).toMatchObject({
        version: 3,
        archivedAt: null,
        archivedBy: null,
        home: 'inbox',
      });
      expect(json(back).movedToInbox).toBeUndefined();
      expect(err(await unarchive(t.owner, 'tasks', task))).toEqual([404, { error: 'not_found' }]);
      expect(
        ids((await allPages(t.editor, `/api/spaces/${t.space}/inbox`, 50)) as Obj[]),
      ).toContain(task.id);
      // trash an archived item: allowed; it comes back archived
      await archive(t.editor, 'tasks', json(back));
      expect((await call('DELETE', `/api/tasks/${task.id}`, t.editor)).statusCode).toBe(204);
      const restored = await call('POST', `/api/tasks/${task.id}/restore`, t.editor);
      expect(restored.statusCode).toBe(200);
      expect(typeof json(restored).archivedAt).toBe('string');
    });

    it('folders: archive hides the subtree, refuses places in it; unarchive of an item under it moves it to the Inbox', async () => {
      const t = await team('folder');
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const sub = await create(t.editor, 'folders', {
        spaceId: t.space,
        title: 'Sub',
        parentId: f.id,
      });
      const doc = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'D',
        folderId: sub.id,
      });
      const task = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'T',
        folderId: f.id,
      });
      const archivedTask = json(await archive(t.editor, 'documents', task));
      const res = await archive(t.editor, 'folders', f);
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({ archivedBy: t.editorId, parentId: null });
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/resources`, 50))).toEqual([]);
      expect(
        (
          json(await call('GET', `/api/spaces/${t.space}/folders`, t.editor)) as unknown as {
            folders: unknown[];
          }
        ).folders,
      ).toEqual([]);
      expect(
        err(await call('GET', `/api/spaces/${t.space}/resources?folderId=${sub.id}`, t.editor)),
      ).toEqual([404, { error: 'not_found' }]);
      // contents readable, read only
      expect(await get(t.viewer, 'documents', doc)).toMatchObject({
        archivedAt: null,
        folderId: sub.id,
      });
      expect(
        err(
          await call('PATCH', `/api/documents/${doc.id}`, t.editor, { baseVersion: 1, title: 'x' }),
        ),
      ).toEqual([409, { error: 'archived' }]);
      expect(err(await archive(t.editor, 'documents', doc))).toEqual([409, { error: 'archived' }]);
      expect(
        err(
          await call('PATCH', `/api/folders/${sub.id}`, t.editor, { baseVersion: 1, title: 'x' }),
        ),
      ).toEqual([409, { error: 'archived' }]);
      // no new places in it
      expect(
        err(
          await call('POST', '/api/documents', t.editor, {
            spaceId: t.space,
            title: 'x',
            folderId: sub.id,
          }),
        ),
      ).toEqual([409, { error: 'archived' }]);
      expect(
        err(
          await call('POST', '/api/folders', t.editor, {
            spaceId: t.space,
            title: 'x',
            parentId: f.id,
          }),
        ),
      ).toEqual([409, { error: 'archived' }]);
      const loose = await create(t.editor, 'documents', { spaceId: t.space, title: 'loose' });
      expect(
        err(await call('POST', `/api/documents/${loose.id}/move`, t.editor, { folderId: sub.id })),
      ).toEqual([409, { error: 'archived' }]);
      // an item that is not itself archived cannot be unarchived
      expect(err(await unarchive(t.editor, 'documents', doc))).toEqual([
        404,
        { error: 'not_found' },
      ]);
      // the archived document in the archived folder: unarchived into the Inbox
      const back = await unarchive(t.editor, 'documents', archivedTask);
      expect(back.statusCode).toBe(200);
      expect(json(back)).toMatchObject({
        home: 'inbox',
        folderId: null,
        archivedAt: null,
        movedToInbox: true,
      });
      // unarchive the folder: its contents come back
      expect(json(await unarchive(t.owner, 'folders', f))).toMatchObject({ archivedAt: null });
      expect(
        ids(await allPages(t.editor, `/api/spaces/${t.space}/resources?folderId=${sub.id}`, 50)),
      ).toEqual([doc.id]);
      // an archived item whose folder is trashed comes back to the Inbox too
      const t2 = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'T2',
        folderId: sub.id,
      });
      const a2 = json(await archive(t.editor, 'documents', t2));
      expect((await call('DELETE', `/api/folders/${sub.id}`, t.editor)).statusCode).toBe(204);
      expect(json(await unarchive(t.editor, 'documents', a2))).toMatchObject({
        home: 'inbox',
        movedToInbox: true,
      });
    });

    it('projects and areas: preview, keep / archive / inbox, conflicts, links kept', async () => {
      const t = await team('dialog');
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const other = await create(t.editor, 'projects', { spaceId: t.space, title: 'Other' });
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const inF = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'in F',
        folderId: f.id,
        linkTo: [{ type: 'project', id: pr.id }],
      });
      const inInbox = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'inbox',
        home: 'inbox',
      });
      await call('POST', '/api/links', t.editor, {
        from: { type: 'project', id: pr.id },
        to: { type: 'task', id: inInbox.id },
      });
      await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'shared',
        linkTo: [
          { type: 'project', id: pr.id },
          { type: 'project', id: other.id },
        ],
      });
      expect(json(await call('GET', `/api/projects/${pr.id}/archive-preview`, t.viewer))).toEqual({
        unique: 2,
        shared: 1,
      });
      expect(
        err(await call('POST', `/api/projects/${pr.id}/archive`, t.viewer, { baseVersion: 1 })),
      ).toEqual([403, { error: 'forbidden' }]);
      expect(
        err(
          await call('POST', `/api/projects/${pr.id}/archive`, t.editor, {
            baseVersion: 1,
            linkedItems: 'nope',
          }),
        ),
      ).toEqual([400, { error: 'invalid_request' }]);
      expect(
        err(await call('POST', `/api/projects/${pr.id}/archive`, t.editor, { baseVersion: 5 })),
      ).toEqual([422, { error: 'invalid_request' }]);
      const renamed = json(
        await call('PATCH', `/api/projects/${pr.id}`, t.editor, { baseVersion: 1, title: 'P2' }),
      );
      const stale = await call('POST', `/api/projects/${pr.id}/archive`, t.editor, {
        baseVersion: 1,
      });
      expect(stale.json()).toEqual({
        error: 'conflict',
        current: renamed,
        conflictingFields: ['title'],
      });
      // keep (default): nothing moves
      const kept = await call('POST', `/api/projects/${pr.id}/archive`, t.editor, {
        baseVersion: 2,
      });
      expect(kept.statusCode).toBe(200);
      expect(kept.json()).toMatchObject({
        object: { id: pr.id, version: 3, archivedBy: t.editorId },
        affected: 0,
        shared: 1,
      });
      expect(await get(t.editor, 'documents', inF)).toMatchObject({
        folderId: f.id,
        archivedAt: null,
      });
      expect(await get(t.editor, 'tasks', inInbox)).toMatchObject({
        home: 'inbox',
        archivedAt: null,
      });
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/projects`, 50))).toEqual([
        other.id,
      ]);
      expect(
        err(await call('POST', `/api/projects/${pr.id}/archive`, t.editor, { baseVersion: 3 })),
      ).toEqual([409, { error: 'archived' }]);
      expect(
        err(await call('POST', `/api/projects/${pr.id}/complete`, t.editor, { baseVersion: 3 })),
      ).toEqual([409, { error: 'archived' }]);
      // links kept and back with unarchive
      const back = await unarchive(t.editor, 'projects', json(kept).object as unknown as Obj);
      expect(json(back)).toMatchObject({ archivedAt: null, version: 4 });
      expect(
        (
          json(await call('GET', `/api/projects/${pr.id}/links`, t.editor)) as unknown as {
            items: unknown[];
          }
        ).items,
      ).toHaveLength(3);
      // archive: unique items archived
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
      const a1 = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'a1',
        linkTo: [{ type: 'area', id: ar.id }],
      });
      const res = await call('POST', `/api/areas/${ar.id}/archive`, t.editor, {
        baseVersion: 1,
        linkedItems: 'archive',
      });
      expect(res.json()).toMatchObject({ object: { id: ar.id }, affected: 1, shared: 0 });
      expect(await get(t.editor, 'tasks', a1)).toMatchObject({ archivedBy: t.editorId });
      // inbox: unique items in their homes (Resources, Tasks) go to the Inbox
      const p3 = await create(t.editor, 'projects', { spaceId: t.space, title: 'P3' });
      const r1 = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'r1',
        folderId: f.id,
        linkTo: [{ type: 'project', id: p3.id }],
      });
      const r2 = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'r2',
        linkTo: [{ type: 'project', id: p3.id }],
      });
      const res3 = await call('POST', `/api/projects/${p3.id}/archive`, t.editor, {
        baseVersion: 1,
        linkedItems: 'inbox',
      });
      expect(res3.json()).toMatchObject({ affected: 2, shared: 0 });
      expect(await get(t.editor, 'documents', r1)).toMatchObject({
        home: 'inbox',
        folderId: null,
        archivedAt: null,
      });
      expect(await get(t.editor, 'tasks', r2)).toMatchObject({ home: 'inbox', archivedAt: null });
      expect(
        err(await call('GET', `/api/projects/${crypto.randomUUID()}/archive-preview`, t.editor)),
      ).toEqual([404, { error: 'not_found' }]);
    });

    it('links: no new link to an archived end (409 archived, batch, undo), removing allowed, hiddenArchivedCount', async () => {
      const t = await team('links');
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
      const inF = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'in F',
        folderId: f.id,
        linkTo: [{ type: 'project', id: pr.id }],
      });
      const link = (
        await call('POST', '/api/links', t.editor, {
          from: { type: 'area', id: ar.id },
          to: { type: 'task', id: task.id },
        })
      ).json() as { id: string };
      await call('POST', '/api/links', t.editor, {
        from: { type: 'project', id: pr.id },
        to: { type: 'area', id: ar.id },
      });
      const prTask = (
        await call('POST', '/api/links', t.editor, {
          from: { type: 'project', id: pr.id },
          to: { type: 'task', id: task.id },
        })
      ).json() as { id: string };
      // unlink, then archive the task: undoing the unlink would re-add a link to an archived end
      const del = await call('DELETE', `/api/links/${link.id}`, t.editor);
      expect(del.statusCode).toBe(204);
      const history = (await call('GET', `/api/areas/${ar.id}/revisions`, t.editor)).json() as {
        items: { kind: string; op?: string; logId?: number }[];
      };
      const logId = history.items.find((e) => e.kind === 'link' && e.op === 'unlinked')!.logId!;
      await archive(t.editor, 'tasks', task);
      expect(err(await call('POST', `/api/link-log/${logId}/undo`, t.editor))).toEqual([
        409,
        { error: 'archived' },
      ]);
      expect(
        err(
          await call('POST', '/api/links', t.editor, {
            from: { type: 'area', id: ar.id },
            to: { type: 'task', id: task.id },
          }),
        ),
      ).toEqual([409, { error: 'archived' }]);
      const batch = (
        await call('POST', '/api/links/batch', t.editor, {
          add: [{ from: { type: 'area', id: ar.id }, to: { type: 'task', id: task.id } }],
        })
      ).json() as { results: unknown[] };
      expect(batch.results).toEqual([{ error: 'archived' }]);
      // the item under an archived folder counts as archived too
      await archive(t.editor, 'folders', f);
      const pl = json(await call('GET', `/api/projects/${pr.id}/links`, t.editor)) as unknown as {
        areas: unknown[];
        items: unknown[];
        hiddenArchivedCount: number;
      };
      expect([pl.areas.length, pl.items.length, pl.hiddenArchivedCount]).toEqual([1, 0, 2]);
      await archive(t.editor, 'areas', await get(t.editor, 'areas', ar));
      expect(
        (
          json(await call('GET', `/api/projects/${pr.id}/links`, t.editor)) as unknown as {
            hiddenArchivedCount: number;
          }
        ).hiddenArchivedCount,
      ).toBe(3);
      expect(
        json(await call('GET', `/api/documents/${inF.id}/links`, t.editor)) as unknown as {
          projects: unknown[];
        },
      ).toMatchObject({ projects: [{ id: pr.id, archived: false }] });
      // item link lists have no hiddenArchivedCount (archived chips are listed, marked archived)
      expect(
        json(await call('GET', `/api/documents/${inF.id}/links`, t.editor)),
      ).not.toHaveProperty('hiddenArchivedCount');
      await archive(t.editor, 'projects', await get(t.editor, 'projects', pr), {});
      // item chips keep archived projects and areas, marked archived
      expect(json(await call('GET', `/api/documents/${inF.id}/links`, t.editor))).toMatchObject({
        projects: [{ id: pr.id, archived: true, status: 'active' }],
        areas: [],
      });
      expect(json(await call('GET', `/api/areas/${ar.id}/links`, t.editor))).toMatchObject({
        projects: [],
        items: [],
        hiddenArchivedCount: 1,
      });
      // a trashed end is not listed
      expect((await call('DELETE', `/api/projects/${pr.id}`, t.editor)).statusCode).toBe(204);
      expect(json(await call('GET', `/api/documents/${inF.id}/links`, t.editor))).toMatchObject({
        projects: [],
      });
      // removing a link to an archived end is allowed
      expect((await call('DELETE', `/api/links/${prTask.id}`, t.editor)).statusCode).toBe(204);
    });

    it('GET /api/spaces/:id/archive: per-kind summary (status, linkCount, done, event start)', async () => {
      const t = await team('list-meta');
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'Proj' });
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
      const live = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Live' });
      const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'Doc' });
      const gone = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Gone' });
      for (const to of [
        { type: 'task', id: live.id },
        { type: 'document', id: doc.id },
        { type: 'task', id: gone.id },
      ]) {
        await call('POST', '/api/links', t.editor, { from: { type: 'project', id: pr.id }, to });
      }
      await call('POST', '/api/links', t.editor, {
        from: { type: 'area', id: ar.id },
        to: { type: 'task', id: live.id },
      });
      expect((await call('DELETE', `/api/tasks/${gone.id}`, t.editor)).statusCode).toBe(204);
      const done = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Done',
        status: 'done',
      });
      const ev = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Ev',
        timezone: 'UTC',
        allDay: true,
        startDate: '2027-01-08',
        endDate: '2027-01-08',
      });
      const pr2 = await create(t.editor, 'projects', { spaceId: t.space, title: 'Finished' });
      const completed = json(
        await call('POST', `/api/projects/${pr2.id}/complete`, t.editor, {
          baseVersion: pr2.version,
        }),
      );
      for (const [path, o] of [
        ['projects', pr],
        ['areas', ar],
        ['tasks', done],
        ['events', ev],
        ['projects', completed],
      ] as const) {
        expect((await archive(t.editor, path, o)).statusCode).toBe(200);
      }
      const all = await allPages(t.viewer, `/api/spaces/${t.space}/archive`, 10);
      const by = (id: string) => all.find((e) => e.id === id)!;
      expect(by(pr.id)).toMatchObject({ status: 'active', linkCount: 2 });
      expect(by(completed.id)).toMatchObject({ status: 'completed', linkCount: 0 });
      expect(by(ar.id)).toMatchObject({ linkCount: 1 });
      expect(by(ar.id)).not.toHaveProperty('status');
      expect(by(done.id)).toMatchObject({ done: true });
      // archived with its items: they are archived too and still count
      const pr3 = await create(t.editor, 'projects', { spaceId: t.space, title: 'With items' });
      const own = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Own' });
      await call('POST', '/api/links', t.editor, {
        from: { type: 'project', id: pr3.id },
        to: { type: 'task', id: own.id },
      });
      expect(
        (await archive(t.editor, 'projects', pr3, { linkedItems: 'archive' })).statusCode,
      ).toBe(200);
      const again = await allPages(t.viewer, `/api/spaces/${t.space}/archive`, 10);
      expect(again.find((e) => e.id === pr3.id)).toMatchObject({ linkCount: 1 });
      expect(again.find((e) => e.id === own.id)).toBeDefined();
      expect(by(ev.id)).toMatchObject({
        startsAt: '2027-01-08T00:00:00.000Z',
        allDay: true,
        startDate: '2027-01-08',
      });
    });

    it('GET /api/spaces/:id/archive: sections, q, newest first, pagination, trash excluded', async () => {
      const t = await team('list');
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'Old folder' });
      const inF = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'In folder',
        folderId: f.id,
      });
      const inbox = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Inbox task',
        home: 'inbox',
      });
      const doc = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'Res doc',
        home: 'resources',
      });
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'Proj' });
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
      const order: Obj[] = [];
      for (const [path, o] of [
        ['documents', inF],
        ['folders', f],
        ['tasks', inbox],
        ['documents', doc],
        ['projects', pr],
        ['areas', ar],
      ] as const) {
        expect((await archive(t.editor, path, o)).statusCode).toBe(200);
        order.unshift(o);
        await sleep(5);
      }
      const all = await allPages(t.viewer, `/api/spaces/${t.space}/archive`, 2);
      expect(ids(all)).toEqual(ids(order));
      expect(all[0]).toEqual({
        type: 'area',
        id: ar.id,
        title: 'Area',
        archivedAt: expect.any(String),
        archivedBy: t.editorId,
        linkCount: 0,
      });
      const section = async (s: string) =>
        ids(await allPages(t.editor, `/api/spaces/${t.space}/archive?section=${s}`, 10));
      expect(await section('inbox')).toEqual([inbox.id]);
      expect(await section('projects')).toEqual([pr.id]);
      expect(await section('areas')).toEqual([ar.id]);
      expect(await section('resources')).toEqual([doc.id, f.id, inF.id]);
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/archive?q=FOLD`, 10))).toEqual([
        f.id,
        inF.id,
      ]);
      // trashed rows (themselves or under a trashed folder) leave the Archive
      expect((await call('DELETE', `/api/folders/${f.id}`, t.editor)).statusCode).toBe(204);
      expect((await call('DELETE', `/api/tasks/${inbox.id}`, t.editor)).statusCode).toBe(204);
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/archive`, 10))).toEqual([
        ar.id,
        pr.id,
        doc.id,
      ]);
      expect(
        err(await call('GET', `/api/spaces/${t.space}/archive?section=trash`, t.editor)),
      ).toEqual([400, { error: 'invalid_request' }]);
      expect(
        err(await call('GET', `/api/spaces/${t.space}/archive?cursor=bad!`, t.editor)),
      ).toEqual([400, { error: 'invalid_request' }]);
      // a task in Tasks is listed under tasks, an event in the Calendar under calendar; Resources
      // lists folders and documents only (0008, as in the trash)
      const sent = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Sent' });
      const ev = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Cal event',
        timezone: 'UTC',
        startLocal: '2027-01-01T10:00',
        endLocal: '2027-01-01T11:00',
      });
      expect((await archive(t.editor, 'tasks', sent)).statusCode).toBe(200);
      expect((await archive(t.editor, 'events', ev)).statusCode).toBe(200);
      expect(await section('tasks')).toEqual([sent.id]);
      expect(await section('calendar')).toEqual([ev.id]);
      expect(await section('resources')).toEqual([doc.id]);
      expect(await section('inbox')).toEqual([]);
      // archived then trashed: leaves section tasks
      expect((await call('DELETE', `/api/tasks/${sent.id}`, t.editor)).statusCode).toBe(204);
      expect(await section('tasks')).toEqual([]);
      const stranger = await mint('list-stranger');
      expect(err(await call('GET', `/api/spaces/${t.space}/archive`, stranger))).toEqual([
        404,
        { error: 'not_found' },
      ]);
    });

    it('trash: restore { toInbox: true } of an archived-then-trashed item; restore into an archived folder', async () => {
      const t = await team('trash');
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const task = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'T',
        folderId: f.id,
      });
      await archive(t.editor, 'documents', task);
      expect((await call('DELETE', `/api/documents/${task.id}`, t.editor)).statusCode).toBe(204);
      expect((await call('DELETE', `/api/folders/${f.id}`, t.editor)).statusCode).toBe(204);
      expect(err(await call('POST', `/api/documents/${task.id}/restore`, t.editor))).toEqual([
        409,
        { error: 'parent_trashed', folderId: f.id, folderTitle: 'F' },
      ]);
      expect(
        err(await call('POST', `/api/documents/${task.id}/restore`, t.editor, { toInbox: 'yes' })),
      ).toEqual([400, { error: 'invalid_request' }]);
      const res = await call('POST', `/api/documents/${task.id}/restore`, t.editor, {
        toInbox: true,
      });
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({ home: 'inbox', folderId: null });
      expect(typeof json(res).archivedAt).toBe('string');
      expect(
        ids(await allPages(t.editor, `/api/spaces/${t.space}/archive?section=inbox`, 10)),
      ).toEqual([task.id]);
      // a live item trashed separately, its folder trashed: toInbox brings it to the Inbox, active
      const g = await create(t.editor, 'folders', { spaceId: t.space, title: 'G' });
      const live = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'L',
        folderId: g.id,
      });
      await call('DELETE', `/api/documents/${live.id}`, t.editor);
      await call('DELETE', `/api/folders/${g.id}`, t.editor);
      expect(
        json(await call('POST', `/api/documents/${live.id}/restore`, t.editor, { toInbox: true })),
      ).toMatchObject({
        home: 'inbox',
        archivedAt: null,
      });
      expect(
        ids((await allPages(t.editor, `/api/spaces/${t.space}/inbox`, 10)) as Obj[]),
      ).toContain(live.id);
      // toInbox is for items only
      expect(
        err(await call('POST', `/api/folders/${g.id}/restore`, t.editor, { toInbox: true })),
      ).toEqual([400, { error: 'invalid_request' }]);
      // restoring an item whose folder is archived: restored, stays hidden in the archived folder
      const h = await create(t.editor, 'folders', { spaceId: t.space, title: 'H' });
      const inH = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'in H',
        folderId: h.id,
      });
      await call('DELETE', `/api/documents/${inH.id}`, t.editor);
      await archive(t.editor, 'folders', h);
      const r = await call('POST', `/api/documents/${inH.id}/restore`, t.editor);
      expect(r.statusCode).toBe(200);
      expect(json(r)).toMatchObject({ folderId: h.id, archivedAt: null });
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/documents`, 10))).not.toContain(
        inH.id,
      );
    });

    it('unarchiving a folder whose parent is still archived moves it to the Resources root', async () => {
      const t = await team('froot');
      const top = await create(t.editor, 'folders', { spaceId: t.space, title: 'Top' });
      const sub = await create(t.editor, 'folders', {
        spaceId: t.space,
        title: 'Sub',
        parentId: top.id,
      });
      const root = await create(t.editor, 'folders', { spaceId: t.space, title: 'Root' });
      const subArchived = json(await archive(t.editor, 'folders', sub));
      await archive(t.editor, 'folders', top);
      const res = await unarchive(t.editor, 'folders', subArchived);
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({ parentId: null, archivedAt: null, movedToRoot: true });
      expect(json(res).position > root.position).toBe(true);
      expect(ids(await allPages(t.editor, `/api/spaces/${t.space}/resources`, 50))).toEqual([
        root.id,
        sub.id,
      ]);
      // a folder whose parent is live stays where it is
      const inner = await create(t.editor, 'folders', {
        spaceId: t.space,
        title: 'Inner',
        parentId: root.id,
      });
      const back = await unarchive(
        t.editor,
        'folders',
        json(await archive(t.editor, 'folders', inner)),
      );
      expect(json(back)).toMatchObject({ parentId: root.id });
      expect(json(back).movedToRoot).toBeUndefined();
    });

    it('concurrency: archive_container and a link added to one of its items serialize on the item lock', async () => {
      const t = await team('conc');
      const a = await create(t.editor, 'projects', { spaceId: t.space, title: 'A' });
      const b = await create(t.editor, 'projects', { spaceId: t.space, title: 'B' });
      const x = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'X',
        linkTo: [{ type: 'project', id: a.id }],
      });
      const appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
      const c1 = new pg.Client({ connectionString: appUrl });
      const c2 = new pg.Client({ connectionString: appUrl });
      await c1.connect();
      await c2.connect();
      const asEditor = async (c: pg.Client) => {
        await c.query('begin');
        await c.query('set local role organizer_app');
        await c.query(`select set_config('app.user_id', $1, true)`, [t.editorId]);
      };
      /** Waits until the backend `pid` waits on a lock (deterministic: no sleeps). */
      const blocked = async (pid: number) => {
        for (let i = 0; i < 200; i++) {
          const { rows } = await admin(urlFor(adminUrl!, DB_NAME), (c) =>
            c.query<{ w: string | null }>(
              `select wait_event_type as w from pg_stat_activity where pid = $1`,
              [pid],
            ),
          );
          if (rows[0]?.w === 'Lock') return;
          await sleep(25);
        }
        throw new Error('never blocked');
      };
      const pidOf = async (c: pg.Client) =>
        (await c.query<{ p: number }>('select pg_backend_pid() as p')).rows[0]!.p;
      try {
        // 1. the link B → X is added first (uncommitted); the archive of A waits for X, then counts
        //    X as shared: nothing is archived but A
        await asEditor(c1);
        await c1.query(
          `insert into item_links (space_id, project_id, item_id) values ($1, $2, $3)`,
          [t.space, b.id, x.id],
        );
        await asEditor(c2);
        const pid2 = await pidOf(c2);
        const pending = c2.query<{ affected: number; shared: number }>(
          `select affected, shared from archive_container('project', $1, 1, 'archive')`,
          [a.id],
        );
        await blocked(pid2);
        await c1.query('commit');
        expect((await pending).rows[0]).toEqual({ affected: 0, shared: 1 });
        await c2.query('commit');
        expect(await get(t.editor, 'tasks', x)).toMatchObject({ archivedAt: null });

        // 2. the archive of C (archiving its unique item Y) runs first (uncommitted); a link D → Y
        //    waits for Y, then finds it archived: 409 archived
        const cc = await create(t.editor, 'projects', { spaceId: t.space, title: 'C' });
        const d = await create(t.editor, 'projects', { spaceId: t.space, title: 'D' });
        const y = await create(t.editor, 'tasks', {
          spaceId: t.space,
          title: 'Y',
          linkTo: [{ type: 'project', id: cc.id }],
        });
        await asEditor(c2);
        expect(
          (
            await c2.query(
              `select affected, shared from archive_container('project', $1, 1, 'archive')`,
              [cc.id],
            )
          ).rows[0],
        ).toEqual({ affected: 1, shared: 0 });
        await asEditor(c1);
        const pid1 = await pidOf(c1);
        const link = c1
          .query(`insert into item_links (space_id, project_id, item_id) values ($1, $2, $3)`, [
            t.space,
            d.id,
            y.id,
          ])
          .then(
            () => null,
            (e: { code?: string; constraint?: string }) => [e.code, e.constraint],
          );
        await blocked(pid1);
        await c2.query('commit');
        expect(await link).toEqual(['55000', 'archived']);
        await c1.query('rollback');
        // 3. the archive of E runs first (uncommitted); a link E → Z (from the project being archived)
        //    waits for E, then finds it archived: 409 archived (through the API)
        const e = await create(t.editor, 'projects', { spaceId: t.space, title: 'E' });
        const z = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Z' });
        await asEditor(c2);
        await c2.query(`select * from archive_container('project', $1, 1, 'keep')`, [e.id]);
        const apiLink = call('POST', '/api/links', t.editor, {
          from: { type: 'project', id: e.id },
          to: { type: 'task', id: z.id },
        });
        /** Waits until another backend than c2 waits on a lock (the API's link insert). */
        const waiting = async () => {
          for (let i = 0; i < 200; i++) {
            const { rows } = await admin(urlFor(adminUrl!, DB_NAME), (c) =>
              c.query<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity
                  where datname = $1 and wait_event_type = 'Lock' and pid <> $2`,
                [DB_NAME, pid2],
              ),
            );
            if ((rows[0]?.n ?? 0) > 0) return;
            await sleep(25);
          }
          throw new Error('never blocked');
        };
        await waiting();
        await c2.query('commit');
        expect(err(await apiLink)).toEqual([409, { error: 'archived' }]);

        // 4. an item archive pending (FOR UPDATE, as the API's archive); a link to it waits, then 409
        const f = await create(t.editor, 'projects', { spaceId: t.space, title: 'F' });
        const w = await create(t.editor, 'tasks', { spaceId: t.space, title: 'W' });
        await asEditor(c2);
        await c2.query(`select 1 from tasks where id = $1 for update`, [w.id]);
        await c2.query(`update tasks set archived_at = now() where id = $1`, [w.id]);
        const itemLink = call('POST', '/api/links', t.editor, {
          from: { type: 'project', id: f.id },
          to: { type: 'task', id: w.id },
        });
        await waiting();
        await c2.query('commit');
        expect(err(await itemLink)).toEqual([409, { error: 'archived' }]);
      } finally {
        await c1.end();
        await c2.end();
      }
    });

    it('activeInList and archivedInList agree with item_state and folder_state', async () => {
      const t = await team('agree');
      const top = await create(t.editor, 'folders', { spaceId: t.space, title: 'Top' });
      const mid = await create(t.editor, 'folders', {
        spaceId: t.space,
        title: 'Mid',
        parentId: top.id,
      });
      const both = await create(t.editor, 'folders', { spaceId: t.space, title: 'Both' });
      const tasks = [
        await create(t.editor, 'documents', { spaceId: t.space, title: 'inbox', home: 'inbox' }),
        await create(t.editor, 'documents', {
          spaceId: t.space,
          title: 'archived',
          home: 'resources',
        }),
        await create(t.editor, 'documents', { spaceId: t.space, title: 'mid', folderId: mid.id }),
        await create(t.editor, 'documents', { spaceId: t.space, title: 'both', folderId: both.id }),
        await create(t.editor, 'documents', {
          spaceId: t.space,
          title: 'trashed archived',
          home: 'resources',
        }),
      ];
      await archive(t.editor, 'documents', tasks[1]!);
      const ta = json(await archive(t.editor, 'documents', tasks[4]!));
      await call('DELETE', `/api/documents/${ta.id}`, t.editor);
      await archive(t.editor, 'folders', top);
      await archive(t.editor, 'folders', both);
      await call('DELETE', `/api/folders/${both.id}`, t.editor);
      const adminDb = createDb(urlFor(adminUrl!, DB_NAME));
      try {
        const items = await sql<{ id: string; list: boolean; arch: boolean; state: string }>`
        ${liveFoldersCte(t.space)}
        select t.id, ${activeInList('document')} as list, ${archivedInList('document')} as arch,
               item_state('document', t.id) as state
          from documents t where t.space_id = ${t.space}`.execute(adminDb);
        expect(items.rows).toHaveLength(5);
        for (const r of items.rows) {
          expect([r.id, r.list, r.arch]).toEqual([
            r.id,
            r.state === 'live',
            r.state === 'archived',
          ]);
        }
        expect(items.rows.filter((r) => r.state === 'archived')).toHaveLength(2);
        const folders = await sql<{ id: string; list: boolean; arch: boolean; state: string }>`
        ${liveFoldersCte(t.space)}
        select t.id, ${activeInList('folder')} as list, ${archivedInList('folder')} as arch,
               folder_state(t.id) as state
          from folders t where t.space_id = ${t.space}`.execute(adminDb);
        for (const r of folders.rows) {
          expect([r.id, r.list, r.arch]).toEqual([
            r.id,
            r.state === 'live',
            r.state === 'archived',
          ]);
        }
      } finally {
        await adminDb.destroy();
      }
    });
  },
);
