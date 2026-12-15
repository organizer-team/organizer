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

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = process.env.DB_TEST_ADMIN_URL;
const DB_NAME = 'organizer_api_events_test';
const LOGIN = 'organizer_api_events_test_login';
const PASSWORD = 'organizer-api-events-test-login';
const ISS = 'https://auth.example.test/realms/test';
const WEB = 'https://web.example.test';

if (!adminUrl) {
  console.log('events.db.test.ts skipped: DB_TEST_ADMIN_URL is not set (see db/README.md).');
}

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

describe.skipIf(!adminUrl)('events: local time, zones, rules, the calendar (real database)', () => {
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
    [k: string]: unknown;
  }
  const json = (res: { json: () => unknown }) => res.json() as Obj;

  async function create(tok: string, path: string, body: object): Promise<Obj> {
    const res = await call('POST', `/api/${path}`, tok, body);
    expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
    return json(res);
  }

  const timed = (extra: object = {}) => ({
    spaceId: t.space,
    title: 'Meet',
    timezone: 'Europe/Amsterdam',
    startLocal: '2027-01-15T09:00',
    endLocal: '2027-01-15T10:00',
    ...extra,
  });

  async function patch(tok: string, id: string, body: object) {
    return call('PATCH', `/api/events/${id}`, tok, body);
  }

  let t: Awaited<ReturnType<typeof team>>;
  beforeAll(async () => {
    t = await team('ev');
  });

  it('create and get a timed event: local fields, zone, derived instants', async () => {
    const e = await create(t.editor, 'events', timed({ description: 'Agenda', location: 'R1' }));
    expect(e).toMatchObject({
      title: 'Meet',
      description: 'Agenda',
      allDay: false,
      startLocal: '2027-01-15T09:00',
      endLocal: '2027-01-15T10:00',
      startDate: null,
      endDate: null,
      timezone: 'Europe/Amsterdam',
      rrule: null,
      exceptions: {},
      startsAt: '2027-01-15T08:00:00.000Z',
      endsAt: '2027-01-15T09:00:00.000Z',
      recurrenceEndsAt: '2027-01-15T09:00:00.000Z',
      location: 'R1',
      home: 'inbox',
    });
    expect(json(await call('GET', `/api/events/${e.id}`, t.viewer))).toEqual(e);
  });

  it('create an all-day event: dates, instants at 00:00 UTC, end the day after', async () => {
    const e = await create(t.editor, 'events', {
      spaceId: t.space,
      title: 'Trip',
      timezone: 'Pacific/Kiritimati',
      allDay: true,
      startDate: '2027-07-01',
      endDate: '2027-07-03',
    });
    expect(e).toMatchObject({
      allDay: true,
      startLocal: null,
      endLocal: null,
      startDate: '2027-07-01',
      endDate: '2027-07-03',
      startsAt: '2027-07-01T00:00:00.000Z',
      endsAt: '2027-07-04T00:00:00.000Z',
    });
  });

  it('400: old field names, missing or unknown zone, wrong fields, long description, bad rules', async () => {
    const e = await create(t.editor, 'events', timed());
    for (const body of [
      { ...timed(), startsAt: '2027-01-15T08:00:00Z' },
      { ...timed(), endsAt: '2027-01-15T08:00:00Z' },
      { ...timed(), timezone: 'Mars/Base' },
      { ...timed(), timezone: undefined },
      { ...timed(), startLocal: undefined },
      { ...timed(), startDate: '2027-01-15' },
      { ...timed(), description: 'x'.repeat(10001) },
      { ...timed(), description: [] },
      // a timed event's UNTIL is a local date-time
      { ...timed(), rrule: 'FREQ=DAILY;UNTIL=20270201' },
      // UNTIL before the start, COUNT < 1 (EV-05 c4)
      { ...timed(), rrule: 'FREQ=DAILY;UNTIL=20270115T085959' },
      { ...timed(), rrule: 'FREQ=DAILY;COUNT=0' },
      // a rule without any date
      {
        ...timed({ startLocal: '2027-04-10T09:00', endLocal: '2027-04-10T10:00' }),
        rrule: 'FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31',
      },
      {
        spaceId: t.space,
        title: 'A',
        timezone: 'UTC',
        allDay: true,
        startDate: '2027-01-01',
        endDate: '2027-01-02',
        rrule: 'FREQ=DAILY;UNTIL=20270201T000000',
      },
    ]) {
      const res = await call('POST', '/api/events', t.editor, body);
      expect([body, res.statusCode, res.json()]).toEqual([body, 400, { error: 'invalid_request' }]);
    }
    expect(
      (await create(t.editor, 'events', timed({ description: 'é'.repeat(10000) }))).description,
    ).toHaveLength(10000);
    for (const body of [
      { baseVersion: 1, startsAt: '2027-01-15T08:00:00Z' },
      { baseVersion: 1, timezone: 'Mars/Base' },
      { baseVersion: 1, startDate: '2027-01-15' },
      // switching to all-day needs both dates; back to timed both local times
      { baseVersion: 1, allDay: true },
      { baseVersion: 1, allDay: true, startDate: '2027-01-15' },
      { baseVersion: 1, endLocal: '2027-01-15T08:59' },
      { baseVersion: 1, description: 'x'.repeat(10001) },
    ]) {
      const res = await patch(t.editor, e.id, body);
      expect([body, res.statusCode]).toEqual([body, 400]);
    }
    expect(json(await call('GET', `/api/events/${e.id}`, t.editor)).version).toBe(1);
  });

  it('a new zone keeps the wall clock and moves the instant (EV-04 c3)', async () => {
    const e = await create(t.editor, 'events', timed());
    const res = await patch(t.editor, e.id, { baseVersion: 1, timezone: 'America/New_York' });
    expect(json(res)).toMatchObject({
      version: 2,
      startLocal: '2027-01-15T09:00',
      endLocal: '2027-01-15T10:00',
      timezone: 'America/New_York',
      startsAt: '2027-01-15T14:00:00.000Z',
      endsAt: '2027-01-15T15:00:00.000Z',
    });
  });

  it('rules: COUNT and UNTIL set recurrenceEndsAt; null rule is a single event again', async () => {
    const e = await create(t.editor, 'events', timed({ rrule: 'FREQ=WEEKLY;COUNT=3' }));
    expect(e).toMatchObject({
      rrule: 'FREQ=WEEKLY;COUNT=3',
      startsAt: '2027-01-15T08:00:00.000Z',
      recurrenceEndsAt: '2027-01-29T09:00:00.000Z',
    });
    let res = await patch(t.editor, e.id, {
      baseVersion: 1,
      rrule: 'FREQ=WEEKLY;UNTIL=20270405T090000',
    });
    // the last Friday on or before 5 April at 09:00 is 2 April, in summer time
    expect(json(res)).toMatchObject({ recurrenceEndsAt: '2027-04-02T08:00:00.000Z' });
    res = await patch(t.editor, e.id, { baseVersion: 2, rrule: 'FREQ=WEEKLY' });
    expect(json(res)).toMatchObject({ recurrenceEndsAt: null });
    res = await patch(t.editor, e.id, { baseVersion: 3, rrule: null });
    expect(json(res)).toMatchObject({ rrule: null, recurrenceEndsAt: '2027-01-15T09:00:00.000Z' });
    // switching to all-day with a timed UNTIL in the rule needs a new rule
    res = await patch(t.editor, e.id, {
      baseVersion: 4,
      rrule: 'FREQ=DAILY;UNTIL=20270120T090000',
    });
    expect(res.statusCode).toBe(200);
    res = await patch(t.editor, e.id, {
      baseVersion: 5,
      allDay: true,
      startDate: '2027-01-15',
      endDate: '2027-01-15',
    });
    expect(res.statusCode).toBe(400);
    res = await patch(t.editor, e.id, {
      baseVersion: 5,
      allDay: true,
      startDate: '2027-01-15',
      endDate: '2027-01-15',
      rrule: 'FREQ=DAILY;UNTIL=20270120',
    });
    expect(json(res)).toMatchObject({
      version: 6,
      allDay: true,
      startLocal: null,
      endLocal: null,
      startsAt: '2027-01-15T00:00:00.000Z',
      recurrenceEndsAt: '2027-01-21T00:00:00.000Z',
    });
  });

  it('field-level conflicts on the rule and time fields; other fields merge', async () => {
    const e = await create(t.editor, 'events', timed());
    let res = await patch(t.owner, e.id, { baseVersion: 1, rrule: 'FREQ=DAILY' });
    expect(res.statusCode).toBe(200);
    res = await patch(t.editor, e.id, { baseVersion: 1, rrule: 'FREQ=WEEKLY' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ conflictingFields: ['rrule'], current: { version: 2 } });
    res = await patch(t.editor, e.id, { baseVersion: 1, title: 'Renamed' });
    expect(json(res)).toMatchObject({ version: 3, title: 'Renamed', rrule: 'FREQ=DAILY' });
    res = await patch(t.owner, e.id, { baseVersion: 3, startLocal: '2027-01-15T08:00' });
    expect(res.statusCode).toBe(200);
    // switching to all-day clears startLocal: changed since 3, so it conflicts
    res = await patch(t.editor, e.id, {
      baseVersion: 3,
      allDay: true,
      startDate: '2027-01-15',
      endDate: '2027-01-15',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ conflictingFields: ['startLocal'] });
  });

  it('a rule with UNTIL from before an allDay switch is a 409 conflict, not a 400', async () => {
    const e = await create(t.editor, 'events', timed());
    let res = await patch(t.owner, e.id, {
      baseVersion: 1,
      allDay: true,
      startDate: '2027-01-15',
      endDate: '2027-01-15',
    });
    expect(res.statusCode).toBe(200);
    res = await patch(t.editor, e.id, {
      baseVersion: 1,
      rrule: 'FREQ=DAILY;UNTIL=20270120T090000',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ conflictingFields: ['allDay'] });
    // without UNTIL the rule fits either kind and merges
    res = await patch(t.editor, e.id, { baseVersion: 1, rrule: 'FREQ=DAILY;COUNT=2' });
    expect(json(res)).toMatchObject({ version: 3, allDay: true, rrule: 'FREQ=DAILY;COUNT=2' });
  });

  it('history: derived instants are not changed fields; restore recomputes them without an extra version', async () => {
    const e = await create(t.editor, 'events', timed());
    let res = await patch(t.editor, e.id, { baseVersion: 1, startLocal: '2027-01-15T07:00' });
    expect(json(res)).toMatchObject({ version: 2, startsAt: '2027-01-15T06:00:00.000Z' });
    const revs = async () =>
      (await call('GET', `/api/events/${e.id}/revisions`, t.viewer)).json() as {
        items: { version: number; changedFields: string[] }[];
      };
    expect((await revs()).items[0]).toMatchObject({ version: 2, changedFields: ['startLocal'] });
    res = await call('POST', `/api/events/${e.id}/revisions/1/restore`, t.editor, {
      baseVersion: 2,
    });
    expect(json(res)).toMatchObject({
      version: 3,
      startLocal: '2027-01-15T09:00',
      startsAt: '2027-01-15T08:00:00.000Z',
      endsAt: '2027-01-15T09:00:00.000Z',
      recurrenceEndsAt: '2027-01-15T09:00:00.000Z',
    });
    expect((await revs()).items.map((r) => r.version)).toEqual([3, 2, 1]);
    expect(json(await call('GET', `/api/events/${e.id}`, t.viewer))).toEqual(json(res));
    // the snapshot has the event's API shape
    const one = await call('GET', `/api/events/${e.id}/revisions/2`, t.viewer);
    expect(one.json()).toMatchObject({ snapshot: { startLocal: '2027-01-15T07:00' } });
    // the restored version's revision has the restored instants, not the ones before
    const three = (await call('GET', `/api/events/${e.id}/revisions/3`, t.viewer)).json() as {
      snapshot: Obj;
    };
    const cur = json(res);
    expect(three.snapshot).toMatchObject({
      startsAt: cur.startsAt,
      endsAt: cur.endsAt,
      recurrenceEndsAt: cur.recurrenceEndsAt,
    });
    // restoring the current state again: no new version
    res = await call('POST', `/api/events/${e.id}/revisions/3/restore`, t.editor, {
      baseVersion: 3,
    });
    expect(json(res).version).toBe(3);
    // a failed restore (stale baseVersion) leaves nothing behind
    res = await call('POST', `/api/events/${e.id}/revisions/2/restore`, t.editor, {
      baseVersion: 2,
    });
    expect(res.statusCode).toBe(409);
    expect(json(await call('GET', `/api/events/${e.id}`, t.viewer))).toEqual(cur);
  });

  it('the events list returns series whose range may overlap', async () => {
    const t2 = await team('evl');
    const mk = (title: string, extra: object) =>
      create(t2.editor, 'events', {
        spaceId: t2.space,
        title,
        timezone: 'UTC',
        startLocal: '2027-01-04T09:00',
        endLocal: '2027-01-04T10:00',
        ...extra,
      });
    await mk('weekly', { rrule: 'FREQ=WEEKLY' });
    await mk('three', { rrule: 'FREQ=WEEKLY;COUNT=3' });
    await mk('single', {});
    const q = 'from=2027-03-01T00:00:00Z&to=2027-03-08T00:00:00Z';
    const res = await call('GET', `/api/spaces/${t2.space}/events?${q}`, t2.viewer);
    expect((res.json() as { items: Obj[] }).items.map((e) => e.title)).toEqual(['weekly']);
  });

  describe('calendar', () => {
    let c: Awaited<ReturnType<typeof team>>;
    const ids: Record<string, string> = {};
    const cal = (tok: string, query: string) =>
      call('GET', `/api/spaces/${c.space}/calendar?${query}`, tok);
    const MARCH = 'from=2027-03-01&to=2027-04-01&tz=Europe/Amsterdam';

    beforeAll(async () => {
      c = await team('cal');
      const ev = async (key: string, body: object) => {
        ids[key] = (
          await create(c.editor, 'events', {
            spaceId: c.space,
            title: key,
            timezone: 'Europe/Amsterdam',
            ...body,
          })
        ).id;
      };
      // weekly Monday 09:00 Amsterdam across the spring change (28 March)
      await ev('weekly', {
        startLocal: '2027-03-01T09:00',
        endLocal: '2027-03-01T10:00',
        rrule: 'FREQ=WEEKLY',
      });
      await ev('holiday', { allDay: true, startDate: '2027-03-10', endDate: '2027-03-11' });
      // 00:30 Amsterdam on 1 March is 23:30 UTC on 28 February
      await ev('early', { startLocal: '2027-03-01T00:30', endLocal: '2027-03-01T00:45' });
      await ev('archived', { startLocal: '2027-03-02T09:00', endLocal: '2027-03-02T10:00' });
      await ev('trashed', { startLocal: '2027-03-02T09:00', endLocal: '2027-03-02T10:00' });
      await ev('april', { startLocal: '2027-04-01T09:00', endLocal: '2027-04-01T10:00' });
      expect(
        (
          await call('POST', `/api/events/${ids.archived}/archive`, c.editor, {
            baseVersion: 1,
          })
        ).statusCode,
      ).toBe(200);
      expect((await call('DELETE', `/api/events/${ids.trashed}`, c.editor)).statusCode).toBe(204);
      const task = async (key: string, body: object) => {
        ids[key] = (await create(c.editor, 'tasks', { spaceId: c.space, title: key, ...body })).id;
      };
      await task('todo', { dueDate: '2027-03-06' });
      await task('done', { dueDate: '2027-03-05', status: 'done' });
      await task('nodue', {});
      await task('late', { dueDate: '2027-04-01' });
      await task('gone', { dueDate: '2027-03-07' });
      expect((await call('DELETE', `/api/tasks/${ids.gone}`, c.editor)).statusCode).toBe(204);
      const project = async (key: string, body: object) => {
        ids[key] = (
          await create(c.editor, 'projects', { spaceId: c.space, title: key, ...body })
        ).id;
      };
      await project('active', { deadline: '2027-03-21' });
      await project('completed', { deadline: '2027-03-20' });
      await project('nodeadline', {});
      await project('ptrashed', { deadline: '2027-03-22' });
      expect(
        (
          await call('POST', `/api/projects/${ids.completed}/complete`, c.editor, {
            baseVersion: 1,
          })
        ).statusCode,
      ).toBe(200);
      expect((await call('DELETE', `/api/projects/${ids.ptrashed}`, c.editor)).statusCode).toBe(
        204,
      );
    });

    interface Cal {
      events: { eventId: string; key: string; startsAt: string; [k: string]: unknown }[];
      tasks: Obj[];
      projects: { id: string; title: string; deadline: string; status: string }[];
    }

    it('events, tasks (done included) and project deadlines of the range; active rows only; viewer allowed', async () => {
      const res = await cal(c.viewer, MARCH);
      expect(res.statusCode).toBe(200);
      const body = res.json() as Cal;
      expect(body.events.map((o) => [o.eventId, o.key, o.startsAt])).toEqual([
        [ids.early, '2027-03-01T00:30', '2027-02-28T23:30:00.000Z'],
        [ids.weekly, '2027-03-01T09:00', '2027-03-01T08:00:00.000Z'],
        [ids.weekly, '2027-03-08T09:00', '2027-03-08T08:00:00.000Z'],
        [ids.holiday, '2027-03-10', '2027-03-10T00:00:00.000Z'],
        [ids.weekly, '2027-03-15T09:00', '2027-03-15T08:00:00.000Z'],
        [ids.weekly, '2027-03-22T09:00', '2027-03-22T08:00:00.000Z'],
        [ids.weekly, '2027-03-29T09:00', '2027-03-29T07:00:00.000Z'],
      ]);
      expect(body.events[1]).toEqual({
        eventId: ids.weekly,
        key: '2027-03-01T09:00',
        title: 'weekly',
        startsAt: '2027-03-01T08:00:00.000Z',
        endsAt: '2027-03-01T09:00:00.000Z',
        allDay: false,
        timezone: 'Europe/Amsterdam',
        recurring: true,
        modified: false,
      });
      expect(body.events[3]).toMatchObject({
        allDay: true,
        startDate: '2027-03-10',
        endDate: '2027-03-11',
        recurring: false,
      });
      expect(body.tasks.map((x) => [x.title, x.status])).toEqual([
        ['done', 'done'],
        ['todo', 'todo'],
      ]);
      expect(body.tasks[1]).toMatchObject({ id: ids.todo, dueDate: '2027-03-06', home: 'inbox' });
      expect(body.projects).toEqual([
        { id: ids.completed, title: 'completed', deadline: '2027-03-20', status: 'completed' },
        { id: ids.active, title: 'active', deadline: '2027-03-21', status: 'active' },
      ]);
    });

    it('the range is in the viewer zone; all-day events keep their dates', async () => {
      const utc = (await cal(c.viewer, 'from=2027-03-01&to=2027-03-02&tz=UTC')).json() as Cal;
      expect(utc.events.map((o) => o.key)).toEqual(['2027-03-01T09:00']);
      const ams = (
        await cal(c.viewer, 'from=2027-03-01&to=2027-03-02&tz=Europe/Amsterdam')
      ).json() as Cal;
      expect(ams.events.map((o) => o.key)).toEqual(['2027-03-01T00:30', '2027-03-01T09:00']);
      for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        const day = (
          await cal(c.viewer, `from=2027-03-11&to=2027-03-12&tz=${encodeURIComponent(tz)}`)
        ).json() as Cal;
        expect([tz, day.events.map((o) => [o.key, o.startDate, o.endDate])]).toEqual([
          tz,
          [['2027-03-10', '2027-03-10', '2027-03-11']],
        ]);
      }
    });

    it('types: the others are empty arrays', async () => {
      const res = (await cal(c.viewer, `${MARCH}&types=tasks`)).json() as Cal;
      expect(res.events).toEqual([]);
      expect(res.projects).toEqual([]);
      expect(res.tasks).toHaveLength(2);
      const two = (await cal(c.viewer, `${MARCH}&types=events,projects`)).json() as Cal;
      expect([two.events.length, two.tasks.length, two.projects.length]).toEqual([7, 0, 2]);
    });

    it('400 bad query, 422 more than 366 days, 404 not a member', async () => {
      for (const query of [
        'from=2027-03-01&to=2027-03-01&tz=UTC',
        'from=2027-03-02&to=2027-03-01&tz=UTC',
        'from=2027-03-01&to=2027-04-01&tz=Mars%2FBase',
        'from=2027-03-01&to=2027-04-01',
        'from=2027-03-01T00:00:00Z&to=2027-04-01&tz=UTC',
        `${MARCH}&types=notes`,
      ]) {
        const res = await cal(c.viewer, query);
        expect([query, res.statusCode, res.json()]).toEqual([
          query,
          400,
          { error: 'invalid_request' },
        ]);
      }
      expect((await cal(c.viewer, 'from=2027-01-01&to=2028-01-02&tz=UTC')).statusCode).toBe(200);
      const big = await cal(c.viewer, 'from=2027-01-01&to=2028-01-03&tz=UTC');
      expect([big.statusCode, big.json()]).toEqual([422, { error: 'range_too_large' }]);
      const stranger = await mint('cal-stranger');
      const res = await call('GET', `/api/spaces/${c.space}/calendar?${MARCH}`, stranger);
      expect([res.statusCode, res.json()]).toEqual([404, { error: 'not_found' }]);
    });

    it('a stored event that cannot be expanded is skipped, not a 500', async () => {
      const d = await team('calbad');
      const e = await create(d.editor, 'events', {
        spaceId: d.space,
        title: 'broken',
        timezone: 'UTC',
        startLocal: '2027-04-10T09:00',
        endLocal: '2027-04-10T10:00',
      });
      await create(d.editor, 'events', {
        spaceId: d.space,
        title: 'fine',
        timezone: 'UTC',
        startLocal: '2027-04-11T09:00',
        endLocal: '2027-04-11T10:00',
      });
      // a rule without any date, written behind the API's back
      await admin(urlFor(adminUrl!, DB_NAME), (cl) =>
        cl.query(
          `update events set rrule = 'FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31' where id = $1`,
          [e.id],
        ),
      );
      const res = await call(
        'GET',
        `/api/spaces/${d.space}/calendar?from=2027-04-01&to=2027-05-01&tz=UTC`,
        d.viewer,
      );
      expect(res.statusCode).toBe(200);
      expect((res.json() as Cal).events.map((o) => o.title)).toEqual(['fine']);
    });

    it('more than 5000 occurrences in a request is 422 range_too_large', async () => {
      const d = await team('calbig');
      for (let i = 0; i < 14; i++) {
        await create(d.editor, 'events', {
          spaceId: d.space,
          title: `daily ${i}`,
          timezone: 'UTC',
          startLocal: '2027-01-01T09:00',
          endLocal: '2027-01-01T10:00',
          rrule: 'FREQ=DAILY',
        });
      }
      const ok = await call(
        'GET',
        `/api/spaces/${d.space}/calendar?from=2027-01-01&to=2027-12-01&tz=UTC`,
        d.viewer,
      );
      expect(ok.statusCode).toBe(200);
      expect((ok.json() as Cal).events).toHaveLength(14 * 334);
      const res = await call(
        'GET',
        `/api/spaces/${d.space}/calendar?from=2027-01-01&to=2028-01-01&tz=UTC`,
        d.viewer,
      );
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'range_too_large' }]);
    });
  });
});
