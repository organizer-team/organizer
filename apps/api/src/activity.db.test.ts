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
const adminUrl = dbTestAdminUrl('activity.db.test.ts');
const DB_NAME = 'organizer_api_activity_test';
const LOGIN = 'organizer_api_activity_test_login';
const PASSWORD = 'organizer-api-activity-test-login';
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

describe.skipIf(!adminUrl)('activity feed (real database)', () => {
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

  /** Runs SQL as the superuser on the test database (timestamps for ordering tests). */
  const su = (text: string, values: unknown[] = []) =>
    admin(urlFor(adminUrl!, DB_NAME), (c) => c.query(text, values));

  const T = '2026-06-10';
  interface Obj {
    id: string;
    version: number;
    status: string;
    [k: string]: unknown;
  }
  interface Entry {
    id: string;
    kind: string;
    at: string;
    actors: { id: string; name: string }[];
    spaceId: string;
    spaceName: string;
    target: { type: string; id: string; title: string; state: string } | null;
    details: Record<string, unknown>;
    undo: Record<string, unknown> | null;
    undoBlockedByLater: boolean;
  }
  interface Page {
    items: Entry[];
    nextCursor: string | null;
  }

  async function feed(tok: string, qs: string): Promise<Page> {
    const res = await call('GET', `/api/activity?${qs}`, tok);
    expect([res.statusCode, res.json()]).toEqual([200, expect.anything()]);
    return res.json() as Page;
  }
  async function all(tok: string, qs: string, limit = 100): Promise<Entry[]> {
    const out: Entry[] = [];
    let cursor: string | null = null;
    do {
      const p: Page = await feed(
        tok,
        `${qs}&limit=${limit}${cursor === null ? '' : `&cursor=${cursor}`}`,
      );
      out.push(...p.items);
      cursor = p.nextCursor;
    } while (cursor !== null);
    return out;
  }
  async function create(tok: string, kind: string, body: object): Promise<Obj> {
    const res = await call('POST', `/api/${kind}`, tok, body);
    expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
    return res.json() as Obj;
  }
  async function get(tok: string, kind: string, id: string): Promise<Obj> {
    return (await call('GET', `/api/${kind}/${id}`, tok)).json() as Obj;
  }
  async function patchTask(tok: string, id: string, body: object) {
    const t = await get(tok, 'tasks', id);
    const res = await call('PATCH', `/api/tasks/${id}`, tok, { baseVersion: t.version, ...body });
    expect(res.statusCode).toBe(200);
    return res.json() as Obj;
  }
  async function complete(tok: string, id: string) {
    const t = await get(tok, 'tasks', id);
    const res = await call('POST', `/api/tasks/${id}/complete`, tok, {
      baseVersion: t.version,
      completedOn: T,
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { task: Obj; completion: { id: string } | null };
  }
  const routine = (tok: string, space: string, title = 'Water') =>
    create(tok, 'tasks', {
      spaceId: space,
      title,
      repeatRule: 'FREQ=DAILY',
      dueDate: T,
      today: T,
    });
  const byTarget = (items: Entry[], id: string) => items.filter((e) => e.target?.id === id);

  it('every source appears with its kind and actor; routine revisions are not duplicated', async () => {
    const t = await team('src');
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'Doc' });
    const task = await create(t.owner, 'tasks', { spaceId: t.space, title: 'Once' });
    const r = await routine(t.editor, t.space);
    const project = await create(t.owner, 'projects', { spaceId: t.space, title: 'Proj' });
    await patchTask(t.owner, task.id, { title: 'Once more' });
    await complete(t.editor, task.id);
    const c = await complete(t.editor, r.id);
    expect(
      (
        await call('POST', '/api/links', t.owner, {
          from: { type: 'project', id: project.id },
          to: { type: 'document', id: doc.id },
        })
      ).statusCode,
    ).toBe(201);
    expect((await call('DELETE', `/api/documents/${doc.id}`, t.editor)).statusCode).toBe(204);
    const d = await get(t.owner, 'projects', project.id);
    expect(
      (
        await call('POST', `/api/projects/${project.id}/archive`, t.owner, {
          baseVersion: d.version,
        })
      ).statusCode,
    ).toBe(200);

    const items = await all(t.viewer, `spaceId=${t.space}`);
    const kinds = (id: string) => byTarget(items, id).map((e) => e.kind);
    // newest first
    expect(kinds(task.id)).toEqual(['completion', 'edited', 'created']);
    expect(kinds(r.id)).toEqual(['completion', 'created']);
    expect(kinds(doc.id)).toEqual(['trash', 'created']);
    expect(kinds(project.id)).toEqual(['archive', 'link', 'created']);
    const routineDone = byTarget(items, r.id)[0]!;
    expect(routineDone).toMatchObject({
      id: `c:${c.completion!.id}`,
      actors: [{ id: t.editorId, name: 'src-editor' }],
      spaceName: 'src space',
      details: {
        isRoutine: true,
        dueDate: T,
        nextDueDate: '2026-06-11',
        completionId: c.completion!.id,
      },
      undo: null, // viewer
    });
    const once = byTarget(items, task.id);
    expect(once[0]).toMatchObject({
      id: expect.stringMatching(/^c:[0-9a-f-]+$/),
      actors: [{ id: t.editorId }],
      details: { isRoutine: false, nextDueDate: null },
      target: { type: 'task', title: 'Once more', state: 'live' },
    });
    expect(once[1]!.details).toEqual({ changedFields: ['title'] });
    expect(once[2]!.actors).toEqual([expect.objectContaining({ id: t.ownerId })]);
    expect(byTarget(items, doc.id)[0]).toMatchObject({
      details: { op: 'trashed' },
      target: { title: 'Doc', state: 'trashed' },
      actors: [{ id: t.editorId }],
    });
    const link = byTarget(items, project.id)[1]!;
    expect(link).toMatchObject({
      id: expect.stringMatching(/^l:\d+$/),
      details: {
        op: 'linked',
        owner: { type: 'project', id: project.id, title: 'Proj', state: 'archived' },
        other: { type: 'document', id: doc.id, title: 'Doc', state: 'trashed' },
      },
    });
    expect(byTarget(items, project.id)[0]!.details).toEqual({ op: 'archived' });
    // ids unique and order is at desc
    expect(new Set(items.map((e) => e.id)).size).toBe(items.length);
    const ats = items.map((e) => e.at);
    expect([...ats].sort().reverse()).toEqual(ats);
  });

  it('filters: who, types, period with tz, allSpaces', async () => {
    const t = await team('flt');
    const other = await newSpace(t.owner, 'Second');
    const a = await create(t.owner, 'tasks', { spaceId: t.space, title: 'A' });
    const b = await create(t.editor, 'tasks', { spaceId: t.space, title: 'B' });
    const c = await create(t.owner, 'tasks', { spaceId: other, title: 'C' });
    await complete(t.editor, a.id);

    const mine = await all(t.editor, `spaceId=${t.space}&who=me`);
    expect(mine.map((e) => [e.kind, e.target?.id])).toEqual([
      ['completion', a.id],
      ['created', b.id],
    ]);
    const owners = await all(t.viewer, `spaceId=${t.space}&who=${t.ownerId}`);
    expect(owners.map((e) => e.target?.id)).toEqual([a.id, t.space]); // the task, the space
    const done = await all(t.viewer, `spaceId=${t.space}&types=completion`);
    expect(done.map((e) => e.kind)).toEqual(['completion']);
    const created = await all(t.viewer, `spaceId=${t.space}&types=created,link`);
    expect(created.every((e) => e.kind === 'created')).toBe(true);

    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const dayAfter = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(
      (await all(t.viewer, `spaceId=${t.space}&from=${today}&to=${dayAfter}&tz=Pacific/Kiritimati`))
        .length,
    ).toBeGreaterThan(0);
    expect(await all(t.viewer, `spaceId=${t.space}&from=${tomorrow}&tz=Etc/GMT%2B12`)).toEqual([]);

    const everywhere = await all(t.owner, 'allSpaces=true&who=me&types=created');
    const ids = everywhere.map((e) => e.target?.id);
    expect(ids).toContain(a.id);
    expect(ids).toContain(c.id);
    expect(everywhere.find((e) => e.target?.id === c.id)!.spaceName).toBe('Second');
    // the editor is not in the second space
    expect((await all(t.editor, 'allSpaces=true')).some((e) => e.spaceId === other)).toBe(false);

    for (const qs of [
      '',
      'allSpaces=false',
      `spaceId=${t.space}&from=${today}`,
      `spaceId=${t.space}&tz=UTC&from=${today}&to=${today}`,
      `spaceId=${t.space}&types=edits`,
      `spaceId=${t.space}&who=someone`,
      `spaceId=${t.space}&tz=Nowhere/City&from=${today}`,
      `spaceId=${t.space}&cursor=xyz`,
      `spaceId=${t.space}&limit=101`,
      ...[
        [new Date().toISOString(), 1, 'x'],
        [new Date().toISOString(), 0, '1'],
        [new Date().toISOString(), 2, '9'.repeat(19)],
        [new Date().toISOString(), 3, '1'],
      ].map(
        (c) => `spaceId=${t.space}&cursor=${Buffer.from(JSON.stringify(c)).toString('base64url')}`,
      ),
    ]) {
      const res = await call('GET', `/api/activity?${qs}`, t.owner);
      expect([qs, res.statusCode, res.json()]).toEqual([qs, 400, { error: 'invalid_request' }]);
    }
  });

  it('cursor paging across sources with equal timestamps', async () => {
    const t = await team('page');
    const project = await create(t.owner, 'projects', { spaceId: t.space, title: 'P' });
    for (let i = 0; i < 4; i++) {
      const task = await create(t.owner, 'tasks', { spaceId: t.space, title: `T${i}` });
      await call('POST', '/api/links', t.owner, {
        from: { type: 'project', id: project.id },
        to: { type: 'task', id: task.id },
      });
      const r = await routine(t.owner, t.space, `R${i}`);
      await complete(t.owner, r.id);
    }
    // the same instant for every row of every source
    const at = '2026-06-01T08:00:00.123456Z';
    await su('update revisions set created_at = $2 where space_id = $1', [t.space, at]);
    await su('update link_log set created_at = $2 where space_id = $1', [t.space, at]);
    await su('update task_completions set completed_at = $2 where space_id = $1', [t.space, at]);
    const whole = await all(t.owner, `spaceId=${t.space}`);
    expect(whole.length).toBe(1 + 1 + 4 + 4 + 4 + 4); // space, project, tasks, links, routines, completions
    const ranks = whole.map((e) => e.id[0]);
    expect(ranks).toEqual([...ranks].sort((x, y) => 'crl'.indexOf(x!) - 'crl'.indexOf(y!)));
    for (const limit of [1, 2, 3, 5]) {
      expect((await all(t.owner, `spaceId=${t.space}`, limit)).map((e) => e.id)).toEqual(
        whole.map((e) => e.id),
      );
    }
  });

  it('RLS: a non-member and a former member see nothing of the space', async () => {
    const t = await team('rls');
    await create(t.owner, 'tasks', { spaceId: t.space, title: 'Secret' });
    await create(t.editor, 'tasks', { spaceId: t.space, title: 'By the editor' });
    const stranger = await mint('rls-stranger');
    let res = await call('GET', `/api/activity?spaceId=${t.space}`, stranger);
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    expect((await all(stranger, 'allSpaces=true')).some((e) => e.spaceId === t.space)).toBe(false);
    expect(
      (await call('DELETE', `/api/spaces/${t.space}/members/${t.editorId}`, t.editor)).statusCode,
    ).toBe(204);
    res = await call('GET', `/api/activity?spaceId=${t.space}`, t.editor);
    expect(res.statusCode).toBe(404);
    expect((await all(t.editor, 'allSpaces=true')).some((e) => e.spaceId === t.space)).toBe(false);
    // the owner still sees the former member as an actor filter target
    expect((await all(t.owner, `spaceId=${t.space}&who=${t.editorId}`)).length).toBeGreaterThan(0);
  });

  it('undo: latest routine completion only while the version holds', async () => {
    const t = await team('undo');
    const r = await routine(t.editor, t.space);
    const c1 = await complete(t.editor, r.id);
    const c2 = await complete(t.editor, r.id);
    let items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items.map((e) => e.id)).toEqual([`c:${c2.completion!.id}`, `c:${c1.completion!.id}`]);
    expect(items[0]!.undo).toEqual({
      kind: 'routine',
      taskId: r.id,
      completionId: c2.completion!.id,
      baseVersion: c2.task.version,
    });
    expect(items[0]!.undoBlockedByLater).toBe(false);
    expect([items[1]!.undo, items[1]!.undoBlockedByLater]).toEqual([null, true]);
    // a viewer never gets undo
    items = await all(t.viewer, `spaceId=${t.space}&types=completion`);
    expect(items.map((e) => [e.undo, e.undoBlockedByLater])).toEqual([
      [null, false],
      [null, false],
    ]);
    // the undo the feed offers works
    const u = (await all(t.editor, `spaceId=${t.space}&types=completion`))[0]!.undo as {
      taskId: string;
      completionId: string;
      baseVersion: number;
    };
    const res = await call(
      'POST',
      `/api/tasks/${u.taskId}/completions/${u.completionId}/undo`,
      t.editor,
      { baseVersion: u.baseVersion },
    );
    expect(res.statusCode).toBe(200);
    items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items.map((e) => e.kind)).toEqual(['completion_undone', 'completion', 'completion']);
    expect(items[2]!.id).toBe(`c:${c1.completion!.id}`);
    // the undo made a new version: c1 is the latest but the task moved on (same rule as the route)
    expect([items[2]!.undo, items[2]!.undoBlockedByLater]).toEqual([null, false]);
    // version moved on after the latest completion: no undo
    const c3 = await complete(t.editor, r.id);
    items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items[0]!.undo).toMatchObject({ completionId: c3.completion!.id });
    await patchTask(t.editor, r.id, { title: 'Water now' });
    items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect([items[0]!.undo, items[0]!.undoBlockedByLater]).toEqual([null, false]);
    const old = items.find((e) => e.id === `c:${c1.completion!.id}`)!;
    expect([old.undo, old.undoBlockedByLater]).toEqual([null, true]);
  });

  it('undo of the final completion: a routine completion, not a one-off; completion_undone alone', async () => {
    const t = await team('undone-final');
    const r = await create(t.editor, 'tasks', {
      spaceId: t.space,
      title: 'Once more',
      repeatRule: 'FREQ=DAILY;COUNT=1',
      dueDate: T,
      today: T,
    });
    const c = await complete(t.editor, r.id);
    expect([c.task.status, c.task.repeatRule]).toEqual(['done', null]);
    const res = await call(
      'POST',
      `/api/tasks/${r.id}/completions/${c.completion!.id}/undo`,
      t.editor,
      { baseVersion: c.task.version },
    );
    expect(res.statusCode).toBe(200);
    const items = byTarget(await all(t.owner, `spaceId=${t.space}&types=completion`), r.id);
    expect(items.map((e) => e.kind)).toEqual(['completion_undone', 'completion']);
    expect(items[1]).toMatchObject({
      details: { isRoutine: true, dueDate: T, nextDueDate: null, completionId: null },
      undo: null,
    });
    expect(items[0]).toMatchObject({ details: { isRoutine: true, dueDate: T }, undo: null });
    const only = byTarget(await all(t.owner, `spaceId=${t.space}&types=completion_undone`), r.id);
    expect(only.map((e) => [e.kind, e.id])).toEqual([['completion_undone', items[0]!.id]]);
  });

  it('paging with limit=1 across undone completions and one-off completions', async () => {
    const t = await team('undone-paging');
    for (let i = 0; i < 3; i++) {
      const r = await routine(t.editor, t.space, `R${i}`);
      const c = await complete(t.editor, r.id);
      const res = await call(
        'POST',
        `/api/tasks/${r.id}/completions/${c.completion!.id}/undo`,
        t.editor,
        { baseVersion: c.task.version },
      );
      expect(res.statusCode).toBe(200);
      const once = await create(t.editor, 'tasks', { spaceId: t.space, title: `O${i}` });
      await complete(t.editor, once.id);
    }
    const whole = await all(t.owner, `spaceId=${t.space}&types=completion`);
    const paged = await all(t.owner, `spaceId=${t.space}&types=completion`, 1);
    expect(whole).toHaveLength(9);
    expect(paged.map((e) => e.id)).toEqual(whole.map((e) => e.id));
    expect(new Set(paged.map((e) => e.id)).size).toBe(9);
    expect(paged.map((e) => [e.kind, e.target?.title, e.details.isRoutine])).toEqual(
      [2, 1, 0].flatMap((i) => [
        ['completion', `O${i}`, false],
        ['completion_undone', `R${i}`, true],
        ['completion', `R${i}`, true],
      ]),
    );
    const at = paged.map((e) => e.at);
    expect([...at].sort().reverse()).toEqual(at);
  });

  it('an undone routine completion: its completion, then completion_undone (not edited)', async () => {
    const t = await team('undone');
    const r = await routine(t.editor, t.space);
    const c = await complete(t.editor, r.id);
    const res = await call(
      'POST',
      `/api/tasks/${r.id}/completions/${c.completion!.id}/undo`,
      t.editor,
      { baseVersion: c.task.version },
    );
    expect(res.statusCode).toBe(200);
    const everything = byTarget(
      await all(t.owner, `spaceId=${t.space}&who=${t.editorId}&types=completion,created,edited`),
      r.id,
    );
    expect(everything.map((e) => e.kind)).toEqual(['completion_undone', 'completion', 'created']);
    const [undone, done] = everything;
    expect(undone).toMatchObject({
      id: expect.stringMatching(/^r:\d+$/),
      actors: [{ id: t.editorId }],
      details: { isRoutine: true, dueDate: T, completionId: null },
      undo: null,
      undoBlockedByLater: false,
    });
    expect(done).toMatchObject({
      id: expect.stringMatching(/^r:\d+$/),
      actors: [{ id: t.editorId }],
      details: {
        isRoutine: true,
        dueDate: T,
        nextDueDate: c.task.dueDate,
        completionId: null,
      },
      undo: null,
      undoBlockedByLater: false,
    });
    expect(undone!.at >= done!.at).toBe(true);
    // types=completion includes it (and the default view); the who filter applies
    const comp = byTarget(await all(t.owner, `spaceId=${t.space}&types=completion`), r.id);
    expect(comp.map((e) => e.kind)).toEqual(['completion_undone', 'completion']);
    expect(
      byTarget(await all(t.owner, `spaceId=${t.space}&types=completion&who=me`), r.id),
    ).toEqual([]);
    // the one-off undo (PATCH status back) stays an edit
    const a = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Once' });
    await complete(t.editor, a.id);
    await patchTask(t.editor, a.id, { status: 'todo' });
    expect(
      byTarget(await all(t.owner, `spaceId=${t.space}&types=completion,edited`), a.id).map(
        (e) => e.kind,
      ),
    ).toEqual(['edited', 'completion']);
  });

  it('undo: one-off completion until another edit; archived tasks none', async () => {
    const t = await team('once');
    const a = await create(t.editor, 'tasks', { spaceId: t.space, title: 'A' });
    await patchTask(t.editor, a.id, { status: 'in_progress' });
    const done = await complete(t.editor, a.id);
    let items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items).toHaveLength(1);
    expect(items[0]!.undo).toEqual({
      kind: 'routine',
      taskId: a.id,
      completionId: done.completion!.id,
      baseVersion: done.task.version,
    });
    expect((await all(t.viewer, `spaceId=${t.space}&types=completion`))[0]!.undo).toBeNull();
    // the undo works via the completion undo endpoint
    const undoPayload = items[0]!.undo!;
    expect(undoPayload.kind).toBe('routine');
    if (undoPayload.kind === 'routine') {
      const res = await call(
        'POST',
        `/api/tasks/${a.id}/completions/${undoPayload.completionId}/undo`,
        t.editor,
        { baseVersion: undoPayload.baseVersion },
      );
      expect([res.statusCode, (res.json() as Obj).status]).toEqual([200, 'in_progress']);
    }
    items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items[0]!.undo).toBeNull();
    // completed again, then edited: no undo
    await complete(t.editor, a.id);
    await patchTask(t.editor, a.id, { title: 'A2' });
    items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items.map((e) => e.undo)).toEqual([null, null, null]);
    // archived
    const b = await create(t.editor, 'tasks', { spaceId: t.space, title: 'B' });
    const bd = await complete(t.editor, b.id);
    expect(
      (
        await call('POST', `/api/tasks/${b.id}/archive`, t.editor, {
          baseVersion: bd.task.version,
        })
      ).statusCode,
    ).toBe(200);
    items = await all(t.editor, `spaceId=${t.space}&types=completion`);
    expect(items.find((e) => e.target?.id === b.id)!.undo).toBeNull();
    expect(items.find((e) => e.target?.id === b.id)!.target!.state).toBe('archived');
    // edits: a restore shows restoredFrom
    const hist = await all(t.editor, `spaceId=${t.space}&types=archive`);
    expect(hist.map((e) => e.details)).toEqual([{ op: 'archived' }]);
  });

  it('a restore revision is an edit with restoredFrom; purged targets are "Deleted"', async () => {
    const t = await team('rest');
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'One' });
    let d = await get(t.editor, 'documents', doc.id);
    let res = await call('PATCH', `/api/documents/${doc.id}`, t.editor, {
      baseVersion: d.version,
      title: 'Two',
    });
    d = res.json() as Obj;
    res = await call('POST', `/api/documents/${doc.id}/revisions/1/restore`, t.editor, {
      baseVersion: d.version,
    });
    expect(res.statusCode).toBe(200);
    let items = await all(t.editor, `spaceId=${t.space}&types=edited`);
    expect(items.map((e) => e.details)).toEqual([
      { changedFields: ['title'], restoredFrom: 1 },
      { changedFields: ['title'] },
    ]);
    await call('DELETE', `/api/documents/${doc.id}`, t.editor);
    expect((await call('DELETE', `/api/trash/documents/${doc.id}`, t.owner)).statusCode).toBe(204);
    items = await all(t.owner, `spaceId=${t.space}`);
    // purged with its revisions: nothing left of it
    expect(items.some((e) => e.target?.id === doc.id)).toBe(false);
  });
});
