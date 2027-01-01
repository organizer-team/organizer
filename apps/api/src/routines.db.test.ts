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
const adminUrl = dbTestAdminUrl('routines.db.test.ts');
const DB_NAME = 'organizer_api_routines_test';
const LOGIN = 'organizer_api_routines_test_login';
const PASSWORD = 'organizer-api-routines-test-login';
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

/** The server's clock in these tests (`buildApp({ now })`): 12:00 UTC on 10 June 2026. */
const NOW = Date.parse('2026-06-10T12:00:00Z');

describe.skipIf(!adminUrl)(
  'routines: repeating tasks, complete, completions, undo (real database)',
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
        now: () => NOW,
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
      status: string;
      dueDate: string | null;
      repeatRule: string | null;
      repeatStart: string | null;
      repeatMode: string;
      repeatCount: number;
      [k: string]: unknown;
    }
    interface Completion {
      id: string;
      completedAt: string;
      completedBy: string | null;
      dueDate: string | null;
      nextDueDate: string | null;
      taskVersion: number;
    }
    const json = (res: { json: () => unknown }) => res.json() as Obj;

    /**
     * Today (UTC, the server's date at the fixed clock `NOW`, `buildApp({ now })`) plus `n` days,
     * `YYYY-MM-DD`; never the wall clock.
     */
    const BASE = NOW;
    const day = (n = 0) => new Date(BASE + n * 86_400_000).toISOString().slice(0, 10);
    const T = day();
    const compact = (d: string) => d.replaceAll('-', '');
    const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const weekday = (d: string) => WD[new Date(`${d}T00:00:00Z`).getUTCDay()]!;

    async function create(tok: string, body: object): Promise<Obj> {
      const res = await call('POST', '/api/tasks', tok, { spaceId: t.space, title: 'R', ...body });
      expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
      return json(res);
    }

    async function complete(tok: string, task: Obj | string, body: object = {}, base?: number) {
      const id = typeof task === 'string' ? task : task.id;
      const baseVersion = base ?? (typeof task === 'string' ? 1 : (await getTask(tok, id)).version);
      return call('POST', `/api/tasks/${id}/complete`, tok, {
        baseVersion,
        completedOn: T,
        ...body,
      });
    }

    async function completeOk(tok: string, task: Obj, body: object = {}) {
      const res = await complete(tok, task, body);
      expect([res.statusCode, res.json()]).toEqual([200, expect.anything()]);
      return res.json() as { task: Obj; completion: Completion | null };
    }

    const getTask = async (tok: string, id: string) =>
      json(await call('GET', `/api/tasks/${id}`, tok));

    async function completions(tok: string, id: string, query = '') {
      const res = await call('GET', `/api/tasks/${id}/completions${query}`, tok);
      expect(res.statusCode).toBe(200);
      return res.json() as { items: Completion[]; nextCursor: string | null };
    }

    let t: Awaited<ReturnType<typeof team>>;
    beforeAll(async () => {
      t = await team('rt');
    });

    it('by_schedule: the next date after the due date; a hand-edited date is followed by the rule', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=WEEKLY', dueDate: T });
      expect(r).toMatchObject({ repeatStart: T, repeatMode: 'by_schedule', repeatCount: 0 });
      let out = await completeOk(t.editor, r);
      expect(out.task).toMatchObject({
        dueDate: day(7),
        status: 'todo',
        done: false,
        completedAt: null,
        repeatCount: 1,
        version: 2,
      });
      expect(out.completion).toEqual({
        id: expect.any(String),
        completedAt: expect.any(String),
        completedBy: t.editorId,
        dueDate: T,
        nextDueDate: day(7),
        durationSeconds: 0,
        timeLogCount: 0,
      });
      // hand-edited to T+9: the rule (anchored on T) continues with T+14
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 2,
        dueDate: day(9),
      });
      expect(res.statusCode).toBe(200);
      out = await completeOk(t.editor, r);
      expect(out.task.dueDate).toBe(day(14));
      // no due date: the first date of the rule after completedOn
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: out.task.version,
        dueDate: null,
      });
      expect(res.statusCode).toBe(200);
      out = await completeOk(t.editor, r);
      expect(out.task).toMatchObject({ dueDate: day(7), repeatCount: 3 });
    });

    it('from_completion: one step from completedOn', async () => {
      const r = await create(t.editor, {
        repeatRule: 'FREQ=DAILY;INTERVAL=3',
        repeatMode: 'from_completion',
        dueDate: day(-5),
      });
      const out = await completeOk(t.editor, r);
      expect(out.task.dueDate).toBe(day(3));
      expect(out.completion).toMatchObject({ dueDate: day(-5), nextDueDate: day(3) });
      const w = await create(t.editor, {
        repeatRule: `FREQ=WEEKLY;BYDAY=${weekday(day(2))}`,
        repeatMode: 'from_completion',
        dueDate: day(-1),
      });
      expect((await completeOk(t.editor, w)).task.dueDate).toBe(day(2));
    });

    it('ask: the scheduled date when absent, the given date, or no date with null', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', repeatMode: 'ask', dueDate: T });
      let out = await completeOk(t.editor, r);
      expect(out.task.dueDate).toBe(day(1));
      out = await completeOk(t.editor, r, { nextDueDate: day(10) });
      expect(out.task.dueDate).toBe(day(10));
      expect(out.completion?.nextDueDate).toBe(day(10));
      out = await completeOk(t.editor, r, { nextDueDate: null });
      expect(out.task).toMatchObject({ dueDate: null, status: 'todo', repeatRule: 'FREQ=DAILY' });
      expect(out.completion?.nextDueDate).toBeNull();
      // the next completion of an undated routine computes from completedOn
      out = await completeOk(t.editor, r);
      expect(out.task.dueDate).toBe(day(1));
      // nextDueDate is only for mode ask
      const s = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      const res = await complete(t.editor, s, { nextDueDate: day(3) });
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
    });

    it('UNTIL ends the routine: done, rule cleared, logged with nextDueDate null, undoable', async () => {
      const r = await create(t.editor, {
        repeatRule: `FREQ=DAILY;UNTIL=${compact(day(1))}`,
        dueDate: T,
      });
      let out = await completeOk(t.editor, r);
      expect(out.task).toMatchObject({ dueDate: day(1), status: 'todo' });
      out = await completeOk(t.editor, r);
      expect(out.task).toMatchObject({
        status: 'done',
        done: true,
        repeatRule: null,
        dueDate: day(1),
        repeatCount: 2,
      });
      expect(out.task.completedAt).not.toBeNull();
      expect(out.completion).toMatchObject({ dueDate: day(1), nextDueDate: null });
      const res = await call(
        'POST',
        `/api/tasks/${r.id}/completions/${out.completion!.id}/undo`,
        t.editor,
        { baseVersion: out.task.version },
      );
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({
        status: 'todo',
        repeatRule: `FREQ=DAILY;UNTIL=${compact(day(1))}`,
        dueDate: day(1),
        repeatCount: 1,
        version: out.task.version + 1,
      });
      expect((await completions(t.viewer, r.id)).items).toHaveLength(1);
    });

    it('COUNT ends the routine with the last completion', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY;COUNT=2', dueDate: T });
      let out = await completeOk(t.editor, r);
      expect(out.task).toMatchObject({ status: 'todo', repeatCount: 1, dueDate: day(1) });
      out = await completeOk(t.editor, r);
      expect(out.task).toMatchObject({ status: 'done', repeatRule: null, repeatCount: 2 });
      expect(out.completion?.nextDueDate).toBeNull();
      const res = await call(
        'POST',
        `/api/tasks/${r.id}/completions/${out.completion!.id}/undo`,
        t.editor,
        { baseVersion: out.task.version },
      );
      expect(json(res)).toMatchObject({ status: 'todo', repeatRule: 'FREQ=DAILY;COUNT=2' });
    });

    it('completedOn must be within one day of the server date', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      for (const d of [day(-2), day(2), '2020-01-01']) {
        const res = await complete(t.editor, r, { completedOn: d });
        expect([d, res.statusCode, res.json()]).toEqual([d, 400, { error: 'invalid_request' }]);
      }
      for (const d of [day(-1), day(1)]) {
        const res = await complete(t.editor, r, { completedOn: d });
        expect([d, res.statusCode]).toEqual([d, 200]);
      }
      const res = await call('POST', '/api/tasks', t.editor, {
        spaceId: t.space,
        title: 'x',
        repeatRule: 'FREQ=DAILY',
        today: day(3),
      });
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
    });

    it('a task that does not repeat is completed like PATCH status done and logs a completion', async () => {
      const p = await create(t.editor, { dueDate: T });
      // an unrelated edit since baseVersion merges
      expect(
        (await call('PATCH', `/api/tasks/${p.id}`, t.editor, { baseVersion: 1, title: 'P2' }))
          .statusCode,
      ).toBe(200);
      let res = await complete(t.editor, p.id, {}, 1);
      expect(res.statusCode).toBe(200);
      const out = res.json() as { task: Obj; completion: Obj | null };
      expect(out.completion).toEqual({
        id: expect.any(String),
        completedAt: expect.any(String),
        completedBy: t.editorId,
        dueDate: T,
        nextDueDate: null,
        durationSeconds: 0,
        timeLogCount: 0,
      });
      expect(out.task).toMatchObject({ status: 'done', done: true, title: 'P2', dueDate: T });
      expect((await completions(t.viewer, p.id)).items).toHaveLength(1);
      // a status change since baseVersion conflicts
      const q = await create(t.editor, {});
      await call('PATCH', `/api/tasks/${q.id}`, t.editor, {
        baseVersion: 1,
        status: 'in_progress',
      });
      res = await complete(t.editor, q.id, {}, 1);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'conflict', conflictingFields: ['status'] });
      res = await complete(t.editor, q, { nextDueDate: T });
      expect(res.statusCode).toBe(400);
    });

    it('viewer 403, stranger 404, archived 409', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      let res = await complete(t.viewer, r.id, {}, 1);
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'forbidden' }]);
      const stranger = await mint('rt-stranger');
      res = await complete(stranger, r.id, {}, 1);
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
      res = await call('GET', `/api/tasks/${r.id}/completions`, stranger);
      expect(res.statusCode).toBe(404);
      res = await call('POST', `/api/tasks/${r.id}/archive`, t.editor, { baseVersion: 1 });
      expect(res.statusCode).toBe(200);
      res = await complete(t.editor, r.id, {}, 2);
      expect([res.statusCode, res.json()]).toEqual([409, { error: 'archived' }]);
    });

    it('a stale baseVersion is a PATCH-shaped 409; one ahead 422', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      await call('PATCH', `/api/tasks/${r.id}`, t.owner, { baseVersion: 1, title: 'Other' });
      let res = await complete(t.editor, r.id, {}, 1);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: 'conflict',
        conflictingFields: ['title'],
        current: { id: r.id, version: 2, title: 'Other' },
      });
      res = await complete(t.editor, r.id, {}, 3);
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'invalid_request' }]);
      expect((await getTask(t.editor, r.id)).repeatCount).toBe(0);
    });

    it('undo: latest only, not after another edit; unknown 404; viewer 403', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      const a = await completeOk(t.editor, r);
      const b = await completeOk(t.editor, r);
      const undo = (cid: string, baseVersion: number, tok = t.editor) =>
        call('POST', `/api/tasks/${r.id}/completions/${cid}/undo`, tok, { baseVersion });
      let res = await undo(a.completion!.id, b.task.version);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: 'conflict',
        conflictingFields: ['version'],
        current: { id: r.id, version: b.task.version },
      });
      res = await undo(b.completion!.id, b.task.version, t.viewer);
      expect(res.statusCode).toBe(403);
      res = await undo('00000000-0000-4000-8000-000000000000', b.task.version);
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
      res = await undo(b.completion!.id, b.task.version + 1);
      expect(res.statusCode).toBe(422);
      res = await undo(b.completion!.id, b.task.version);
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({
        dueDate: day(1),
        repeatCount: 1,
        version: b.task.version + 1,
      });
      // now a is the latest, but the task moved on (the undo wrote a version)
      res = await undo(a.completion!.id, b.task.version + 1);
      expect(res.statusCode).toBe(409);
      // after an edit of another field, the latest completion is no longer undoable
      const c = await completeOk(t.editor, r);
      await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: c.task.version,
        title: 'edited',
      });
      res = await undo(c.completion!.id, c.task.version + 1);
      expect(res.statusCode).toBe(409);
    });

    it('completions: paginated, newest first, any member', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      const made: string[] = [];
      const versions: number[] = [];
      for (let i = 0; i < 3; i++) {
        const c = await completeOk(t.editor, r);
        made.push(c.completion!.id);
        versions.push(c.task.version as number);
      }
      const all = await completions(t.viewer, r.id);
      // taskVersion: the task version each completion produced (the latest = the task's version)
      expect(all.items.map((c) => c.taskVersion)).toEqual([...versions].reverse());
      expect(all.items[0]!.taskVersion).toBe((await getTask(t.viewer, r.id)).version);
      expect(all.items.map((c) => c.id)).toEqual([...made].reverse());
      expect(all.nextCursor).toBeNull();
      expect(all.items.map((c) => c.dueDate)).toEqual([day(2), day(1), T]);
      const p1 = await completions(t.viewer, r.id, '?limit=2');
      expect(p1.items.map((c) => c.id)).toEqual([made[2], made[1]]);
      const p2 = await completions(t.viewer, r.id, `?limit=2&cursor=${p1.nextCursor}`);
      expect(p2.items.map((c) => c.id)).toEqual([made[0]]);
      expect(p2.nextCursor).toBeNull();
      const res = await call('GET', `/api/tasks/${r.id}/completions?cursor=bad!`, t.viewer);
      expect(res.statusCode).toBe(400);
    });

    it('TK-09 c3: the first due date from today; repeatStart defaults to it; no date at all 400', async () => {
      const wd = weekday(day(1));
      let r = await create(t.editor, { repeatRule: `FREQ=WEEKLY;BYDAY=${wd}`, today: T });
      expect(r).toMatchObject({ dueDate: day(1), repeatStart: day(1) });
      // a given due date stays, and is the start
      r = await create(t.editor, { repeatRule: 'FREQ=MONTHLY', dueDate: day(5) });
      expect(r).toMatchObject({ dueDate: day(5), repeatStart: day(5) });
      // an explicit start in the future
      r = await create(t.editor, { repeatRule: 'FREQ=DAILY', repeatStart: day(4) });
      expect(r).toMatchObject({ dueDate: day(4), repeatStart: day(4) });
      // UNTIL before the start: no date at all
      let res = await call('POST', '/api/tasks', t.editor, {
        spaceId: t.space,
        title: 'x',
        repeatRule: `FREQ=DAILY;UNTIL=${compact(day(-3))}`,
      });
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
      res = await call('POST', '/api/tasks', t.editor, {
        spaceId: t.space,
        title: 'x',
        repeatRule: 'FREQ=DAILY;COUNT=0',
      });
      expect(res.statusCode).toBe(400);
      // PATCH: setting a rule on an undated task computes the first date
      const p = await create(t.editor, {});
      res = await call('PATCH', `/api/tasks/${p.id}`, t.editor, {
        baseVersion: 1,
        repeatRule: `FREQ=WEEKLY;BYDAY=${wd}`,
        today: T,
      });
      expect(json(res)).toMatchObject({
        dueDate: day(1),
        repeatStart: day(1),
        repeatRule: `FREQ=WEEKLY;BYDAY=${wd}`,
      });
    });

    it('stop repeating keeps the due date; PATCH done on a routine is 422 use_complete', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: day(2) });
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        status: 'done',
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'use_complete' }]);
      res = await call('POST', '/api/tasks', t.editor, {
        spaceId: t.space,
        title: 'x',
        status: 'done',
        repeatRule: 'FREQ=DAILY',
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'use_complete' }]);
      await completeOk(t.editor, r);
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 2,
        repeatRule: null,
      });
      expect(json(res)).toMatchObject({ repeatRule: null, dueDate: day(3), repeatCount: 0 });
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, { baseVersion: 3, status: 'done' });
      expect(json(res)).toMatchObject({ status: 'done' });
      // a rule may be set on a task that is already done
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 4,
        repeatRule: 'FREQ=WEEKLY',
      });
      expect(json(res)).toMatchObject({
        status: 'done',
        repeatRule: 'FREQ=WEEKLY',
        repeatStart: day(3),
      });
    });

    it('rule fields take part in the field-level conflict check', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.owner, {
        baseVersion: 1,
        repeatRule: 'FREQ=WEEKLY',
      });
      expect(res.statusCode).toBe(200);
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        repeatRule: 'FREQ=MONTHLY',
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ conflictingFields: ['repeatRule'] });
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        repeatMode: 'ask',
      });
      expect(json(res)).toMatchObject({ repeatMode: 'ask', repeatRule: 'FREQ=WEEKLY' });
      // after a completion, a PATCH of status or dueDate from before it conflicts (e.5)
      const c = await completeOk(t.editor, r);
      for (const body of [{ status: 'in_progress' }, { dueDate: day(20) }]) {
        res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
          baseVersion: c.task.version - 1,
          ...body,
        });
        expect([body, res.statusCode]).toEqual([body, 409]);
      }
    });

    it('a rule change that rewrites repeatStart conflicts with a repeatStart edit since baseVersion', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: day(3) });
      expect(r.repeatStart).toBe(day(3));
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.owner, {
        baseVersion: 1,
        repeatStart: day(1),
      });
      expect(json(res)).toMatchObject({ version: 2, repeatStart: day(1) });
      // only repeatRule, from version 1: the new rule would restart at the due date and lose day(1)
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        repeatRule: 'FREQ=WEEKLY',
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: 'conflict',
        conflictingFields: ['repeatStart'],
        current: { repeatStart: day(1), repeatRule: 'FREQ=DAILY' },
      });
      expect((await getTask(t.editor, r.id)).version).toBe(2);
      // naming repeatStart is a conflict too; from the current version both apply
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 2,
        repeatRule: 'FREQ=WEEKLY',
      });
      expect(json(res)).toMatchObject({
        version: 3,
        repeatRule: 'FREQ=WEEKLY',
        repeatStart: day(3),
      });
    });

    it('a new rule that writes the first due date conflicts with a due-date edit since baseVersion', async () => {
      // the owner clears the due date; a rule set from version 1 would write a first due date over it
      const r = await create(t.editor, { dueDate: day(5) });
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.owner, {
        baseVersion: 1,
        dueDate: null,
      });
      expect(json(res)).toMatchObject({ version: 2, dueDate: null });
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        repeatRule: 'FREQ=DAILY',
        repeatStart: T,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ conflictingFields: ['dueDate'] });
      expect((await getTask(t.editor, r.id)).repeatRule).toBeNull();
    });

    it('complete from a version before the rule was removed is 409 conflict, not a plain done', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.owner, {
        baseVersion: 1,
        repeatRule: null,
      });
      expect(json(res)).toMatchObject({ version: 2, repeatRule: null });
      res = await complete(t.editor, r.id, {}, 1);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: 'conflict',
        conflictingFields: expect.arrayContaining(['repeatRule']),
        current: { version: 2, repeatRule: null, status: 'todo' },
      });
      expect((await getTask(t.editor, r.id)).status).toBe('todo');
      // from the current version it is completed like PATCH status done
      res = await complete(t.editor, r.id, {}, 2);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        task: { status: 'done' },
        completion: { dueDate: T, nextDueDate: null, durationSeconds: 0, timeLogCount: 0 },
      });
    });

    it('restoring a revision that is done with a rule over a task that is not done is 422 use_complete', async () => {
      const r = await create(t.editor, { status: 'done' });
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        repeatRule: 'FREQ=DAILY',
        dueDate: T,
      });
      // a rule may be set on a task that is already done: version 2 is done with a rule
      expect(json(res)).toMatchObject({ version: 2, status: 'done', repeatRule: 'FREQ=DAILY' });
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, { baseVersion: 2, status: 'todo' });
      expect(json(res)).toMatchObject({ version: 3, status: 'todo' });
      res = await call('POST', `/api/tasks/${r.id}/revisions/2/restore`, t.editor, {
        baseVersion: 3,
      });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'use_complete' }]);
      expect((await getTask(t.editor, r.id)).version).toBe(3);
    });

    it('a rule that never matches is 400 on save', async () => {
      const res = await call('POST', '/api/tasks', t.editor, {
        spaceId: t.space,
        title: 'Never',
        repeatRule: 'FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31',
        repeatStart: '2027-04-10',
        dueDate: '2027-04-10',
        today: T,
      });
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
    });

    it('the Tasks view: repeating=true|false and the rule in the entries', async () => {
      const own = await newSpace(t.owner, 'rt list');
      const mk = async (body: object) => {
        const res = await call('POST', '/api/tasks', t.owner, {
          spaceId: own,
          title: 'x',
          ...body,
        });
        expect(res.statusCode).toBe(201);
        return json(res);
      };
      const a = await mk({ repeatRule: 'FREQ=DAILY', dueDate: T, repeatMode: 'ask' });
      const b = await mk({ dueDate: T });
      const list = async (q: string) => {
        const res = await call('GET', `/api/spaces/${own}/tasks?${q}`, t.owner);
        expect(res.statusCode).toBe(200);
        return (
          res.json() as { items: { id: string; repeatRule: string | null; repeatMode: string }[] }
        ).items;
      };
      expect((await list('repeating=true')).map((e) => e.id)).toEqual([a.id]);
      expect((await list('repeating=false')).map((e) => e.id)).toEqual([b.id]);
      expect((await list('')).map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
      expect((await list('repeating=true'))[0]).toMatchObject({
        repeatRule: 'FREQ=DAILY',
        repeatMode: 'ask',
      });
      const res = await call('GET', `/api/spaces/${own}/tasks?repeating=maybe`, t.owner);
      expect(res.statusCode).toBe(400);
    });

    it('history: a completion is a revision with dueDate and repeatCount; restore keeps the log', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      await completeOk(t.editor, r);
      let res = await call('GET', `/api/tasks/${r.id}/revisions`, t.viewer);
      const revs = (res.json() as { items: { version: number; changedFields: string[] }[] }).items;
      expect(revs[0]).toMatchObject({ version: 2 });
      expect([...revs[0]!.changedFields].sort()).toEqual(['dueDate', 'repeatCount']);
      res = await call('GET', `/api/tasks/${r.id}/revisions/2`, t.viewer);
      expect((res.json() as { snapshot: Obj }).snapshot).toMatchObject({
        repeatRule: 'FREQ=DAILY',
        repeatCount: 1,
        dueDate: day(1),
      });
      res = await call('POST', `/api/tasks/${r.id}/revisions/1/restore`, t.editor, {
        baseVersion: 2,
      });
      expect(res.statusCode).toBe(200);
      expect(json(res)).toMatchObject({ dueDate: T, repeatRule: 'FREQ=DAILY', version: 3 });
      expect((await completions(t.viewer, r.id)).items).toHaveLength(1);
    });

    it('dates of a routine: at most 10 years back; repeatStart null with a rule 400', async () => {
      const post = (body: object) =>
        call('POST', '/api/tasks', t.editor, { spaceId: t.space, title: 'x', ...body });
      for (const body of [
        { repeatRule: 'FREQ=DAILY', repeatStart: '0001-01-01' },
        { repeatRule: 'FREQ=DAILY', dueDate: '0001-01-01' },
        { repeatRule: 'FREQ=DAILY', repeatStart: day(-3700) },
        { repeatRule: 'FREQ=DAILY', repeatStart: null },
      ]) {
        const res = await post(body);
        expect([body, res.statusCode, res.json()]).toEqual([
          body,
          400,
          { error: 'invalid_request' },
        ]);
      }
      // 10 years back is fine; a plain task keeps any due date
      expect((await post({ repeatRule: 'FREQ=DAILY', repeatStart: day(-3600) })).statusCode).toBe(
        201,
      );
      expect((await post({ dueDate: '0001-01-01' })).statusCode).toBe(201);
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', repeatMode: 'ask', dueDate: T });
      for (const body of [
        { repeatStart: '0001-01-01' },
        { repeatStart: null },
        { dueDate: '0001-01-01' },
      ]) {
        const res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
          baseVersion: 1,
          ...body,
        });
        expect([body, res.statusCode]).toEqual([body, 400]);
      }
      const res = await complete(t.editor, r, { nextDueDate: '0001-01-01' });
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'invalid_request' }]);
    });

    it('M9: a rule change without repeatStart starts at the due date, not the stored start', async () => {
      const r = await create(t.editor, {
        repeatRule: 'FREQ=DAILY',
        repeatStart: T,
        dueDate: day(5),
      });
      expect(r).toMatchObject({ repeatStart: T, dueDate: day(5) });
      let res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 1,
        repeatRule: 'FREQ=WEEKLY',
      });
      expect(json(res)).toMatchObject({
        repeatRule: 'FREQ=WEEKLY',
        repeatStart: day(5),
        dueDate: day(5),
      });
      // with a new due date in the same request: that date
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 2,
        repeatRule: 'FREQ=MONTHLY',
        dueDate: day(8),
      });
      expect(json(res)).toMatchObject({ repeatStart: day(8), dueDate: day(8) });
      // undated: computed from today
      res = await call('PATCH', `/api/tasks/${r.id}`, t.editor, {
        baseVersion: 3,
        repeatRule: 'FREQ=DAILY',
        dueDate: null,
        today: T,
      });
      expect(json(res)).toMatchObject({ repeatStart: T, dueDate: T });
    });

    it('live: complete and undo notify task.updated', async () => {
      const r = await create(t.editor, { repeatRule: 'FREQ=DAILY', dueDate: T });
      const seen: { type: string; id: string; version: number }[] = [];
      const client = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
      await client.connect();
      try {
        client.on('notification', (m) => {
          const p = JSON.parse(m.payload ?? '{}') as { type: string; id: string; version: number };
          if (p.id === r.id) seen.push(p);
        });
        await client.query('listen organizer_changes');
        const out = await completeOk(t.editor, r);
        const res = await call(
          'POST',
          `/api/tasks/${r.id}/completions/${out.completion!.id}/undo`,
          t.editor,
          { baseVersion: 2 },
        );
        expect(res.statusCode).toBe(200);
        for (let i = 0; i < 50 && seen.length < 2; i++)
          await new Promise((ok) => setTimeout(ok, 20));
        expect(seen).toEqual([
          expect.objectContaining({ type: 'task.updated', version: 2 }),
          expect.objectContaining({ type: 'task.updated', version: 3 }),
        ]);
      } finally {
        await client.end();
      }
    });
  },
);
