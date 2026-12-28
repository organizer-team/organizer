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
const adminUrl = dbTestAdminUrl('trash.db.test.ts');
const DB_NAME = 'organizer_api_trash_test';
const LOGIN = 'organizer_api_trash_test_login';
const PASSWORD = 'organizer-api-trash-test-login';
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
  'trash: list, preview, restore, delete forever, empty, delete a space forever (real database)',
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

    const adminQuery = <R extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
      admin(urlFor(adminUrl!, DB_NAME), (c) => c.query<R>(text, values));

    interface Entry {
      type: string;
      id: string;
      title: string;
      deletedAt: string;
      deletedBy: string | null;
      purgeAt: string;
      itemsInside?: number;
    }
    const trash = async (t: string, space: string, query = '') =>
      (await allPages(t, `/api/spaces/${space}/trash${query}`, 2)) as unknown as Entry[];

    it('GET /api/spaces/:id/trash: any member, sections, literal search, purgeAt, itemsInside, paging', async () => {
      const t = await team('list');
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'Folder 50%' });
      const sub = await create(t.editor, 'folders', {
        spaceId: t.space,
        title: 'Sub',
        parentId: f.id,
      });
      await create(t.editor, 'documents', { spaceId: t.space, title: 'In F', folderId: f.id });
      await create(t.editor, 'documents', { spaceId: t.space, title: 'In Sub', folderId: sub.id });
      const sep = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'Sep_arate',
        folderId: f.id,
      });
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'Project' });
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
      const inbox = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Inbox event',
        home: 'inbox',
        timezone: 'UTC',
        startLocal: '2027-01-01T10:00',
        endLocal: '2027-01-01T11:00',
      });
      for (const [path, o] of [
        ['documents', sep],
        ['folders', f],
        ['projects', pr],
        ['areas', ar],
        ['events', inbox],
      ] as const) {
        expect((await call('DELETE', `/api/${path}/${o.id}`, t.editor)).statusCode).toBe(204);
        await sleep(5);
      }
      // a viewer reads the trash; newest first; only rows with their own deletedAt
      const all = await trash(t.viewer, t.space);
      expect(all.map((e) => e.id)).toEqual([inbox.id, ar.id, pr.id, f.id, sep.id]);
      const folder = all.find((e) => e.id === f.id)!;
      expect(folder).toMatchObject({ type: 'folder', title: 'Folder 50%', itemsInside: 2 });
      expect(Date.parse(folder.purgeAt) - Date.parse(folder.deletedAt)).toBe(30 * 86_400_000);
      expect(all.find((e) => e.id === pr.id)!.itemsInside).toBeUndefined();
      // sections
      expect((await trash(t.viewer, t.space, '?section=inbox')).map((e) => e.id)).toEqual([
        inbox.id,
      ]);
      expect((await trash(t.viewer, t.space, '?section=projects')).map((e) => e.id)).toEqual([
        pr.id,
      ]);
      expect((await trash(t.viewer, t.space, '?section=areas')).map((e) => e.id)).toEqual([ar.id]);
      expect((await trash(t.viewer, t.space, '?section=resources')).map((e) => e.id)).toEqual([
        f.id,
        sep.id,
      ]);
      expect(err(await call('GET', `/api/spaces/${t.space}/trash?section=x`, t.viewer))).toEqual([
        400,
        { error: 'invalid_request' },
      ]);
      // a task in Tasks is listed under tasks, an event in the Calendar under calendar, neither in
      // resources (0008)
      const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Sent task' });
      const ev = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Cal event',
        timezone: 'UTC',
        startLocal: '2027-01-01T10:00',
        endLocal: '2027-01-01T11:00',
      });
      expect((await call('DELETE', `/api/tasks/${task.id}`, t.editor)).statusCode).toBe(204);
      expect((await call('DELETE', `/api/events/${ev.id}`, t.editor)).statusCode).toBe(204);
      expect((await trash(t.viewer, t.space, '?section=tasks')).map((e) => e.id)).toEqual([
        task.id,
      ]);
      expect((await trash(t.viewer, t.space, '?section=calendar')).map((e) => e.id)).toEqual([
        ev.id,
      ]);
      expect((await trash(t.viewer, t.space, '?section=resources')).map((e) => e.id)).toEqual([
        f.id,
        sep.id,
      ]);
      // a task in the Inbox stays in section inbox, not tasks
      const inboxTask = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Inbox task',
        home: 'inbox',
      });
      expect((await call('DELETE', `/api/tasks/${inboxTask.id}`, t.editor)).statusCode).toBe(204);
      expect((await trash(t.viewer, t.space, '?section=inbox')).map((e) => e.id)).toContain(
        inboxTask.id,
      );
      expect((await trash(t.viewer, t.space, '?section=tasks')).map((e) => e.id)).toEqual([
        task.id,
      ]);
      // the search is literal and case-insensitive
      expect((await trash(t.viewer, t.space, '?q=50%25')).map((e) => e.id)).toEqual([f.id]);
      expect((await trash(t.viewer, t.space, '?q=_')).map((e) => e.id)).toEqual([sep.id]);
      expect((await trash(t.viewer, t.space, '?q=PROJ')).map((e) => e.id)).toEqual([pr.id]);
      // a non-member: 404
      const stranger = await mint('list-stranger');
      expect((await call('GET', `/api/spaces/${t.space}/trash`, stranger)).statusCode).toBe(404);
    });

    it('GET /api/trash/<kind>/:id: preview with trash info, document content, project and area links', async () => {
      const t = await team('preview');
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
      const pr = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'Project',
        areaIds: [ar.id],
      });
      const kept = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Kept',
        linkTo: [{ type: 'project', id: pr.id }],
      });
      const gone = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Gone',
        linkTo: [{ type: 'project', id: pr.id }],
      });
      const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'Doc' });
      await adminQuery(`update documents set content = $2::jsonb where id = $1`, [
        doc.id,
        JSON.stringify([{ type: 'paragraph', content: 'hello' }]),
      ]);
      // not in the trash: 404
      expect((await call('GET', `/api/trash/projects/${pr.id}`, t.viewer)).statusCode).toBe(404);
      await call('DELETE', `/api/tasks/${gone.id}`, t.editor);
      await call('DELETE', `/api/projects/${pr.id}`, t.editor);
      await call('DELETE', `/api/documents/${doc.id}`, t.editor);
      const p = await call('GET', `/api/trash/projects/${pr.id}`, t.viewer);
      expect(p.statusCode).toBe(200);
      const body = p.json() as Obj & { links: { areas: Obj[]; items: Obj[] } };
      expect(body).toMatchObject({ id: pr.id, title: 'Project', deletedBy: t.editorId });
      expect(typeof body.purgeAt).toBe('string');
      expect(body.links.areas.map((x) => x.id)).toEqual([ar.id]);
      expect(body.links.items.map((x) => [x.id, x.archived])).toEqual([[kept.id, false]]);
      const d = await call('GET', `/api/trash/documents/${doc.id}`, t.viewer);
      expect(d.json()).toMatchObject({
        id: doc.id,
        content: [{ type: 'paragraph', content: 'hello' }],
      });
      // an area's preview lists its projects and items (here: none not in the trash)
      await call('DELETE', `/api/areas/${ar.id}`, t.editor);
      expect(
        (await call('GET', `/api/trash/areas/${ar.id}`, t.viewer)).json() as {
          links: unknown;
        },
      ).toMatchObject({ links: { projects: [], items: [] } });
      // a document hidden by a trashed folder is not itself an entry: 404; the folder is
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const inF = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'x',
        folderId: f.id,
      });
      await call('DELETE', `/api/folders/${f.id}`, t.editor);
      expect((await call('GET', `/api/trash/documents/${inF.id}`, t.viewer)).statusCode).toBe(404);
      expect((await call('GET', `/api/trash/folders/${f.id}`, t.viewer)).json()).toMatchObject({
        id: f.id,
      });
      const stranger = await mint('preview-stranger');
      expect((await call('GET', `/api/trash/folders/${f.id}`, stranger)).statusCode).toBe(404);
    });

    it('restore brings links back; links to items still in the trash come back with them', async () => {
      const t = await team('relink');
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const a = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'A',
        linkTo: [{ type: 'project', id: pr.id }],
      });
      const b = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'B',
        linkTo: [{ type: 'project', id: pr.id }],
      });
      await call('DELETE', `/api/tasks/${b.id}`, t.editor);
      await call('DELETE', `/api/projects/${pr.id}`, t.editor);
      expect((await call('POST', `/api/projects/${pr.id}/restore`, t.editor)).statusCode).toBe(200);
      const links = async () =>
        (
          (await call('GET', `/api/projects/${pr.id}/links`, t.viewer)).json() as {
            items: { id: string }[];
          }
        ).items.map((x) => x.id);
      expect(await links()).toEqual([a.id]);
      expect((await call('POST', `/api/tasks/${b.id}/restore`, t.editor)).statusCode).toBe(200);
      expect(await links()).toEqual([a.id, b.id]);
    });

    it('restoring an area or a folder brings its links back', async () => {
      const t = await team('relink2');
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const ar = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
      expect(
        (
          await call('POST', '/api/links', t.editor, {
            from: { type: 'project', id: pr.id },
            to: { type: 'area', id: ar.id },
          })
        ).statusCode,
      ).toBe(201);
      const item = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'I',
        linkTo: [{ type: 'area', id: ar.id }],
      });
      await call('DELETE', `/api/areas/${ar.id}`, t.editor);
      expect(
        (
          (await call('GET', `/api/projects/${pr.id}/links`, t.viewer)).json() as {
            areas: unknown[];
          }
        ).areas,
      ).toEqual([]);
      expect((await call('POST', `/api/areas/${ar.id}/restore`, t.editor)).statusCode).toBe(200);
      const areaLinks = (await call('GET', `/api/areas/${ar.id}/links`, t.viewer)).json() as {
        projects: Obj[];
        items: Obj[];
      };
      expect([ids(areaLinks.projects), ids(areaLinks.items)]).toEqual([[pr.id], [item.id]]);
      // a folder's links to items elsewhere in Resources
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const res = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'R',
        home: 'resources',
      });
      expect(
        (
          await call('POST', '/api/links', t.editor, {
            from: { type: 'folder', id: f.id },
            to: { type: 'document', id: res.id },
          })
        ).statusCode,
      ).toBe(201);
      const linkEntries = async () =>
        (
          (
            await call('GET', `/api/spaces/${t.space}/resources?folderId=${f.id}`, t.viewer)
          ).json() as {
            items: { entry: string; item?: { id: string } }[];
          }
        ).items
          .filter((e) => e.entry === 'link')
          .map((e) => e.item!.id);
      expect(await linkEntries()).toEqual([res.id]);
      await call('DELETE', `/api/folders/${f.id}`, t.editor);
      expect((await call('POST', `/api/folders/${f.id}/restore`, t.editor)).statusCode).toBe(200);
      expect(await linkEntries()).toEqual([res.id]);
    });

    it('concurrency: empty_trash skips an entry restored meanwhile and returns it', async () => {
      const t = await team('emptyconc');
      const a = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Restored meanwhile' });
      const b = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Gone' });
      await call('DELETE', `/api/tasks/${a.id}`, t.editor);
      await call('DELETE', `/api/tasks/${b.id}`, t.editor);
      const appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
      const ca = new pg.Client({ connectionString: appUrl });
      const cb = new pg.Client({ connectionString: appUrl });
      await ca.connect();
      await cb.connect();
      const as = async (c: pg.Client, user: string) => {
        await c.query('begin');
        await c.query('set local role organizer_app');
        await c.query(`select set_config('app.user_id', $1, true)`, [user]);
      };
      try {
        // A holds the entry (as a restore does) ...
        await as(ca, t.editorId);
        await ca.query(`select 1 from tasks where id = $1 for no key update`, [a.id]);
        // ... B empties the trash and blocks on it ...
        await as(cb, t.ownerId);
        const pidB = (await cb.query<{ p: number }>('select pg_backend_pid() as p')).rows[0]!.p;
        const emptied = cb.query<{ deleted: number; skipped: unknown }>(
          `select deleted, skipped from empty_trash($1)`,
          [t.space],
        );
        let blocked = false;
        for (let i = 0; i < 200 && !blocked; i++) {
          const { rows } = await adminQuery<{ w: string | null }>(
            `select wait_event_type as w from pg_stat_activity where pid = $1`,
            [pidB],
          );
          blocked = rows[0]?.w === 'Lock';
          if (!blocked) await sleep(25);
        }
        expect(blocked).toBe(true);
        // ... A restores and commits: B skips it and removes the other one
        await ca.query(`update tasks set deleted_at = null where id = $1`, [a.id]);
        await ca.query('commit');
        expect((await emptied).rows[0]).toEqual({
          deleted: 1,
          skipped: [{ type: 'task', id: a.id, title: 'Restored meanwhile' }],
        });
        await cb.query('commit');
        expect((await call('GET', `/api/tasks/${a.id}`, t.viewer)).statusCode).toBe(200);
        expect((await adminQuery(`select 1 from tasks where id = $1`, [b.id])).rowCount).toBe(0);
      } finally {
        await ca.end();
        await cb.end();
      }
    });

    it('DELETE /api/trash/<kind>/:id: owner only, not_in_trash, revisions and link log go, folder contents', async () => {
      const t = await team('forever');
      const pr = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const x = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'X',
        linkTo: [{ type: 'project', id: pr.id }],
      });
      // live: 409 not_in_trash
      expect(err(await call('DELETE', `/api/trash/projects/${pr.id}`, t.owner))).toEqual([
        409,
        { error: 'not_in_trash' },
      ]);
      await call('DELETE', `/api/projects/${pr.id}`, t.editor);
      for (const who of [t.viewer, t.editor]) {
        expect(err(await call('DELETE', `/api/trash/projects/${pr.id}`, who))).toEqual([
          403,
          { error: 'forbidden' },
        ]);
      }
      const stranger = await mint('forever-stranger');
      expect(err(await call('DELETE', `/api/trash/projects/${pr.id}`, stranger))).toEqual([
        404,
        { error: 'not_found' },
      ]);
      expect((await call('DELETE', `/api/trash/projects/${pr.id}`, t.owner)).statusCode).toBe(204);
      expect((await call('GET', `/api/trash/projects/${pr.id}`, t.owner)).statusCode).toBe(404);
      expect(err(await call('DELETE', `/api/trash/projects/${pr.id}`, t.owner))).toEqual([
        404,
        { error: 'not_found' },
      ]);
      const left = await adminQuery<{ r: number; l: number }>(
        `select (select count(*) from revisions where entity_id = $1)::int as r,
                (select count(*) from link_log where owner_id = $1 or target_id = $1)::int as l`,
        [pr.id],
      );
      expect(left.rows[0]).toEqual({ r: 0, l: 0 });
      expect((await call('GET', `/api/tasks/${x.id}`, t.viewer)).statusCode).toBe(200);
      // a folder: hidden items go with it, a separately trashed item moves to the Inbox (still trashed)
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const hidden = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'H',
        folderId: f.id,
      });
      const sep = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'S',
        folderId: f.id,
      });
      await call('DELETE', `/api/documents/${sep.id}`, t.editor);
      await call('DELETE', `/api/folders/${f.id}`, t.editor);
      expect((await call('DELETE', `/api/trash/folders/${f.id}`, t.owner)).statusCode).toBe(204);
      expect(
        (await adminQuery(`select 1 from documents where id = $1`, [hidden.id])).rowCount,
      ).toBe(0);
      const moved = await call('GET', `/api/trash/documents/${sep.id}`, t.viewer);
      expect(moved.json()).toMatchObject({ home: 'inbox', folderId: null });
      expect((await trash(t.viewer, t.space, '?section=inbox')).map((e) => e.id)).toEqual([sep.id]);
    });

    it('POST /api/spaces/:id/trash/empty: owner only; removes every entry', async () => {
      const t = await team('empty');
      const a = await create(t.editor, 'tasks', { spaceId: t.space, title: 'A' });
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      await create(t.editor, 'documents', { spaceId: t.space, title: 'D', folderId: f.id });
      const live = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Live' });
      await call('DELETE', `/api/tasks/${a.id}`, t.editor);
      await call('DELETE', `/api/folders/${f.id}`, t.editor);
      for (const who of [t.viewer, t.editor]) {
        expect(err(await call('POST', `/api/spaces/${t.space}/trash/empty`, who))).toEqual([
          403,
          { error: 'forbidden' },
        ]);
      }
      const stranger = await mint('empty-stranger');
      expect((await call('POST', `/api/spaces/${t.space}/trash/empty`, stranger)).statusCode).toBe(
        404,
      );
      const res = await call('POST', `/api/spaces/${t.space}/trash/empty`, t.owner);
      expect([res.statusCode, res.json()]).toEqual([200, { deleted: 2, skipped: [] }]);
      expect(await trash(t.viewer, t.space)).toEqual([]);
      expect((await call('GET', `/api/tasks/${live.id}`, t.viewer)).statusCode).toBe(200);
    });

    it('POST /api/spaces/:id/delete-forever: trashed only, owner, exact name; purgeAt in Deleted spaces', async () => {
      const t = await team('spacegone');
      const name = 'spacegone space';
      const body = { confirmName: name };
      const url = `/api/spaces/${t.space}/delete-forever`;
      expect(err(await call('POST', url, t.owner, body))).toEqual([409, { error: 'not_in_trash' }]);
      expect((await call('DELETE', `/api/spaces/${t.space}`, t.owner)).statusCode).toBe(204);
      const deleted = (await call('GET', '/api/spaces/trash', t.owner)).json() as {
        spaces: { id: string; deletedAt: string; purgeAt: string }[];
      };
      const entry = deleted.spaces.find((s) => s.id === t.space)!;
      expect(Date.parse(entry.purgeAt) - Date.parse(entry.deletedAt)).toBe(30 * 86_400_000);
      expect(err(await call('POST', url, t.editor, body))).toEqual([403, { error: 'forbidden' }]);
      const stranger = await mint('spacegone-stranger');
      expect(err(await call('POST', url, stranger, body))).toEqual([404, { error: 'not_found' }]);
      expect(err(await call('POST', url, t.owner, { confirmName: name.toUpperCase() }))).toEqual([
        422,
        { error: 'name_mismatch' },
      ]);
      expect(err(await call('POST', url, t.owner, { confirmName: ` ${name}` }))).toEqual([
        422,
        { error: 'name_mismatch' },
      ]);
      expect(err(await call('POST', url, t.owner, {}))).toEqual([
        400,
        { error: 'invalid_request' },
      ]);
      expect((await call('POST', url, t.owner, body)).statusCode).toBe(204);
      expect(
        (await adminQuery(`select 1 from revisions where space_id = $1`, [t.space])).rowCount,
      ).toBe(0);
      expect((await adminQuery(`select 1 from spaces where id = $1`, [t.space])).rowCount).toBe(0);
      expect(err(await call('POST', url, t.owner, body))).toEqual([404, { error: 'not_found' }]);
      // a personal space is never in the trash
      const mine = await me(t.owner);
      expect(
        err(
          await call('POST', `/api/spaces/${mine.personalSpaceId}/delete-forever`, t.owner, {
            confirmName: 'Personal',
          }),
        ),
      ).toEqual([409, { error: 'not_in_trash' }]);
    });

    it('concurrency: a create into a folder whose archive is not committed waits and gets 409 archived', async () => {
      const t = await team('placeconc');
      const f = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
      const c = new pg.Client({ connectionString: appUrl });
      await c.connect();
      try {
        await c.query('begin');
        await c.query('set local role organizer_app');
        await c.query(`select set_config('app.user_id', $1, true)`, [t.editorId]);
        const pid = (await c.query<{ p: number }>('select pg_backend_pid() as p')).rows[0]!.p;
        // as the API's archive of a folder: FOR UPDATE, then archived_at
        await c.query(`select 1 from folders where id = $1 for update`, [f.id]);
        await c.query(`update folders set archived_at = now() where id = $1`, [f.id]);
        const created = call('POST', '/api/documents', t.editor, {
          spaceId: t.space,
          title: 'late',
          folderId: f.id,
        });
        // wait until another backend than c waits on a lock (the API's insert)
        let blocked = false;
        for (let i = 0; i < 200 && !blocked; i++) {
          const { rows } = await adminQuery<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity
              where datname = $1 and wait_event_type = 'Lock' and pid <> $2`,
            [DB_NAME, pid],
          );
          blocked = (rows[0]?.n ?? 0) > 0;
          if (!blocked) await sleep(25);
        }
        expect(blocked).toBe(true);
        await c.query('commit');
        expect(err(await created)).toEqual([409, { error: 'archived' }]);
      } finally {
        await c.end();
      }
    });
  },
);
