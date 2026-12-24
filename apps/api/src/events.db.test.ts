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
const adminUrl = dbTestAdminUrl('events.db.test.ts');
const DB_NAME = 'organizer_api_events_test';
const LOGIN = 'organizer_api_events_test_login';
const PASSWORD = 'organizer-api-events-test-login';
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

  describe('occurrences: "only this event" (f.3, EV-06 c2, c6)', () => {
    const K1 = '2027-03-01T09:00';
    const K2 = '2027-03-08T09:00';
    const weekly = (extra: object = {}) =>
      timed({
        startLocal: '2027-03-01T09:00',
        endLocal: '2027-03-01T10:00',
        timezone: 'UTC',
        rrule: 'FREQ=WEEKLY',
        ...extra,
      });
    const occ = (tok: string, id: string, key: string, body: object) =>
      call('PATCH', `/api/events/${id}/occurrences/${key}`, tok, body);
    const cancel = (tok: string, id: string, key: string, qs: string) =>
      call('DELETE', `/api/events/${id}/occurrences/${key}?${qs}`, tok);
    const ev = (res: { json: () => unknown }) => (res.json() as { event: Obj }).event;
    const calendar = async (tok: string, from: string, to: string) =>
      (
        (
          await call(
            'GET',
            `/api/spaces/${t.space}/calendar?from=${from}&to=${to}&tz=UTC&types=events`,
            tok,
          )
        ).json() as {
          events: {
            eventId: string;
            key: string;
            title: string;
            startsAt: string;
            endsAt: string;
            modified: boolean;
          }[];
        }
      ).events;

    it('PATCH writes and merges an override; DELETE cancels; new versions and revisions', async () => {
      const e = await create(t.editor, 'events', weekly());
      let res = await occ(t.editor, e.id, K2, { baseVersion: 1, scope: 'this', title: 'Special' });
      expect(res.statusCode).toBe(200);
      expect(ev(res)).toMatchObject({
        version: 2,
        exceptions: { [K2]: { fields: { title: 'Special' } } },
      });
      res = await occ(t.owner, e.id, K2, {
        baseVersion: 2,
        scope: 'this',
        startLocal: '2027-03-09T08:00',
      });
      expect(ev(res)).toMatchObject({
        version: 3,
        exceptions: { [K2]: { fields: { title: 'Special', startLocal: '2027-03-09T08:00' } } },
      });
      // a value equal to the original is dropped; an override left empty is removed
      res = await occ(t.editor, e.id, K2, {
        baseVersion: 3,
        scope: 'this',
        title: 'Meet',
        startLocal: K2,
      });
      expect(ev(res)).toMatchObject({ version: 4, exceptions: {} });
      res = await cancel(t.editor, e.id, K1, 'scope=this&baseVersion=4');
      expect(res.statusCode).toBe(200);
      expect(ev(res)).toMatchObject({ version: 5, exceptions: { [K1]: { cancelled: true } } });
      // cancelling again changes nothing; a cancelled occurrence cannot be edited
      res = await cancel(t.editor, e.id, K1, 'scope=this&baseVersion=5');
      expect(ev(res).version).toBe(5);
      res = await occ(t.editor, e.id, K1, { baseVersion: 5, scope: 'this', title: 'x' });
      expect(res.statusCode).toBe(404);
      const revs = (await call('GET', `/api/events/${e.id}/revisions`, t.viewer)).json() as {
        items: { version: number; changedFields: string[] }[];
      };
      expect(revs.items[0]).toMatchObject({ version: 5, changedFields: ['exceptions'] });
    });

    it('400 wrong kind, end before start, bad key or body; 422; 404; 403; 409 archived', async () => {
      const e = await create(t.editor, 'events', weekly());
      const single = await create(t.editor, 'events', timed());
      const day = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Day',
        timezone: 'UTC',
        allDay: true,
        startDate: '2027-03-01',
        endDate: '2027-03-01',
        rrule: 'FREQ=DAILY',
      });
      const cases: [Awaited<ReturnType<typeof call>>, number, string][] = [
        [
          await occ(t.editor, e.id, K2, { baseVersion: 1, scope: 'this', startDate: '2027-03-08' }),
          400,
          'invalid_request',
        ],
        [
          await occ(t.editor, day.id, '2027-03-02', {
            baseVersion: 1,
            scope: 'this',
            startLocal: '2027-03-02T09:00',
          }),
          400,
          'invalid_request',
        ],
        [
          await occ(t.editor, e.id, K2, {
            baseVersion: 1,
            scope: 'this',
            endLocal: '2027-03-08T08:00',
          }),
          400,
          'invalid_request',
        ],
        [
          await occ(t.editor, e.id, K2, {
            baseVersion: 1,
            scope: 'this',
            startLocal: '2027-03-08T11:00',
            endLocal: '2027-03-08T10:00',
          }),
          400,
          'invalid_request',
        ],
        [
          await occ(t.editor, e.id, 'nope', { baseVersion: 1, scope: 'this', title: 'x' }),
          400,
          'invalid_request',
        ],
        [await occ(t.editor, e.id, K2, { baseVersion: 1, title: 'x' }), 400, 'invalid_request'],
        [
          await occ(t.editor, e.id, K2, { baseVersion: 1, scope: 'this', location: 'x' }),
          400,
          'invalid_request',
        ],
        [await cancel(t.editor, e.id, K2, 'scope=this'), 400, 'invalid_request'],
        // following / all: baseVersion too high, fields of the other kind (nothing changes)
        [
          await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'following', title: 'x' }),
          422,
          'invalid_request',
        ],
        [
          await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'all', title: 'x' }),
          422,
          'invalid_request',
        ],
        [await cancel(t.editor, e.id, K2, 'scope=following&baseVersion=2'), 422, 'invalid_request'],
        [await cancel(t.editor, e.id, K2, 'scope=all&baseVersion=2'), 422, 'invalid_request'],
        [
          await occ(t.editor, e.id, K2, {
            baseVersion: 1,
            scope: 'following',
            startDate: '2027-03-08',
          }),
          400,
          'invalid_request',
        ],
        [
          await occ(t.editor, e.id, '2027-03-09T09:00', {
            baseVersion: 1,
            scope: 'following',
            title: 'x',
          }),
          404,
          'not_found',
        ],
        [
          await occ(t.editor, single.id, '2027-01-15T09:00', {
            baseVersion: 1,
            scope: 'this',
            title: 'x',
          }),
          422,
          'invalid_request',
        ],
        [
          await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'this', title: 'x' }),
          422,
          'invalid_request',
        ],
        // not an occurrence of the rule: another day, another time, before the start, the other key form
        [
          await occ(t.editor, e.id, '2027-03-09T09:00', {
            baseVersion: 1,
            scope: 'this',
            title: 'x',
          }),
          404,
          'not_found',
        ],
        [
          await occ(t.editor, e.id, '2027-03-08T10:00', {
            baseVersion: 1,
            scope: 'this',
            title: 'x',
          }),
          404,
          'not_found',
        ],
        [
          await cancel(t.editor, e.id, '2027-02-22T09:00', 'scope=this&baseVersion=1'),
          404,
          'not_found',
        ],
        [await cancel(t.editor, e.id, '2027-03-08', 'scope=this&baseVersion=1'), 404, 'not_found'],
        [
          await occ(t.viewer, e.id, K2, { baseVersion: 1, scope: 'this', title: 'x' }),
          403,
          'forbidden',
        ],
        [await cancel(t.viewer, e.id, K2, 'scope=this&baseVersion=1'), 403, 'forbidden'],
        [
          await occ(await mint('ev-stranger'), e.id, K2, {
            baseVersion: 1,
            scope: 'this',
            title: 'x',
          }),
          404,
          'not_found',
        ],
      ];
      for (const [res, status, error] of cases) {
        expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([status, error]);
      }
      expect(json(await call('GET', `/api/events/${e.id}`, t.viewer)).version).toBe(1);
      expect(
        (await call('POST', `/api/events/${e.id}/archive`, t.editor, { baseVersion: 1 }))
          .statusCode,
      ).toBe(200);
      for (const res of [
        await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'this', title: 'x' }),
        await cancel(t.editor, e.id, K2, 'scope=this&baseVersion=2'),
        await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'following', title: 'x' }),
        await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'all', title: 'x' }),
        await cancel(t.editor, e.id, K2, 'scope=following&baseVersion=2'),
      ]) {
        expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([
          409,
          'archived',
        ]);
      }
      // trashing is allowed on an archived event (ADR-021): DELETE all, and following on the first
      let res = await cancel(t.editor, e.id, K2, 'scope=all&baseVersion=2');
      expect([res.statusCode, res.json()]).toEqual([200, { event: null }]);
      const f = await create(t.editor, 'events', weekly());
      await call('POST', `/api/events/${f.id}/archive`, t.editor, { baseVersion: 1 });
      res = await cancel(t.editor, f.id, K1, 'scope=following&baseVersion=2');
      expect([res.statusCode, res.json()]).toEqual([200, { event: null }]);
    });

    it('per-key conflicts: different occurrences merge, the same one conflicts with exceptions.<key>', async () => {
      const e = await create(t.editor, 'events', weekly());
      const K3 = '2027-03-15T09:00';
      // concurrent edits of different occurrences, both from version 1
      const [a, b] = await Promise.all([
        occ(t.editor, e.id, K1, { baseVersion: 1, scope: 'this', title: 'First' }),
        cancel(t.owner, e.id, K2, 'scope=this&baseVersion=1'),
      ]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      let res = await occ(t.editor, e.id, K3, { baseVersion: 1, scope: 'this', title: 'Third' });
      expect(ev(res)).toMatchObject({
        version: 4,
        exceptions: {
          [K1]: { fields: { title: 'First' } },
          [K2]: { cancelled: true },
          [K3]: { fields: { title: 'Third' } },
        },
      });
      // the same key changed since baseVersion 1: conflict, nothing written
      res = await occ(t.owner, e.id, K1, { baseVersion: 1, scope: 'this', title: 'Mine' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        error: 'conflict',
        conflictingFields: [`exceptions.${K1}`],
        current: { version: 4 },
      });
      res = await cancel(t.owner, e.id, K3, 'scope=this&baseVersion=2');
      expect(res.json()).toMatchObject({ conflictingFields: [`exceptions.${K3}`] });
      expect(json(await call('GET', `/api/events/${e.id}`, t.viewer)).version).toBe(4);
      // a series change since baseVersion does not conflict with an occurrence edit
      expect((await patch(t.owner, e.id, { baseVersion: 4, title: 'Renamed' })).statusCode).toBe(
        200,
      );
      res = await occ(t.editor, e.id, '2027-03-22T09:00', {
        baseVersion: 4,
        scope: 'this',
        title: 'Fourth',
      });
      expect(ev(res)).toMatchObject({ version: 6, title: 'Renamed' });
    });

    it('series PATCH: changed fields are stripped from overrides; a rule or start change prunes keys', async () => {
      const e = await create(t.editor, 'events', weekly());
      await occ(t.editor, e.id, K1, {
        baseVersion: 1,
        scope: 'this',
        title: 'A',
        description: 'a',
      });
      await occ(t.editor, e.id, K2, { baseVersion: 2, scope: 'this', title: 'B' });
      await cancel(t.editor, e.id, '2027-03-15T09:00', 'scope=this&baseVersion=3');
      // the series title: removed from every override; K2 is left empty and removed
      let res = await patch(t.editor, e.id, { baseVersion: 4, title: 'All' });
      expect(json(res)).toMatchObject({
        version: 5,
        title: 'All',
        exceptions: {
          [K1]: { fields: { description: 'a' } },
          '2027-03-15T09:00': { cancelled: true },
        },
      });
      // the same value again strips nothing
      await occ(t.editor, e.id, K2, { baseVersion: 5, scope: 'this', title: 'B' });
      res = await patch(t.editor, e.id, { baseVersion: 6, title: 'All', location: 'Room' });
      expect(Object.keys(json(res).exceptions as object).sort()).toEqual([
        K1,
        K2,
        '2027-03-15T09:00',
      ]);
      // a new zone keeps the keys
      res = await patch(t.editor, e.id, { baseVersion: 7, timezone: 'Europe/Amsterdam' });
      expect(Object.keys(json(res).exceptions as object)).toHaveLength(3);
      // every two weeks: 2027-03-08 is no longer an occurrence
      res = await patch(t.editor, e.id, { baseVersion: 8, rrule: 'FREQ=WEEKLY;INTERVAL=2' });
      expect(Object.keys(json(res).exceptions as object).sort()).toEqual([K1, '2027-03-15T09:00']);
      // a new start time under the same rule: the keys follow it (re-keyed, 2026-12-15)
      res = await patch(t.editor, e.id, {
        baseVersion: 9,
        startLocal: '2027-03-01T10:00',
        endLocal: '2027-03-01T11:00',
      });
      expect(json(res)).toMatchObject({
        version: 10,
        exceptions: {
          '2027-03-01T10:00': { fields: { description: 'a' } },
          '2027-03-15T10:00': { cancelled: true },
        },
      });
      // a start and rule change together: no re-keying, keys not occurrences dropped
      res = await patch(t.editor, e.id, {
        baseVersion: 10,
        startLocal: '2027-03-02T10:00',
        endLocal: '2027-03-02T11:00',
        rrule: 'FREQ=DAILY',
      });
      expect(json(res)).toMatchObject({ version: 11 });
      // 03-01 is before the new start; 03-15 10:00 is still a daily occurrence
      expect(json(res).exceptions).toEqual({ '2027-03-15T10:00': { cancelled: true } });
      // the rule removed: no exceptions
      res = await occ(t.editor, e.id, '2027-03-16T10:00', {
        baseVersion: 11,
        scope: 'this',
        title: 'x',
      });
      expect([res.statusCode, res.json()]).toEqual([200, expect.anything()]);
      res = await patch(t.editor, e.id, { baseVersion: 12, rrule: null });
      expect(json(res)).toMatchObject({ version: 13, exceptions: {} });
    });

    it('a series PATCH that rewrites a key changed by someone else since conflicts on that key', async () => {
      const e = await create(t.editor, 'events', weekly());
      await occ(t.owner, e.id, K2, { baseVersion: 1, scope: 'this', title: 'Theirs' });
      const res = await patch(t.editor, e.id, { baseVersion: 1, title: 'Series' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ conflictingFields: [`exceptions.${K2}`] });
      // a change that does not touch that key merges
      expect((await patch(t.editor, e.id, { baseVersion: 1, location: 'Room' })).statusCode).toBe(
        200,
      );
    });

    it('restore brings exceptions back with the rule, and the derived instants', async () => {
      const e = await create(t.editor, 'events', weekly());
      await occ(t.editor, e.id, K2, {
        baseVersion: 1,
        scope: 'this',
        startLocal: '2027-03-10T09:00',
      });
      let res = await patch(t.editor, e.id, { baseVersion: 2, rrule: 'FREQ=DAILY;COUNT=1' });
      expect(json(res)).toMatchObject({ version: 3, exceptions: {} });
      res = await call('POST', `/api/events/${e.id}/revisions/2/restore`, t.editor, {
        baseVersion: 3,
      });
      expect(json(res)).toMatchObject({
        version: 4,
        rrule: 'FREQ=WEEKLY',
        recurrenceEndsAt: null,
        exceptions: { [K2]: { fields: { startLocal: '2027-03-10T09:00' } } },
      });
      const one = await call('GET', `/api/events/${e.id}/revisions/2`, t.viewer);
      expect(one.json()).toMatchObject({
        snapshot: { exceptions: { [K2]: { fields: { startLocal: '2027-03-10T09:00' } } } },
      });
    });

    it('scope following / all: a viewer 403, a stranger 404', async () => {
      const e = await create(t.editor, 'events', weekly());
      for (const res of [
        await occ(t.viewer, e.id, K2, { baseVersion: 1, scope: 'all', title: 'x' }),
        await cancel(t.viewer, e.id, K2, 'scope=all&baseVersion=1'),
      ]) {
        expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([
          403,
          'forbidden',
        ]);
      }
      const stranger = await mint('ev-stranger2');
      const res = await cancel(stranger, e.id, K2, 'scope=following&baseVersion=1');
      expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([404, 'not_found']);
    });

    it('all-day: a moved date keeps the span; the calendar shows the moved dates', async () => {
      const e = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Trip',
        timezone: 'UTC',
        allDay: true,
        startDate: '2027-03-01',
        endDate: '2027-03-02',
        rrule: 'FREQ=WEEKLY',
      });
      const res = await occ(t.editor, e.id, '2027-03-08', {
        baseVersion: 1,
        scope: 'this',
        startDate: '2027-03-10',
      });
      expect(ev(res)).toMatchObject({
        version: 2,
        exceptions: { '2027-03-08': { fields: { startDate: '2027-03-10' } } },
      });
      const list = (
        (
          await call(
            'GET',
            `/api/spaces/${t.space}/calendar?from=2027-03-08&to=2027-03-15&tz=UTC&types=events`,
            t.viewer,
          )
        ).json() as { events: { eventId: string; [k: string]: unknown }[] }
      ).events.filter((o) => o.eventId === e.id);
      expect(list).toEqual([
        expect.objectContaining({
          key: '2027-03-08',
          startDate: '2027-03-10',
          endDate: '2027-03-11',
          modified: true,
        }),
      ]);
    });

    it('DELETE replaces an override with cancelled; an earlier override end before a new start is 400', async () => {
      const e = await create(t.editor, 'events', weekly());
      await occ(t.editor, e.id, K2, { baseVersion: 1, scope: 'this', title: 'x' });
      let res = await cancel(t.editor, e.id, K2, 'scope=this&baseVersion=2');
      expect(ev(res)).toMatchObject({ version: 3, exceptions: { [K2]: { cancelled: true } } });
      res = await occ(t.editor, e.id, K1, {
        baseVersion: 3,
        scope: 'this',
        endLocal: '2027-03-01T09:30',
      });
      expect(ev(res).version).toBe(4);
      res = await occ(t.editor, e.id, K1, {
        baseVersion: 4,
        scope: 'this',
        startLocal: '2027-03-01T10:00',
      });
      expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([
        400,
        'invalid_request',
      ]);
    });

    it('series PATCH: a new endLocal strips the override end and keeps its moved start; an allDay switch clears all', async () => {
      const e = await create(t.editor, 'events', weekly());
      await occ(t.editor, e.id, K2, {
        baseVersion: 1,
        scope: 'this',
        startLocal: '2027-03-09T08:00',
        endLocal: '2027-03-09T12:00',
      });
      let res = await patch(t.editor, e.id, { baseVersion: 2, endLocal: '2027-03-01T11:00' });
      expect(json(res)).toMatchObject({
        version: 3,
        exceptions: { [K2]: { fields: { startLocal: '2027-03-09T08:00' } } },
      });
      expect(
        (json(res).exceptions as Record<string, { fields: object }>)[K2]!.fields,
      ).not.toHaveProperty('endLocal');
      res = await patch(t.editor, e.id, {
        baseVersion: 3,
        allDay: true,
        startDate: '2027-03-01',
        endDate: '2027-03-01',
      });
      expect(json(res)).toMatchObject({ version: 4, allDay: true, exceptions: {} });
    });

    it('the 501st exception is 400', async () => {
      const e = await create(
        t.editor,
        'events',
        weekly({
          rrule: 'FREQ=DAILY',
          startLocal: '2027-01-01T09:00',
          endLocal: '2027-01-01T10:00',
        }),
      );
      await admin(urlFor(adminUrl!, DB_NAME), (c) =>
        c.query(
          `update events set exceptions = (select jsonb_object_agg(
             to_char(timestamp '2027-01-01 09:00' + i * interval '1 day', 'YYYY-MM-DD"T"HH24:MI'),
             '{"cancelled": true}'::jsonb) from generate_series(0, 499) i) where id = $1`,
          [e.id],
        ),
      );
      const res = await cancel(t.editor, e.id, '2028-06-01T09:00', 'scope=this&baseVersion=2');
      expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([
        400,
        'invalid_request',
      ]);
      const cur = json(await call('GET', `/api/events/${e.id}`, t.viewer));
      expect([cur.version, Object.keys(cur.exceptions as object).length]).toEqual([2, 500]);
    });

    it('the calendar applies exceptions: modified, cancelled, moved into and out of the range', async () => {
      const e = await create(
        t.editor,
        'events',
        weekly({
          title: 'Cal',
          startLocal: '2027-05-03T09:00',
          endLocal: '2027-05-03T10:00',
          rrule: 'FREQ=WEEKLY;COUNT=4',
        }),
      );
      await occ(t.editor, e.id, '2027-05-03T09:00', {
        baseVersion: 1,
        scope: 'this',
        title: 'Changed',
      });
      await cancel(t.editor, e.id, '2027-05-10T09:00', 'scope=this&baseVersion=2');
      // the last occurrence moved far after the series' end (outside start_at / recurrence_end_at)
      await occ(t.editor, e.id, '2027-05-24T09:00', {
        baseVersion: 3,
        scope: 'this',
        startLocal: '2027-08-02T09:00',
      });
      // one moved from inside May to before the series' start
      await occ(t.editor, e.id, '2027-05-17T09:00', {
        baseVersion: 4,
        scope: 'this',
        startLocal: '2027-04-01T09:00',
        endLocal: '2027-04-01T09:30',
      });
      const mine = (list: Awaited<ReturnType<typeof calendar>>) =>
        list
          .filter((o) => o.eventId === e.id)
          .map((o) => [o.key, o.title, o.startsAt, o.endsAt, o.modified]);
      expect(mine(await calendar(t.viewer, '2027-05-01', '2027-06-01'))).toEqual([
        [
          '2027-05-03T09:00',
          'Changed',
          '2027-05-03T09:00:00.000Z',
          '2027-05-03T10:00:00.000Z',
          true,
        ],
      ]);
      expect(mine(await calendar(t.viewer, '2027-08-01', '2027-08-03'))).toEqual([
        ['2027-05-24T09:00', 'Cal', '2027-08-02T09:00:00.000Z', '2027-08-02T10:00:00.000Z', true],
      ]);
      expect(mine(await calendar(t.viewer, '2027-04-01', '2027-04-02'))).toEqual([
        ['2027-05-17T09:00', 'Cal', '2027-04-01T09:00:00.000Z', '2027-04-01T09:30:00.000Z', true],
      ]);
    });

    describe('scopes "all" and "this and following" (f.3, f.4; EV-06 c3, c4, c6, c8)', () => {
      const K3 = '2027-03-15T09:00';
      const K4 = '2027-03-22T09:00';
      const db = <R = Record<string, unknown>>(text: string, params: unknown[] = []) =>
        admin(urlFor(adminUrl!, DB_NAME), async (c) => (await c.query(text, params)).rows as R[]);
      const following = (tok: string, id: string, key: string, body: object) =>
        occ(tok, id, key, { scope: 'following', ...body });
      const split = (res: { json: () => unknown }) => res.json() as { event: Obj; newSeries?: Obj };

      it('scope all PATCH edits the series like PATCH (overrides stripped); DELETE all trashes it', async () => {
        const e = await create(t.editor, 'events', weekly());
        await occ(t.editor, e.id, K2, {
          baseVersion: 1,
          scope: 'this',
          title: 'B',
          description: 'b',
        });
        let res = await occ(t.editor, e.id, K3, { baseVersion: 2, scope: 'all', title: 'All' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).not.toHaveProperty('newSeries');
        expect(ev(res)).toMatchObject({
          version: 3,
          title: 'All',
          exceptions: { [K2]: { fields: { description: 'b' } } },
        });
        // all with a new start time re-keys the override
        res = await occ(t.editor, e.id, K3, {
          baseVersion: 3,
          scope: 'all',
          startLocal: '2027-03-01T10:00',
          endLocal: '2027-03-01T11:00',
          location: 'Room',
        });
        expect(ev(res)).toMatchObject({
          version: 4,
          location: 'Room',
          exceptions: { '2027-03-08T10:00': { fields: { description: 'b' } } },
        });
        // a cancelled key cannot be the target of a PATCH, any scope
        await cancel(t.editor, e.id, '2027-03-15T10:00', 'scope=this&baseVersion=4');
        res = await occ(t.editor, e.id, '2027-03-15T10:00', {
          baseVersion: 5,
          scope: 'all',
          title: 'x',
        });
        expect(res.statusCode).toBe(404);
        res = await cancel(t.editor, e.id, '2027-03-22T10:00', 'scope=all&baseVersion=5');
        expect([res.statusCode, res.json()]).toEqual([200, { event: null }]);
        expect((await call('GET', `/api/events/${e.id}`, t.viewer)).statusCode).toBe(404);
        expect((await call('POST', `/api/events/${e.id}/restore`, t.editor)).statusCode).toBe(200);
      });

      it('following PATCH, timed with COUNT: old ends before, new series with the rest and the change', async () => {
        const e = await create(t.editor, 'events', weekly({ rrule: 'FREQ=WEEKLY;COUNT=5' }));
        await occ(t.editor, e.id, K1, { baseVersion: 1, scope: 'this', title: 'Early' });
        await cancel(t.editor, e.id, K4, 'scope=this&baseVersion=2');
        await occ(t.editor, e.id, '2027-03-29T09:00', {
          baseVersion: 3,
          scope: 'this',
          title: 'Late',
        });
        const res = await following(t.editor, e.id, K3, {
          baseVersion: 4,
          description: 'from the 15th',
          startLocal: '2027-03-15T10:00',
          endLocal: '2027-03-15T11:30',
        });
        expect(res.statusCode).toBe(200);
        const { event, newSeries } = split(res);
        expect(event).toMatchObject({
          version: 5,
          title: 'Meet',
          rrule: 'FREQ=WEEKLY;UNTIL=20270315T085959',
          recurrenceEndsAt: '2027-03-08T10:00:00.000Z',
          exceptions: { [K1]: { fields: { title: 'Early' } } },
        });
        expect(newSeries).toMatchObject({
          title: 'Meet',
          description: 'from the 15th',
          startLocal: '2027-03-15T10:00',
          endLocal: '2027-03-15T11:30',
          rrule: 'FREQ=WEEKLY;COUNT=3',
          timezone: 'UTC',
          home: 'inbox',
          startsAt: '2027-03-15T10:00:00.000Z',
          recurrenceEndsAt: '2027-03-29T11:30:00.000Z',
          // the moved overrides follow the new start (re-keyed by one hour)
          exceptions: {
            '2027-03-22T10:00': { cancelled: true },
            '2027-03-29T10:00': { fields: { title: 'Late' } },
          },
        });
        expect(newSeries!.id).not.toBe(e.id);
        // the calendar: occurrences before from the old series, from the cut from the new one
        const list = (await calendar(t.viewer, '2027-03-01', '2027-04-05'))
          .filter((o) => o.eventId === e.id || o.eventId === newSeries!.id)
          .map((o) => [o.eventId === e.id ? 'old' : 'new', o.key, o.title]);
        expect(list).toEqual([
          ['old', K1, 'Early'],
          ['old', K2, 'Meet'],
          ['new', '2027-03-15T10:00', 'Meet'],
          ['new', '2027-03-29T10:00', 'Late'],
        ]);
      });

      it('following PATCH with UNTIL keeps it on the new series; no time change keeps the keys', async () => {
        const e = await create(
          t.editor,
          'events',
          weekly({ rrule: 'FREQ=WEEKLY;UNTIL=20270329T090000' }),
        );
        await occ(t.editor, e.id, K4, { baseVersion: 1, scope: 'this', description: 'd' });
        const res = await following(t.editor, e.id, K3, { baseVersion: 2, location: 'Hall' });
        const { event, newSeries } = split(res);
        expect(event).toMatchObject({ rrule: 'FREQ=WEEKLY;UNTIL=20270315T085959', exceptions: {} });
        expect(newSeries).toMatchObject({
          rrule: 'FREQ=WEEKLY;UNTIL=20270329T090000',
          startLocal: K3,
          endLocal: '2027-03-15T10:00',
          location: 'Hall',
          exceptions: { [K4]: { fields: { description: 'd' } } },
        });
      });

      it('following PATCH, all-day: UNTIL the day before, the moved override re-keyed by days', async () => {
        const e = await create(t.editor, 'events', {
          spaceId: t.space,
          title: 'Trip',
          timezone: 'UTC',
          allDay: true,
          startDate: '2027-03-01',
          endDate: '2027-03-02',
          rrule: 'FREQ=WEEKLY;COUNT=4',
        });
        await occ(t.editor, e.id, '2027-03-15', { baseVersion: 1, scope: 'this', title: 'Third' });
        const res = await following(t.editor, e.id, '2027-03-08', {
          baseVersion: 2,
          startDate: '2027-03-09',
          endDate: '2027-03-10',
        });
        const { event, newSeries } = split(res);
        expect(event).toMatchObject({ rrule: 'FREQ=WEEKLY;UNTIL=20270307', exceptions: {} });
        expect(newSeries).toMatchObject({
          allDay: true,
          startDate: '2027-03-09',
          endDate: '2027-03-10',
          rrule: 'FREQ=WEEKLY;COUNT=3',
          exceptions: { '2027-03-16': { fields: { title: 'Third' } } },
        });
      });

      it('following on the first occurrence is "all events"; DELETE following there trashes the series', async () => {
        const e = await create(t.editor, 'events', weekly());
        let res = await following(t.editor, e.id, K1, { baseVersion: 1, title: 'Whole' });
        expect(res.json()).not.toHaveProperty('newSeries');
        expect(ev(res)).toMatchObject({
          id: e.id,
          version: 2,
          title: 'Whole',
          rrule: 'FREQ=WEEKLY',
        });
        res = await cancel(t.editor, e.id, K1, 'scope=following&baseVersion=2');
        expect([res.statusCode, res.json()]).toEqual([200, { event: null }]);
        expect((await call('GET', `/api/events/${e.id}`, t.viewer)).statusCode).toBe(404);
      });

      it('DELETE following ends the series before the occurrence, no new series', async () => {
        const e = await create(t.editor, 'events', weekly({ rrule: 'FREQ=WEEKLY;COUNT=10' }));
        await occ(t.editor, e.id, K4, { baseVersion: 1, scope: 'this', title: 'gone' });
        const before = (await db<{ n: string }>('select count(*) as n from events')).at(0)!.n;
        const res = await cancel(t.editor, e.id, K3, 'scope=following&baseVersion=2');
        expect(res.statusCode).toBe(200);
        expect(ev(res)).toMatchObject({
          version: 3,
          rrule: 'FREQ=WEEKLY;UNTIL=20270315T085959',
          recurrenceEndsAt: '2027-03-08T10:00:00.000Z',
          exceptions: {},
        });
        expect((await db<{ n: string }>('select count(*) as n from events')).at(0)!.n).toBe(before);
      });

      it('link copies: projects, areas, an accepting folder; a folder that does not accept is skipped; link_log rows', async () => {
        const project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
        const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'A' });
        const f1 = await create(t.editor, 'folders', { spaceId: t.space, title: 'F1' });
        const f2 = await create(t.editor, 'folders', { spaceId: t.space, title: 'F2' });
        const link = async (from: object, to: string) => {
          const r = await call('POST', '/api/links', t.editor, {
            from,
            to: { type: 'event', id: to },
          });
          expect(r.statusCode).toBe(201);
        };
        // in folder F1, linked from P, A and F2: every link is copied
        const e = await create(t.editor, 'events', weekly({ folderId: f1.id }));
        await link({ type: 'project', id: project.id }, e.id);
        await link({ type: 'area', id: area.id }, e.id);
        await link({ type: 'folder', id: f2.id }, e.id);
        let res = await following(t.editor, e.id, K3, { baseVersion: 1, title: 'N' });
        const n = split(res).newSeries!;
        expect(n).toMatchObject({ home: 'resources', folderId: f1.id });
        const owners = async (id: string) =>
          (
            await db<{ o: string }>(
              `select coalesce(project_id, area_id, folder_id)::text as o from item_links
                where event_id = $1 order by 1`,
              [id],
            )
          ).map((r) => r.o);
        expect(await owners(n.id)).toEqual([project.id, area.id, f2.id].sort());
        expect(await owners(e.id)).toEqual([project.id, area.id, f2.id].sort());
        const log = await db<{ op: string; owner_id: string }>(
          `select op, owner_id::text from link_log where target_id = $1 order by id`,
          [n.id],
        );
        expect(log.map((r) => r.op)).toEqual(['linked', 'linked', 'linked']);
        expect(log.map((r) => r.owner_id).sort()).toEqual([project.id, area.id, f2.id].sort());
        // the project's links list shows both series
        const pl = (await call('GET', `/api/projects/${project.id}/links`, t.viewer)).json() as {
          items: { id: string }[];
        };
        expect(pl.items.map((i) => i.id)).toEqual([e.id, n.id]);

        // moved to the Inbox after F2 linked it: the folder link stays (hidden) but is not copied
        const g = await create(t.editor, 'events', weekly({ folderId: f1.id }));
        await link({ type: 'folder', id: f2.id }, g.id);
        await link({ type: 'project', id: project.id }, g.id);
        expect(
          (await call('POST', `/api/events/${g.id}/move`, t.editor, { home: 'inbox' })).statusCode,
        ).toBe(200);
        res = await following(t.editor, g.id, K3, { baseVersion: 2, title: 'N' });
        expect(res.statusCode).toBe(200);
        const m = split(res).newSeries!;
        expect(m.home).toBe('inbox');
        expect(await owners(m.id)).toEqual([project.id]);
      });

      it('conflicts: a stale baseVersion merges other keys, conflicts on moved or re-keyed keys and the rule', async () => {
        const e = await create(t.editor, 'events', weekly());
        // someone else edits K1 (before the cut): a following split from version 1 merges
        await occ(t.owner, e.id, K1, { baseVersion: 1, scope: 'this', title: 'Theirs' });
        let res = await following(t.editor, e.id, K3, { baseVersion: 1, title: 'Mine' });
        expect(res.statusCode).toBe(200);
        expect(split(res).event).toMatchObject({
          version: 3,
          exceptions: { [K1]: { fields: { title: 'Theirs' } } },
        });
        // someone else edits K4 of the new series, then a stale all-scope start change re-keys it
        const n = split(res).newSeries!;
        await occ(t.owner, n.id, K4, { baseVersion: n.version, scope: 'this', title: 'X' });
        res = await occ(t.editor, n.id, K3, {
          baseVersion: n.version,
          scope: 'all',
          startLocal: '2027-03-15T10:00',
          endLocal: '2027-03-15T11:00',
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({
          error: 'conflict',
          conflictingFields: [`exceptions.${K4}`],
        });
        // a key at or after the cut changed since baseVersion: conflict, nothing written
        const f = await create(t.editor, 'events', weekly());
        await occ(t.owner, f.id, K4, { baseVersion: 1, scope: 'this', title: 'Theirs' });
        res = await following(t.editor, f.id, K3, { baseVersion: 1, title: 'Mine' });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ conflictingFields: [`exceptions.${K4}`] });
        res = await cancel(t.editor, f.id, K3, 'scope=following&baseVersion=1');
        expect(res.statusCode).toBe(409);
        // the rule changed since baseVersion: a split conflicts on rrule
        await patch(t.owner, f.id, { baseVersion: 2, rrule: 'FREQ=WEEKLY;COUNT=20' });
        res = await following(t.editor, f.id, K3, { baseVersion: 2, title: 'Mine' });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ conflictingFields: ['rrule'] });
        expect(json(await call('GET', `/api/events/${f.id}`, t.viewer)).version).toBe(3);
      });

      it('history: each side has its own revisions; restoring the old series leaves the new one', async () => {
        const e = await create(t.editor, 'events', weekly());
        await occ(t.editor, e.id, K4, { baseVersion: 1, scope: 'this', description: 'Moved' });
        // a changed title strips titles from the moved overrides; the description stays
        const res = await following(t.editor, e.id, K3, { baseVersion: 2, title: 'New' });
        const { newSeries } = split(res);
        const revs = async (id: string) =>
          (
            (await call('GET', `/api/events/${id}/revisions`, t.viewer)).json() as {
              items: { version: number; changedFields: string[] }[];
            }
          ).items;
        expect((await revs(e.id)).map((r) => r.version)).toEqual([3, 2, 1]);
        expect((await revs(e.id))[0]!.changedFields.sort()).toEqual(['exceptions', 'rrule']);
        // the new series: created with its exceptions in one version
        expect((await revs(newSeries!.id)).map((r) => r.version)).toEqual([1]);
        const restored = await call('POST', `/api/events/${e.id}/revisions/2/restore`, t.editor, {
          baseVersion: 3,
        });
        expect(json(restored)).toMatchObject({
          version: 4,
          rrule: 'FREQ=WEEKLY',
          exceptions: { [K4]: { fields: { description: 'Moved' } } },
          recurrenceEndsAt: null,
        });
        const after = json(await call('GET', `/api/events/${newSeries!.id}`, t.viewer));
        expect(after).toMatchObject({
          version: 1,
          title: 'New',
          rrule: 'FREQ=WEEKLY',
          exceptions: { [K4]: { fields: { description: 'Moved' } } },
        });
      });

      it('link copies skip a trashed project and an archived area', async () => {
        const p1 = await create(t.editor, 'projects', { spaceId: t.space, title: 'Gone' });
        const p2 = await create(t.editor, 'projects', { spaceId: t.space, title: 'Live' });
        const a1 = await create(t.editor, 'areas', { spaceId: t.space, title: 'Old' });
        const e = await create(t.editor, 'events', weekly());
        for (const from of [
          { type: 'project', id: p1.id },
          { type: 'project', id: p2.id },
          { type: 'area', id: a1.id },
        ]) {
          const r = await call('POST', '/api/links', t.editor, {
            from,
            to: { type: 'event', id: e.id },
          });
          expect(r.statusCode).toBe(201);
        }
        expect((await call('DELETE', `/api/projects/${p1.id}`, t.editor)).statusCode).toBe(204);
        expect(
          (await call('POST', `/api/areas/${a1.id}/archive`, t.editor, { baseVersion: 1 }))
            .statusCode,
        ).toBe(200);
        const res = await following(t.editor, e.id, K3, { baseVersion: 1, title: 'N' });
        expect(res.statusCode).toBe(200);
        const n = split(res).newSeries!;
        const owners = await db<{ o: string }>(
          `select coalesce(project_id, area_id, folder_id)::text as o from item_links
            where event_id = $1`,
          [n.id],
        );
        expect(owners.map((r) => r.o)).toEqual([p2.id]);
        // restoring the project does not recreate the skipped copy
        expect((await call('POST', `/api/projects/${p1.id}/restore`, t.editor)).statusCode).toBe(
          200,
        );
        expect(
          (
            await db('select 1 from item_links where event_id = $1 and project_id = $2', [
              n.id,
              p1.id,
            ])
          ).length,
        ).toBe(0);
      });

      it('following with a body rrule replaces the tail rule; overrides not occurrences dropped', async () => {
        const e = await create(t.editor, 'events', weekly({ rrule: 'FREQ=WEEKLY;COUNT=6' }));
        await occ(t.editor, e.id, K4, { baseVersion: 1, scope: 'this', description: 'd' });
        const res = await following(t.editor, e.id, K3, {
          baseVersion: 2,
          rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=2',
        });
        const { event, newSeries } = split(res);
        expect(event.rrule).toBe('FREQ=WEEKLY;UNTIL=20270315T085959');
        expect(newSeries).toMatchObject({
          rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=2',
          startLocal: K3,
          recurrenceEndsAt: '2027-03-29T10:00:00.000Z',
          exceptions: {},
        });
      });

      it('following with an allDay switch: the moved overrides are cleared', async () => {
        const e = await create(t.editor, 'events', weekly());
        await occ(t.editor, e.id, K4, { baseVersion: 1, scope: 'this', description: 'd' });
        const res = await following(t.editor, e.id, K3, {
          baseVersion: 2,
          allDay: true,
          startDate: '2027-03-15',
          endDate: '2027-03-15',
        });
        expect(res.statusCode).toBe(200);
        expect(split(res).newSeries).toMatchObject({
          allDay: true,
          startLocal: null,
          startDate: '2027-03-15',
          rrule: 'FREQ=WEEKLY',
          exceptions: {},
        });
        expect(split(res).event.exceptions).toEqual({});
      });

      it('a viewer 403 and a stranger 404 on following / all; nothing changes', async () => {
        const e = await create(t.editor, 'events', weekly());
        for (const res of [
          await following(t.viewer, e.id, K3, { baseVersion: 1, title: 'x' }),
          await cancel(t.viewer, e.id, K3, 'scope=following&baseVersion=1'),
        ]) {
          expect(res.statusCode).toBe(403);
        }
        const res = await following(await mint('ev-stranger3'), e.id, K3, {
          baseVersion: 1,
          title: 'x',
        });
        expect(res.statusCode).toBe(404);
        expect(json(await call('GET', `/api/events/${e.id}`, t.viewer)).version).toBe(1);
      });
    });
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
        location: null,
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
