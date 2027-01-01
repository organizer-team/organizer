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
import { localToInstant } from '@organizer/rules';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { dbTestAdminUrl } from '@organizer/db/test-gate';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('agenda.db.test.ts');
const DB_NAME = 'organizer_api_agenda_test';
const LOGIN = 'organizer_api_agenda_test_login';
const PASSWORD = 'organizer-api-agenda-test-login';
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

describe.skipIf(!adminUrl)('agenda (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let app: FastifyInstance;
  /**
   * The Agenda's clock (`buildApp({ now })`): a fixed reference time, never the wall clock. Default
   * 12:30 on 10 June 2026 in Berlin; a test that moves it restores it.
   */
  const NOW = Date.parse('2026-06-10T10:30:00Z');
  let clock = NOW;
  const atClock = () => clock;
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
      now: atClock,
    });
    countingApp = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl).withPlugin(counter),
      now: atClock,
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

  interface Item {
    kind: string;
    id: string;
    title: string;
    [k: string]: unknown;
  }
  interface Agenda {
    now: Item[];
    overdue: Item[];
    overdueTotal: number;
    today: Item[];
    tomorrow: Item[];
    truncated: { today: boolean; tomorrow: boolean };
  }

  const dayOffset = (base: string, days: number) =>
    new Date(Date.parse(`${base}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  /** The test zone and the dates of the fixed clock (`NOW`) there. */
  const ZONE = 'Europe/Berlin';
  const Q = encodeURIComponent(ZONE);
  const TODAY = '2026-06-10';
  /** Sets `completed_at` (the database's clock wrote it) as superuser, without triggers. */
  async function stamp(table: 'tasks' | 'task_log', id: string, at: string) {
    await admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query(`set session_replication_role = replica`);
      const col = table === 'task_log' ? 'occurred_at' : 'completed_at';
      await c.query(`update ${table} set ${col} = $2 where id = $1`, [id, at]);
    });
  }
  /** The instant of a Berlin wall-clock time `YYYY-MM-DDTHH:mm`, as ISO. */
  const berlin = (local: string) => localToInstant(local, ZONE).toISOString();
  const TOMORROW = dayOffset(TODAY, 1);

  async function agenda(token: string, space: string, query = ''): Promise<Agenda> {
    const res = await call('GET', `/api/spaces/${space}/agenda?tz=${Q}${query}`, token);
    expect([res.statusCode, res.statusCode === 200 ? null : res.json()]).toEqual([200, null]);
    return res.json() as Agenda;
  }
  const titles = (xs: Item[]) => xs.map((x) => x.title);

  describe('content, order and filters', () => {
    let t: Awaited<ReturnType<typeof team>>;
    let leaverId: string;
    type Name =
      | 'area'
      | 'p'
      | 'q'
      | 'r'
      | 'open'
      | 'done'
      | 'early'
      | 'former'
      | 'late'
      | 'tomorrow'
      | 'r1'
      | 'r2'
      | 'completion'
      | 'running'
      | 'past'
      | 'future'
      | 'multi'
      | 'next'
      | 'twin'
      | 'allDay'
      | 'allDayB';
    const o = {} as Record<Name, Obj>;

    beforeAll(async () => {
      t = await team('ag');
      const leaver = await mint('ag-leaver');
      const { token } = await invite(t.owner, t.space, 'ag-leaver@example.com', 'editor');
      expect((await call('POST', '/api/invites/accept', leaver, { token })).statusCode).toBe(200);
      leaverId = (await me(leaver)).id;

      o.area = await create(t.editor, 'areas', { spaceId: t.space, title: 'Area' });
      o.p = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'P late',
        deadline: dayOffset(TODAY, -1),
      });
      o.q = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'Q due',
        deadline: TODAY,
        areaIds: [o.area.id],
      });
      o.r = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'R done',
        deadline: dayOffset(TODAY, -4),
      });
      expect(
        (await call('POST', `/api/projects/${o.r.id}/complete`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
      const onP = [{ type: 'project', id: o.p.id }];
      const task = (title: string, body: object) =>
        create(t.editor, 'tasks', { spaceId: t.space, title, ...body });
      o.open = await task('t1 open', { dueDate: TODAY, assigneeId: t.editorId, linkTo: onP });
      o.done = await task('t2 done', { dueDate: TODAY });
      o.early = await task('t3 done early', { dueDate: dayOffset(TODAY, -5) });
      for (const x of [o.done, o.early]) {
        const res = await call('PATCH', `/api/tasks/${x.id}`, t.owner, {
          baseVersion: 1,
          status: 'done',
        });
        expect(res.statusCode).toBe(200);
      }
      o.former = await task('t4 former', { dueDate: TODAY, assigneeId: leaverId });
      expect(
        (await call('DELETE', `/api/spaces/${t.space}/members/${leaverId}`, leaver)).statusCode,
      ).toBe(204);
      o.late = await task('late task', { dueDate: dayOffset(TODAY, -2) });
      o.tomorrow = await task('tomorrow task', {
        dueDate: TOMORROW,
        linkTo: [{ type: 'area', id: o.area.id }],
      });
      o.r1 = await task('routine late', {
        dueDate: dayOffset(TODAY, -3),
        repeatRule: 'FREQ=DAILY',
      });
      o.r2 = await task('routine weekly', { dueDate: TODAY, repeatRule: 'FREQ=WEEKLY' });
      const done = await call('POST', `/api/tasks/${o.r2.id}/complete`, t.editor, {
        baseVersion: 1,
      });
      expect(done.statusCode).toBe(200);
      o.completion = (done.json() as { entry: Obj }).entry;
      const closed = await call('POST', `/api/tasks/${o.r2.id}/close-period`, t.editor, {
        baseVersion: 1,
      });
      expect(closed.statusCode).toBe(200);
      // completion times inside the fixed today (the database stamped its own now())
      await stamp('tasks', o.done.id, berlin(`${TODAY}T12:10`));
      await stamp('tasks', o.early.id, berlin(`${TODAY}T12:15`));
      await stamp('task_log', o.completion.id, berlin(`${TODAY}T12:20`));

      // excluded: archived, trashed, another space (tasks are never in folders, 0008)
      const arch = await task('x archived', { dueDate: TODAY });
      expect(
        (await call('POST', `/api/tasks/${arch.id}/archive`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
      const trashed = await task('x trashed', { dueDate: TODAY });
      expect((await call('DELETE', `/api/tasks/${trashed.id}`, t.editor)).statusCode).toBe(204);
      const archLate = await task('x archived late', { dueDate: dayOffset(TODAY, -2) });
      expect(
        (await call('POST', `/api/tasks/${archLate.id}/archive`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
      const trashedLate = await task('x trashed late', { dueDate: dayOffset(TODAY, -2) });
      expect((await call('DELETE', `/api/tasks/${trashedLate.id}`, t.editor)).statusCode).toBe(204);
      const archProject = await create(t.editor, 'projects', {
        spaceId: t.space,
        title: 'x archived project',
        deadline: dayOffset(TODAY, -2),
      });
      expect(
        (
          await call('POST', `/api/projects/${archProject.id}/archive`, t.editor, {
            baseVersion: 1,
          })
        ).statusCode,
      ).toBe(200);
      const other = await newSpace(t.editor, 'Other');
      await create(t.editor, 'tasks', { spaceId: other, title: 'x other space', dueDate: TODAY });

      const ev = (title: string, start: string, end: string, body: object = {}) =>
        create(t.editor, 'events', {
          spaceId: t.space,
          title,
          startLocal: start,
          endLocal: end,
          timezone: ZONE,
          ...body,
        });
      o.running = await ev('e running', `${TODAY}T11:00`, `${TODAY}T14:00`, {
        location: 'Room 1',
        linkTo: onP,
      });
      o.past = await ev('e past', `${TODAY}T08:00`, `${TODAY}T09:00`);
      o.future = await ev('e future', `${TODAY}T15:00`, `${TODAY}T16:00`);
      o.twin = await ev('e twin', `${TODAY}T15:00`, `${TODAY}T16:00`);
      o.multi = await ev('e multi', `${dayOffset(TODAY, -1)}T18:00`, `${TOMORROW}T12:00`);
      o.next = await ev('e tomorrow', `${TOMORROW}T09:00`, `${TOMORROW}T10:00`);
      o.allDay = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'e all day',
        timezone: ZONE,
        allDay: true,
        startDate: TODAY,
        endDate: TOMORROW,
      });
      // the same start as 'e all day': ordered by title in byte order ('B' < 'a' < 'd')
      o.allDayB = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'e all Day',
        timezone: ZONE,
        allDay: true,
        startDate: TODAY,
        endDate: TOMORROW,
      });
      const archEv = await ev('x archived event', `${TODAY}T10:00`, `${TODAY}T10:30`);
      expect(
        (await call('POST', `/api/events/${archEv.id}/archive`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
    });

    it('now, overdue, today and tomorrow in order; exclusions', async () => {
      const a = await agenda(t.viewer, t.space);
      expect(titles(a.now)).toEqual(['e running']);
      expect(a.now[0]).toMatchObject({ kind: 'event', id: o.running.id, ended: false });
      // oldest first; the routine once with its current due date; the completed project not overdue
      expect(a.overdue.map((x) => [x.kind, x.title])).toEqual([
        ['task', 'routine late'],
        ['task', 'late task'],
        ['project_deadline', 'P late'],
      ]);
      expect(a.overdue[0]).toMatchObject({ dueDate: dayOffset(TODAY, -3), isRoutine: true });
      expect(a.overdueTotal).toBe(3);
      // one group by local start in tz: 'e multi' (yesterday 18:00), then today 00:00: the all-day
      // events (title byte order) before the deadline (kind);
      // then timed events, done tasks and routine completions in one chronological sequence (08:00,
      // 11:00, 12:10, 12:15, 12:20, 15:00 twice: by id); then open tasks by due date and title
      const twins = [o.future, o.twin].sort((x, y) => (x.id < y.id ? -1 : 1)).map((x) => x.title);
      expect(a.today.map((x) => [x.kind, x.title])).toEqual([
        ['event', 'e multi'],
        ['event', 'e all Day'],
        ['event', 'e all day'],
        ['project_deadline', 'Q due'],
        ['event', 'e past'],
        ['event', 'e running'],
        ['task', 't2 done'],
        ['task', 't3 done early'],
        ['routine_completion', 'routine weekly'],
        ...twins.map((x) => ['event', x]),
        ['task', 't1 open'],
        ['task', 't4 former'],
      ]);
      const byTitle = (xs: Item[], title: string) => xs.find((x) => x.title === title)!;
      expect(byTitle(a.today, 'e past').ended).toBe(true);
      expect(byTitle(a.today, 'e future').ended).toBe(false);
      expect(byTitle(a.today, 't3 done early')).toMatchObject({
        done: true,
        status: 'done',
        dueDate: dayOffset(TODAY, -5),
        completedBy: t.ownerId,
      });
      expect(byTitle(a.today, 't4 former').assignee).toMatchObject({ id: leaverId, former: true });
      expect(byTitle(a.today, 'routine weekly')).toEqual({
        kind: 'routine_completion',
        id: o.completion.id,
        taskId: o.r2.id,
        title: 'routine weekly',
        done: true,
        isRoutine: true,
        completedAt: berlin(`${TODAY}T12:20`),
        completedBy: t.editorId,
        dueDate: TODAY,
        home: 'tasks',
        links: [],
      });
      expect(titles(a.tomorrow)).toEqual([
        'e multi',
        'e all Day',
        'e all day',
        'e tomorrow',
        'tomorrow task',
      ]);
      expect(a.truncated).toEqual({ today: false, tomorrow: false });
      for (const x of [...a.overdue, ...a.today, ...a.tomorrow]) {
        expect(x.title.startsWith('x ')).toBe(false);
      }
    });

    it('multi-day events: day N of M on each day; never in Now', async () => {
      const a = await agenda(t.viewer, t.space);
      const pick = (xs: Item[], id: string) => xs.find((x) => x.id === id)!;
      expect(pick(a.today, o.multi.id)).toMatchObject({ dayIndex: 2, dayCount: 3, ended: false });
      expect(pick(a.tomorrow, o.multi.id)).toMatchObject({ dayIndex: 3, dayCount: 3 });
      expect(pick(a.today, o.allDay.id)).toMatchObject({ dayIndex: 1, dayCount: 2, allDay: true });
      expect(pick(a.tomorrow, o.allDay.id)).toMatchObject({ dayIndex: 2, dayCount: 2 });
      expect(pick(a.today, o.running.id)).toMatchObject({ dayIndex: 1, dayCount: 1 });
      expect(ids(a.now)).toEqual([o.running.id]);
    });

    it('links and location on items and in the calendar', async () => {
      const a = await agenda(t.viewer, t.space);
      const pick = (xs: Item[], id: string) => xs.find((x) => x.id === id)!;
      expect(pick(a.today, o.running.id)).toMatchObject({
        location: 'Room 1',
        links: [{ id: o.p.id, title: 'P late', kind: 'project' }],
      });
      expect(pick(a.today, o.past.id)).toMatchObject({ location: null, links: [] });
      // home: the kind's home (ADR-037: tasks Tasks, events the Calendar; deadlines have none)
      expect(pick(a.today, o.running.id).home).toBe('calendar');
      expect(pick(a.today, o.past.id).home).toBe('calendar');
      expect(pick(a.today, o.open.id).home).toBe('tasks');
      const all = [...a.now, ...a.overdue, ...a.today, ...a.tomorrow];
      expect(all.some((x) => x.kind === 'routine_completion')).toBe(true);
      for (const x of all) {
        if (x.kind === 'project_deadline') expect(x).not.toHaveProperty('home');
        else expect(['inbox', 'tasks', 'calendar']).toContain(x.home);
      }
      expect(pick(a.today, o.open.id).links).toEqual([
        { id: o.p.id, title: 'P late', kind: 'project' },
      ]);
      expect(pick(a.today, o.q.id).links).toEqual([{ id: o.area.id, title: 'Area', kind: 'area' }]);
      expect(pick(a.tomorrow, o.tomorrow.id).links).toEqual([
        { id: o.area.id, title: 'Area', kind: 'area' },
      ]);
      const cal = await call(
        'GET',
        `/api/spaces/${t.space}/calendar?from=${TODAY}&to=${TOMORROW}&tz=${Q}&types=events`,
        t.viewer,
      );
      const occ = (cal.json() as { events: { eventId: string; location: string | null }[] }).events;
      expect(occ.find((x) => x.eventId === o.running.id)!.location).toBe('Room 1');
      expect(occ.find((x) => x.eventId === o.past.id)!.location).toBeNull();
    });

    it('types filter', async () => {
      let a = await agenda(t.viewer, t.space, '&types=events');
      expect(a.overdue).toEqual([]);
      expect(a.overdueTotal).toBe(0);
      expect(new Set(a.today.map((x) => x.kind))).toEqual(new Set(['event']));
      expect(a.now).toHaveLength(1);
      a = await agenda(t.viewer, t.space, '&types=deadlines');
      expect(titles(a.overdue)).toEqual(['P late']);
      expect(titles(a.today)).toEqual(['Q due']);
      expect(a.now).toEqual([]);
      a = await agenda(t.viewer, t.space, '&types=tasks');
      expect(new Set(a.today.map((x) => x.kind))).toEqual(new Set(['task', 'routine_completion']));
      expect(a.overdueTotal).toBe(2);
    });

    it('assignees filter: me, an id (a former member), unassigned; events never filtered', async () => {
      const people = (a: Agenda) =>
        a.today
          .filter((x) => x.kind === 'task' || x.kind === 'routine_completion')
          .map((x) => x.title);
      let a = await agenda(t.editor, t.space, '&assignees=me');
      expect(people(a)).toEqual(['routine weekly', 't1 open']);
      expect(a.today.filter((x) => x.kind === 'event')).toHaveLength(7);
      expect(titles(a.overdue)).toEqual(['P late']);
      a = await agenda(t.viewer, t.space, `&assignees=${leaverId}`);
      expect(people(a)).toEqual(['t4 former']);
      a = await agenda(t.viewer, t.space, '&assignees=unassigned');
      expect(people(a)).toEqual(['t2 done', 't3 done early']);
      expect(titles(a.overdue)).toEqual(['routine late', 'late task', 'P late']);
      a = await agenda(t.viewer, t.space, `&assignees=unassigned,${t.editorId}`);
      expect(people(a)).toEqual(['t2 done', 't3 done early', 'routine weekly', 't1 open']);
    });

    it('links and notLinked filters', async () => {
      let a = await agenda(t.viewer, t.space, `&links=${o.p.id}`);
      expect(a.now.map((x) => x.title)).toEqual(['e running']);
      expect(titles(a.today)).toEqual(['e running', 't1 open']);
      expect(titles(a.overdue)).toEqual(['P late']);
      expect(a.overdueTotal).toBe(1);
      expect(a.tomorrow).toEqual([]);
      a = await agenda(t.viewer, t.space, `&links=${o.area.id}`);
      expect(titles(a.today)).toEqual(['Q due']);
      expect(titles(a.tomorrow)).toEqual(['tomorrow task']);
      a = await agenda(t.viewer, t.space, '&notLinked=true');
      expect(titles(a.overdue)).toEqual(['routine late', 'late task']);
      expect(a.today.some((x) => x.kind === 'project_deadline' || x.title === 't1 open')).toBe(
        false,
      );
      expect(a.today.some((x) => x.title === 'e running')).toBe(false);
      expect(a.today.some((x) => x.title === 't2 done')).toBe(true);
      a = await agenda(t.viewer, t.space, `&links=${o.area.id}&notLinked=true`);
      expect(titles(a.tomorrow).sort()).toEqual([
        'e all Day',
        'e all day',
        'e multi',
        'e tomorrow',
        'tomorrow task',
      ]);
    });

    it('showDone, showPast, showTomorrow', async () => {
      let a = await agenda(t.viewer, t.space, '&showDone=false');
      expect(a.today.some((x) => x.done === true)).toBe(false);
      expect(a.today.some((x) => x.kind === 'routine_completion')).toBe(false);
      expect(a.today.some((x) => x.title === 't1 open')).toBe(true);
      a = await agenda(t.viewer, t.space, '&showPast=false');
      expect(a.today.some((x) => x.title === 'e past')).toBe(false);
      expect(a.today.some((x) => x.title === 'e running')).toBe(true);
      a = await agenda(t.viewer, t.space, '&showTomorrow=false');
      expect(a.tomorrow).toEqual([]);
      expect(a.truncated.tomorrow).toBe(false);
      expect(a.today.length).toBeGreaterThan(0);
    });

    it('bad queries 400; a non-member 404', async () => {
      for (const query of [
        '',
        '?tz=Mars%2FBase',
        `?tz=${Q}&types=tasks,notes`,
        `?tz=${Q}&showDone=yes`,
        `?tz=${Q}&assignees=nobody`,
        `?tz=${Q}&links=x`,
        `?tz=${Q}&notLinked=1`,
      ]) {
        const res = await call('GET', `/api/spaces/${t.space}/agenda${query}`, t.viewer);
        expect([query, ...err(res)]).toEqual([query, 400, { error: 'invalid_request' }]);
      }
      const stranger = await mint('ag-stranger');
      const res = await call('GET', `/api/spaces/${t.space}/agenda?tz=${Q}`, stranger);
      expect(err(res)).toEqual([404, { error: 'not_found' }]);
    });
  });

  it('a routine ended by a completion logged yesterday shows as a done task due today', async () => {
    const t = await team('ag-final');
    const r = await create(t.editor, 'tasks', {
      spaceId: t.space,
      title: 'last one',
      dueDate: TODAY,
      repeatRule: 'FREQ=DAILY;COUNT=1',
    });
    const res = await call('POST', `/api/tasks/${r.id}/complete`, t.editor, {
      baseVersion: 1,
    });
    expect(res.statusCode).toBe(200);
    const closed = await call('POST', `/api/tasks/${r.id}/close-period`, t.editor, {
      baseVersion: 1,
      ended: true,
    });
    expect(closed.statusCode).toBe(200);
    // the final completion and the task's completed_at (equal) at 12:00 of the fixed today
    const at = berlin(`${TODAY}T12:00`);
    const cid = (res.json() as { entry: { id: string } }).entry.id;
    await stamp('task_log', cid, at);
    await stamp('tasks', r.id, at);
    let a = await agenda(t.viewer, t.space);
    expect(a.today.map((x) => [x.kind, x.title])).toContainEqual([
      'routine_completion',
      'last one',
    ]);
    // move the final completion (and the task's completed_at with it) to yesterday
    await admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query(`set session_replication_role = replica`);
      await c.query(
        `update task_log set occurred_at = occurred_at - interval '1 day' where task_id = $1`,
        [r.id],
      );
      await c.query(
        `update tasks set completed_at = completed_at - interval '1 day' where id = $1`,
        [r.id],
      );
    });
    a = await agenda(t.viewer, t.space);
    expect(a.today.map((x) => [x.kind, x.title, x.done])).toEqual([['task', 'last one', true]]);
  });

  it('time zone: the day boundaries are local midnight in tz', async () => {
    // 23:30 UTC on 14 January 2030 is 00:30 on 15 January in Amsterdam
    clock = Date.parse('2030-01-14T23:30:00Z');
    try {
      const t = await team('ag-tz');
      await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'due 15th',
        dueDate: '2030-01-15',
      });
      const get = async (tz: string) => {
        const res = await call('GET', `/api/spaces/${t.space}/agenda?tz=${tz}`, t.viewer);
        expect(res.statusCode).toBe(200);
        return res.json() as Agenda;
      };
      const ams = await get('Europe%2FAmsterdam');
      expect(titles(ams.today)).toEqual(['due 15th']);
      expect(ams.tomorrow).toEqual([]);
      const utc = await get('UTC');
      expect(utc.today).toEqual([]);
      expect(titles(utc.tomorrow)).toEqual(['due 15th']);
      // a timed event 14 January 23:15–23:45 UTC is in progress whatever the zone
      await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'late call',
        startLocal: '2030-01-14T23:15',
        endLocal: '2030-01-14T23:45',
        timezone: 'UTC',
      });
      expect(titles((await get('UTC')).now)).toEqual(['late call']);
      const amsNow = await get('Europe%2FAmsterdam');
      // Amsterdam 00:15–00:45 on the 15th: today there, in progress
      expect(titles(amsNow.now)).toEqual(['late call']);
      expect(titles(amsNow.today)).toEqual(['late call', 'due 15th']);
      // Tokyo (UTC+9): 08:15–08:45 on the 15th, still running
      expect(titles((await get('Asia%2FTokyo')).now)).toEqual(['late call']);
    } finally {
      clock = NOW;
    }
  });

  describe('the same scenario at several times of day and on DST days (Berlin)', () => {
    // 10 June (summer time), 29 March (clocks go forward at 02:00) and 25 October (back at 03:00)
    const DAYS = ['2026-06-10', '2026-03-29', '2026-10-25'];
    const spaces = new Map<string, { owner: string; space: string; twins: string[] }>();

    beforeAll(async () => {
      for (const day of DAYS) {
        const owner = await mint(`ag-dst-${day}`);
        const space = await newSpace(owner, `DST ${day}`);
        const next = dayOffset(day, 1);
        const mk = (path: string, body: object) => create(owner, path, { spaceId: space, ...body });
        const timed = (title: string, start: string, end: string) =>
          mk('events', { title, startLocal: start, endLocal: end, timezone: ZONE });
        await mk('tasks', { title: 'task today', dueDate: day });
        await mk('tasks', { title: 'task tomorrow', dueDate: next });
        await mk('projects', { title: 'deadline', deadline: day });
        for (const title of ['all-day b', 'all-day B']) {
          await mk('events', {
            title,
            timezone: ZONE,
            allDay: true,
            startDate: day,
            endDate: day,
          });
        }
        const twins = [
          await timed('twin', `${day}T10:00`, `${day}T11:00`),
          await timed('twin', `${day}T10:00`, `${day}T11:00`),
        ];
        await timed('early', `${day}T00:01`, `${day}T00:03`);
        await timed('late', `${day}T23:30`, `${day}T23:50`);
        await timed('next', `${next}T00:30`, `${next}T01:00`);
        spaces.set(day, { owner, space, twins: twins.map((x) => x.id).sort() });
      }
    });

    afterAll(() => {
      clock = NOW;
    });

    for (const day of DAYS) {
      for (const time of ['00:05', '12:00', '23:55']) {
        it(`${day} at ${time}: today and tomorrow, in a total order`, async () => {
          const { owner, space, twins } = spaces.get(day)!;
          clock = localToInstant(`${day}T${time}`, ZONE).getTime();
          const a = await agenda(owner, space);
          // all-day events and the deadline share the local start 00:00: events first (title byte
          // order: 'B' < 'b'), then the deadline; the twins by id
          expect(a.today.map((x) => [x.kind, x.title])).toEqual([
            ['event', 'all-day B'],
            ['event', 'all-day b'],
            ['project_deadline', 'deadline'],
            ['event', 'early'],
            ['event', 'twin'],
            ['event', 'twin'],
            ['event', 'late'],
            ['task', 'task today'],
          ]);
          expect(ids(a.today.slice(4, 6))).toEqual(twins);
          expect(a.today.find((x) => x.title === 'early')!.ended).toBe(true);
          expect(a.today.find((x) => x.title === 'late')!.ended).toBe(time === '23:55');
          expect(titles(a.tomorrow)).toEqual(['next', 'task tomorrow']);
          expect(a.now).toEqual([]);
          expect(a.overdue).toEqual([]);
        });
      }
    }

    it('in UTC too: the all-day events, then the deadline', async () => {
      const { owner, space } = spaces.get(DAYS[0]!)!;
      clock = Date.parse(`${DAYS[0]}T12:00:00Z`);
      const res = await call('GET', `/api/spaces/${space}/agenda?tz=UTC`, owner);
      expect(res.statusCode).toBe(200);
      const a = res.json() as Agenda;
      expect(a.today.slice(0, 3).map((x) => [x.kind, x.title])).toEqual([
        ['event', 'all-day B'],
        ['event', 'all-day b'],
        ['project_deadline', 'deadline'],
      ]);
    });
  });

  describe('caps and query count', () => {
    let t: Awaited<ReturnType<typeof team>>;
    let small: string;

    beforeAll(async () => {
      t = await team('ag-cap');
      const make = (title: string, dueDate: string) =>
        create(t.editor, 'tasks', { spaceId: t.space, title, dueDate });
      const jobs: (() => Promise<unknown>)[] = [];
      for (let i = 0; i < 55; i++) {
        jobs.push(() => make(`late ${String(i).padStart(2, '0')}`, dayOffset(TODAY, -60 + i)));
      }
      for (let i = 0; i < 201; i++)
        jobs.push(() => make(`today ${String(i).padStart(3, '0')}`, TODAY));
      for (let i = 0; i < jobs.length; i += 20) {
        await Promise.all(jobs.slice(i, i + 20).map((j) => j()));
      }
      await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'routine',
        dueDate: dayOffset(TODAY, -1),
        repeatRule: 'FREQ=DAILY',
      });
      small = await newSpace(t.editor, 'Small');
      await create(t.editor, 'tasks', { spaceId: small, title: 'one', dueDate: TODAY });
      await create(t.editor, 'tasks', {
        spaceId: small,
        title: 'late',
        dueDate: dayOffset(TODAY, -1),
      });
    });

    it('overdue at most 50 (oldest first) with the full total; today at most 200, then truncated', async () => {
      const a = await agenda(t.viewer, t.space);
      expect(a.overdue).toHaveLength(50);
      expect(a.overdueTotal).toBe(56);
      expect(titles(a.overdue)).toEqual(
        Array.from({ length: 50 }, (_, i) => `late ${String(i).padStart(2, '0')}`),
      );
      expect(a.today).toHaveLength(200);
      expect(a.truncated).toEqual({ today: true, tomorrow: false });
      expect(a.today.at(-1)!.title).toBe('today 199');
      // the routine is listed once (filters apply before the caps)
      const f = await agenda(t.viewer, t.space, '&assignees=unassigned&showDone=false');
      expect(f.overdueTotal).toBe(56);
      const linked = await agenda(t.viewer, t.space, `&links=${t.space}`);
      expect([linked.overdueTotal, linked.today.length, linked.truncated.today]).toEqual([
        0,
        0,
        false,
      ]);
    });

    it('a constant number of queries whatever the number of entries', async () => {
      const count = async (space: string) => {
        queries = 0;
        const res = await countingApp.inject({
          method: 'GET',
          url: `/api/spaces/${space}/agenda?tz=${Q}`,
          headers: { authorization: `Bearer ${t.editor}` },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as Agenda;
        return { n: queries, items: body.today.length + body.overdue.length };
      };
      const many = await count(t.space);
      const few = await count(small);
      expect([many.items, few.items]).toEqual([250, 2]);
      expect(many.n).toBe(few.n);
    });
  });
});
