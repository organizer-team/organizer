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
const adminUrl = dbTestAdminUrl('inbox-entries.db.test.ts');
const DB_NAME = 'organizer_api_inbox_test';
const LOGIN = 'organizer_api_inbox_test_login';
const PASSWORD = 'organizer-api-inbox-test-login';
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
  'inbox entries: routes, lists, search, links, trash, archive, history (real database)',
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

    interface Entry {
      id: string;
      spaceId: string;
      title: string;
      description: string;
      home: string;
      folderId: string | null;
      version: number;
      archivedAt: string | null;
      [k: string]: unknown;
    }
    const json = (res: { json: () => unknown }) => res.json() as Entry;

    async function create(t: string, body: object): Promise<Entry> {
      const res = await call('POST', '/api/inbox-entries', t, body);
      expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
      return json(res);
    }
    const count = async (space: string) =>
      Number(
        (await q('select count(*)::int as n from inbox_entries where space_id = $1', [space]))
          .rows[0].n,
      );

    it('creates an entry in the Inbox: empty title allowed, text, 201; viewer 403, non-member 404', async () => {
      const t = await team('create');
      const e = await create(t.editor, { spaceId: t.space, description: 'Buy milk\nand bread' });
      expect(e).toMatchObject({
        spaceId: t.space,
        title: '',
        description: 'Buy milk\nand bread',
        home: 'inbox',
        folderId: null,
        version: 1,
        createdBy: t.editorId,
        updatedBy: t.editorId,
        archivedAt: null,
        archivedBy: null,
      });
      const titled = await create(t.owner, { spaceId: t.space, title: '  Idea  ' });
      expect([titled.title, titled.description]).toEqual(['Idea', '']);
      expect(json(await call('GET', `/api/inbox-entries/${e.id}`, t.viewer)).description).toBe(
        'Buy milk\nand bread',
      );
      const viewer = await call('POST', '/api/inbox-entries', t.viewer, { spaceId: t.space });
      expect(viewer.statusCode).toBe(403);
      const stranger = await mint('create-stranger');
      expect(
        (await call('POST', '/api/inbox-entries', stranger, { spaceId: t.space })).statusCode,
      ).toBe(404);
      expect((await call('GET', `/api/inbox-entries/${e.id}`, stranger)).statusCode).toBe(404);
      expect(
        (
          await call('PATCH', `/api/inbox-entries/${e.id}`, stranger, {
            baseVersion: 1,
            description: 'x',
          })
        ).statusCode,
      ).toBe(404);
    });

    it('refuses home, folderId, position, a long title or text (400)', async () => {
      const t = await team('bad');
      for (const extra of [
        { home: 'inbox' },
        { home: 'resources' },
        { folderId: null },
        { position: 'a0' },
        { title: 'x'.repeat(201) },
        { description: 'x'.repeat(10001) },
        { linkTo: [{ type: 'folder', id: t.space }] },
      ]) {
        const res = await call('POST', '/api/inbox-entries', t.owner, {
          spaceId: t.space,
          ...extra,
        });
        expect([extra, res.statusCode, res.json()]).toEqual([
          extra,
          400,
          { error: 'invalid_request' },
        ]);
      }
      expect(await count(t.space)).toBe(0);
      const e = await create(t.owner, { spaceId: t.space });
      for (const extra of [{ home: 'inbox' }, { folderId: null }, { position: 'a1' }]) {
        const res = await call('PATCH', `/api/inbox-entries/${e.id}`, t.owner, {
          baseVersion: 1,
          ...extra,
        });
        expect(res.statusCode).toBe(400);
      }
      expect(
        (await call('POST', `/api/inbox-entries/${e.id}/move`, t.owner, { home: 'inbox' }))
          .statusCode,
      ).toBe(404);
    });

    it('creates with linkTo (projects and areas) in one transaction; any invalid target fails the whole create', async () => {
      const t = await team('link');
      const project = json(
        await call('POST', '/api/projects', t.owner, { spaceId: t.space, title: 'P' }),
      );
      const area = json(
        await call('POST', '/api/areas', t.owner, { spaceId: t.space, title: 'A' }),
      );
      const e = await create(t.editor, {
        spaceId: t.space,
        title: 'Linked',
        linkTo: [
          { type: 'project', id: project.id },
          { type: 'area', id: area.id },
        ],
      });
      expect([e.home, e.folderId]).toEqual(['inbox', null]);
      const pl = (await call('GET', `/api/projects/${project.id}/links`, t.viewer)).json() as {
        items: { type: string; id: string; title: string; firstLine?: string }[];
      };
      expect(pl.items).toEqual([
        expect.objectContaining({
          type: 'inbox',
          id: e.id,
          title: 'Linked',
          firstLine: '',
          // every item entry carries its home (the web's "In Inbox" marker, PR 13)
          home: 'inbox',
        }),
      ]);
      const al = (await call('GET', `/api/areas/${area.id}/links`, t.viewer)).json() as {
        items: { type: string; id: string }[];
      };
      expect(al.items.map((i) => [i.type, i.id])).toEqual([['inbox', e.id]]);
      const chips = (await call('GET', `/api/inbox-entries/${e.id}/links`, t.viewer)).json() as {
        home: { type: string };
        projects: { id: string }[];
        areas: { id: string }[];
      };
      expect([
        chips.home.type,
        chips.projects.map((p) => p.id),
        chips.areas.map((a) => a.id),
      ]).toEqual(['inbox', [project.id], [area.id]]);

      // invalid targets: nothing is created
      const other = await newSpace(t.owner, 'Other');
      const otherArea = json(
        await call('POST', '/api/areas', t.owner, { spaceId: other, title: 'OA' }),
      );
      const before = await count(t.space);
      const cases: [object, number, string][] = [
        [{ type: 'area', id: '00000000-0000-4000-8000-000000000000' }, 404, 'not_found'],
        [{ type: 'area', id: otherArea.id }, 422, 'cross_space'],
        [{ type: 'project', id: area.id }, 404, 'not_found'],
      ];
      for (const [target, status, error] of cases) {
        const res = await call('POST', '/api/inbox-entries', t.owner, {
          spaceId: t.space,
          title: 'Fails',
          linkTo: [{ type: 'project', id: project.id }, target],
        });
        expect([target, res.statusCode, res.json()]).toEqual([target, status, { error }]);
      }
      expect(await count(t.space)).toBe(before);
      expect(
        Number(
          (await q(`select count(*)::int as n from item_links where project_id = $1`, [project.id]))
            .rows[0].n,
        ),
      ).toBe(1);

      // POST /api/links: a project or area links an inbox entry (with or without to.type); a folder does not
      const loose = await create(t.owner, { spaceId: t.space, description: 'loose\nsecond' });
      const linked = await call('POST', '/api/links', t.owner, {
        from: { type: 'project', id: project.id },
        to: { type: 'inbox', id: loose.id },
      });
      expect([linked.statusCode, (linked.json() as { to: unknown }).to]).toEqual([
        201,
        { type: 'inbox', id: loose.id },
      ]);
      const untyped = await call('POST', '/api/links', t.owner, {
        from: { type: 'area', id: area.id },
        to: { id: loose.id },
      });
      expect([untyped.statusCode, (untyped.json() as { to: { type: string } }).to.type]).toEqual([
        201,
        'inbox',
      ]);
      const folder = json(
        await call('POST', '/api/folders', t.owner, { spaceId: t.space, title: 'F' }),
      );
      const fl = await call('POST', '/api/links', t.owner, {
        from: { type: 'folder', id: folder.id },
        to: { id: loose.id },
      });
      expect([fl.statusCode, fl.json()]).toEqual([422, { error: 'invalid_request' }]);
      const pl2 = (await call('GET', `/api/projects/${project.id}/links`, t.owner)).json() as {
        items: { id: string; firstLine?: string }[];
      };
      expect(pl2.items.find((i) => i.id === loose.id)?.firstLine).toBe('loose');
    });

    it('PATCH with baseVersion: merges other fields, 409 on the same field, 422 ahead; history and restore of a version', async () => {
      const t = await team('patch');
      const e = await create(t.owner, { spaceId: t.space, title: 'One', description: 'first' });
      const p1 = await call('PATCH', `/api/inbox-entries/${e.id}`, t.editor, {
        baseVersion: 1,
        description: 'second',
      });
      expect([p1.statusCode, json(p1).version, json(p1).description]).toEqual([200, 2, 'second']);
      const merged = await call('PATCH', `/api/inbox-entries/${e.id}`, t.owner, {
        baseVersion: 1,
        title: 'Two',
      });
      expect([merged.statusCode, json(merged).title, json(merged).description]).toEqual([
        200,
        'Two',
        'second',
      ]);
      const conflict = await call('PATCH', `/api/inbox-entries/${e.id}`, t.owner, {
        baseVersion: 1,
        description: 'third',
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toMatchObject({
        error: 'conflict',
        conflictingFields: ['description'],
        current: { description: 'second' },
      });
      const ahead = await call('PATCH', `/api/inbox-entries/${e.id}`, t.owner, {
        baseVersion: 9,
        description: 'x',
      });
      expect(ahead.statusCode).toBe(422);
      expect(
        (
          await call('PATCH', `/api/inbox-entries/${e.id}`, t.viewer, {
            baseVersion: 3,
            description: 'v',
          })
        ).statusCode,
      ).toBe(403);

      const revs = (await call('GET', `/api/inbox-entries/${e.id}/revisions`, t.viewer)).json() as {
        items: { version: number; changedFields: string[] }[];
      };
      expect(revs.items.map((r) => [r.version, r.changedFields])).toEqual([
        [3, ['title']],
        [2, ['description']],
        [1, []],
      ]);
      const v1 = (await call('GET', `/api/inbox-entries/${e.id}/revisions/1`, t.viewer)).json() as {
        snapshot: Entry;
      };
      expect([v1.snapshot.title, v1.snapshot.description, v1.snapshot.home]).toEqual([
        'One',
        'first',
        'inbox',
      ]);
      const stale = await call('POST', `/api/inbox-entries/${e.id}/revisions/1/restore`, t.owner, {
        baseVersion: 2,
      });
      expect(stale.statusCode).toBe(409);
      const restored = await call(
        'POST',
        `/api/inbox-entries/${e.id}/revisions/1/restore`,
        t.editor,
        { baseVersion: 3 },
      );
      expect([
        restored.statusCode,
        json(restored).title,
        json(restored).description,
        json(restored).version,
      ]).toEqual([200, 'One', 'first', 4]);
      const after = (
        await call('GET', `/api/inbox-entries/${e.id}/revisions?limit=1`, t.owner)
      ).json() as {
        items: { kind: string }[];
      };
      expect(after.items[0]!.kind).toBe('restore');
    });

    it('trash and restore; the trash list (section inbox), preview and delete forever', async () => {
      const t = await team('trash');
      const e = await create(t.editor, { spaceId: t.space, description: '\n  First line  \nmore' });
      expect((await call('DELETE', `/api/inbox-entries/${e.id}`, t.viewer)).statusCode).toBe(403);
      expect((await call('DELETE', `/api/inbox-entries/${e.id}`, t.editor)).statusCode).toBe(204);
      expect((await call('GET', `/api/inbox-entries/${e.id}`, t.editor)).statusCode).toBe(404);
      const trash = (
        await call('GET', `/api/spaces/${t.space}/trash?section=inbox`, t.viewer)
      ).json() as {
        items: { type: string; id: string; title: string; firstLine?: string }[];
      };
      expect(trash.items).toEqual([
        expect.objectContaining({ type: 'inbox', id: e.id, title: '', firstLine: 'First line' }),
      ]);
      const preview = await call('GET', `/api/trash/inbox-entries/${e.id}`, t.viewer);
      expect([preview.statusCode, json(preview).description]).toEqual([
        200,
        '\n  First line  \nmore',
      ]);
      const back = await call('POST', `/api/inbox-entries/${e.id}/restore`, t.editor);
      expect([back.statusCode, json(back).home]).toEqual([200, 'inbox']);
      expect((await call('DELETE', `/api/inbox-entries/${e.id}`, t.editor)).statusCode).toBe(204);
      expect((await call('DELETE', `/api/trash/inbox-entries/${e.id}`, t.editor)).statusCode).toBe(
        403,
      );
      expect((await call('DELETE', `/api/trash/inbox-entries/${e.id}`, t.owner)).statusCode).toBe(
        204,
      );
      expect(await count(t.space)).toBe(0);
      expect(
        Number(
          (await q('select count(*)::int as n from entities where id = $1', [e.id])).rows[0].n,
        ),
      ).toBe(0);
    });

    it('archive and unarchive; the Archive list (section inbox); read only while archived', async () => {
      const t = await team('archive');
      const e = await create(t.owner, { spaceId: t.space, title: 'Old idea' });
      expect(
        (await call('POST', `/api/inbox-entries/${e.id}/archive`, t.viewer, { baseVersion: 1 }))
          .statusCode,
      ).toBe(403);
      const a = await call('POST', `/api/inbox-entries/${e.id}/archive`, t.editor, {
        baseVersion: 1,
      });
      expect([a.statusCode, json(a).archivedBy]).toEqual([200, t.editorId]);
      const again = await call('POST', `/api/inbox-entries/${e.id}/archive`, t.editor, {
        baseVersion: 2,
      });
      expect([again.statusCode, again.json()]).toEqual([409, { error: 'archived' }]);
      const edit = await call('PATCH', `/api/inbox-entries/${e.id}`, t.owner, {
        baseVersion: 2,
        description: 'x',
      });
      expect([edit.statusCode, edit.json()]).toEqual([409, { error: 'archived' }]);
      const list = (
        await call('GET', `/api/spaces/${t.space}/archive?section=inbox`, t.viewer)
      ).json() as {
        items: { type: string; id: string; title: string; firstLine?: string }[];
      };
      expect(list.items).toEqual([
        expect.objectContaining({ type: 'inbox', id: e.id, title: 'Old idea', firstLine: '' }),
      ]);
      const inbox = (await call('GET', `/api/spaces/${t.space}/inbox`, t.owner)).json() as {
        items: { id: string }[];
      };
      expect(inbox.items.map((i) => i.id)).not.toContain(e.id);
      const u = await call('POST', `/api/inbox-entries/${e.id}/unarchive`, t.editor);
      expect([u.statusCode, json(u).archivedAt, json(u).home]).toEqual([200, null, 'inbox']);
    });

    it('the Inbox list and counts include inbox entries (type inbox, links)', async () => {
      const t = await team('lists');
      const area = json(
        await call('POST', '/api/areas', t.owner, { spaceId: t.space, title: 'Home' }),
      );
      const task = json(
        await call('POST', '/api/tasks', t.owner, { spaceId: t.space, title: 'T', home: 'inbox' }),
      );
      const e = await create(t.owner, {
        spaceId: t.space,
        description: 'note',
        linkTo: [{ type: 'area', id: area.id }],
      });
      const inbox = (await call('GET', `/api/spaces/${t.space}/inbox`, t.viewer)).json() as {
        items: {
          type: string;
          id: string;
          description?: string;
          links: { id: string; kind: string }[];
        }[];
      };
      expect(inbox.items.map((i) => [i.type, i.id])).toEqual([
        ['inbox', e.id],
        ['task', task.id],
      ]);
      expect(inbox.items[0]).toMatchObject({
        description: 'note',
        links: [{ id: area.id, kind: 'area' }],
      });
      const counts = (await call('GET', `/api/spaces/${t.space}/counts`, t.viewer)).json() as {
        inbox: number;
        inboxReady: number;
      };
      // inboxReady: the Inbox items that have a kind (not inbox entries)
      expect([counts.inbox, counts.inboxReady]).toEqual([2, 1]);
    });

    it('search finds titles and text (type inbox, home inbox, snippet); resolve answers type inbox', async () => {
      const t = await team('search');
      const titled = await create(t.owner, { spaceId: t.space, title: 'Qwzinboxtitle' });
      const texted = await create(t.owner, {
        spaceId: t.space,
        description: 'intro\nsome qwzinboxtext here',
      });
      const r1 = (await call('GET', '/api/search?q=qwzinboxtitle', t.viewer)).json() as {
        items: { type: string; id: string; home: string; folderId: string | null }[];
      };
      expect(r1.items).toEqual([
        expect.objectContaining({ type: 'inbox', id: titled.id, home: 'inbox', folderId: null }),
      ]);
      const r2 = (await call('GET', '/api/search?q=qwzinboxtext', t.viewer)).json() as {
        items: {
          type: string;
          id: string;
          title: string;
          firstLine?: string;
          snippet?: { text: string };
        }[];
        textSearched: boolean;
      };
      expect(r2.textSearched).toBe(true);
      expect(r2.items).toEqual([
        expect.objectContaining({ type: 'inbox', id: texted.id, title: '', firstLine: 'intro' }),
      ]);
      expect(r2.items[0]!.snippet?.text).toContain('qwzinboxtext');
      await call('DELETE', `/api/inbox-entries/${titled.id}`, t.owner);
      const res = (
        await call('POST', '/api/items/resolve', t.viewer, { ids: [texted.id, titled.id] })
      ).json() as {
        items: { id: string; status: string; type?: string }[];
      };
      expect(res.items.map((i) => [i.status, i.type])).toEqual([
        ['ok', 'inbox'],
        ['trashed', 'inbox'],
      ]);
      const stranger = await mint('search-stranger');
      const none = (
        await call('POST', '/api/items/resolve', stranger, { ids: [texted.id] })
      ).json() as {
        items: { status: string }[];
      };
      expect(none.items[0]!.status).toBe('no_access');
    });

    it("the Activity feed shows an entry's create, edit and trash (target type inbox)", async () => {
      const t = await team('activity');
      const e = await create(t.owner, { spaceId: t.space, title: 'Feed' });
      await call('PATCH', `/api/inbox-entries/${e.id}`, t.owner, {
        baseVersion: 1,
        description: 'more',
      });
      await call('DELETE', `/api/inbox-entries/${e.id}`, t.owner);
      const feed = (await call('GET', `/api/activity?spaceId=${t.space}`, t.viewer)).json() as {
        items: { kind: string; target: { type: string; id: string; state: string } | null }[];
      };
      const mine = feed.items.filter((i) => i.target?.id === e.id);
      expect(mine.map((i) => i.kind)).toEqual(['trash', 'edited', 'created']);
      expect(mine.every((i) => i.target!.type === 'inbox' && i.target!.state === 'trashed')).toBe(
        true,
      );
    });
  },
);
