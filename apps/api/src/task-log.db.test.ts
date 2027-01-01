import { readFile } from 'node:fs/promises';
import { createDb } from '@organizer/db';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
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

const adminUrl = dbTestAdminUrl('task-log.db.test.ts');
const DB_NAME = 'organizer_api_task_log_test';
const LOGIN = 'organizer_api_task_log_test_login';
const PASSWORD = 'organizer-api-task-log-test-login';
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

const NOW = Date.parse('2027-01-01T12:00:00Z');

describe.skipIf(!adminUrl)('task_log routes (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let app: FastifyInstance;

  async function mint(name: string, email = `${name}@example.com`) {
    const now = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: ISS,
      aud: ['organizer'],
      azp: 'organizer',
      resource_access: { organizer: { roles: ['user'] } },
      typ: 'Bearer',
      sub: `sub-${name}`,
      email,
      email_verified: true,
      name,
      iat: now,
      exp: now + 300,
    };
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
  }

  async function auth(name: string) {
    return { authorization: `Bearer ${await mint(name)}` };
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const pub: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'k1', use: 'sig', alg: 'RS256' };
    const jwks = createLocalJWKSet({ keys: [pub] });

    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME} with (force)`);
      await c.query(`drop role if exists ${LOGIN}`);
      await c.query(`create database ${DB_NAME}`);
    });
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    await admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query(schema);
      await c.query(`create role ${LOGIN} login password '${PASSWORD}' noinherit`);
      await c.query(`grant organizer_app, organizer_auth to ${LOGIN}`);
    });

    const db = createDb(urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD }));
    app = await buildApp({
      config,
      db,
      now: () => NOW,
      keySet: jwks,
    });
    await app.ready();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    if (adminUrl) {
      await admin(adminUrl, async (c) => {
        await c.query(`drop database if exists ${DB_NAME} with (force)`);
        await c.query(`drop role if exists ${LOGIN}`);
      });
    }
  });

  async function setupSpace() {
    const alice = await auth('alice');
    const bob = await auth('bob');
    const viewer = await auth('viewer');
    const outsider = await auth('outsider');

    // ensure users exist
    await app.inject({ method: 'GET', url: '/api/me', headers: alice });
    await app.inject({ method: 'GET', url: '/api/me', headers: bob });
    await app.inject({ method: 'GET', url: '/api/me', headers: viewer });
    await app.inject({ method: 'GET', url: '/api/me', headers: outsider });

    const spaceRes = await app.inject({
      method: 'POST',
      url: '/api/spaces',
      headers: alice,
      payload: { name: 'Journal Space' },
    });
    const spaceId = spaceRes.json<{ id: string }>().id;

    // invite bob as editor, viewer as viewer
    for (const [hdr, role, email] of [
      [bob, 'editor', 'bob@example.com'],
      [viewer, 'viewer', 'viewer@example.com'],
    ] as const) {
      const inv = await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceId}/invites`,
        headers: alice,
        payload: { email, role },
      });
      expect(inv.statusCode).toBe(201);
      const token = inv.json<{ url: string }>().url.slice(`${WEB}/invite/`.length);
      const acc = await app.inject({
        method: 'POST',
        url: '/api/invites/accept',
        headers: hdr,
        payload: { token },
      });
      expect(acc.statusCode).toBe(200);
    }

    return { spaceId, alice, bob, viewer, outsider };
  }

  it('R7: one-off complete -> reopen -> complete sums time on latest completion', async () => {
    const { spaceId, alice } = await setupSpace();
    const tRes = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: alice,
      payload: { spaceId, title: 'One-off task', home: 'tasks' },
    });
    expect(tRes.statusCode).toBe(201);
    const task = tRes.json<{ id: string; version: number }>();

    // log 30m manual time
    const time1 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/log/time`,
      headers: alice,
      payload: {
        startedAt: '2027-01-01T09:00:00Z',
        endedAt: '2027-01-01T09:30:00Z',
        note: 'round 1',
      },
    });
    expect(time1.statusCode).toBe(201);
    expect(time1.json().entry.durationSeconds).toBe(1800);

    // complete
    const c1 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/complete`,
      headers: alice,
      payload: { baseVersion: task.version },
    });
    expect(c1.statusCode).toBe(200);
    expect(c1.json().task.status).toBe('done');
    expect(c1.json().entry.kind).toBe('completion');
    const v2 = c1.json().task.version;

    // reopen via PATCH
    const reopen = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}`,
      headers: alice,
      payload: { baseVersion: v2, status: 'in_progress' },
    });
    expect(reopen.statusCode).toBe(200);
    const v3 = reopen.json().version;

    // log another 20m
    const time2 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/log/time`,
      headers: alice,
      payload: {
        startedAt: '2027-01-01T10:00:00Z',
        endedAt: '2027-01-01T10:20:00Z',
        note: 'round 2',
      },
    });
    expect(time2.statusCode).toBe(201);

    // complete again
    const c2 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/complete`,
      headers: alice,
      payload: { baseVersion: v3 },
    });
    expect(c2.statusCode).toBe(200);

    // GET log: 1 counted completion, totalSeconds = 3000, unlinkedSeconds = 0
    const logRes = await app.inject({
      method: 'GET',
      url: `/api/tasks/${task.id}/log`,
      headers: alice,
    });
    expect(logRes.statusCode).toBe(200);
    const body = logRes.json();
    expect(body.stats.completions).toBe(1);
    expect(body.stats.totalSeconds).toBe(3000);
    expect(body.stats.unlinkedSeconds).toBe(0);
  });

  it('routine: 3 completions + close period + undo + zero-completion close', async () => {
    const { spaceId, alice } = await setupSpace();
    const rRes = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: alice,
      payload: {
        spaceId,
        title: 'Daily routine',
        home: 'tasks',
        dueDate: '2027-01-01',
        repeatRule: 'FREQ=DAILY',
        repeatMode: 'by_schedule',
      },
    });
    expect(rRes.statusCode).toBe(201);
    const routine = rRes.json<{ id: string; version: number }>();

    // 3 completions in the same period; due_date stays 2027-01-01
    let lastCompId = '';
    for (let i = 0; i < 3; i++) {
      const c = await app.inject({
        method: 'POST',
        url: `/api/tasks/${routine.id}/complete`,
        headers: alice,
        payload: { baseVersion: routine.version },
      });
      expect(c.statusCode).toBe(200);
      expect(c.json().task.dueDate).toBe('2027-01-01');
      lastCompId = c.json().entry.id;
    }

    // undo one routine completion
    const undoComp = await app.inject({
      method: 'POST',
      url: `/api/task-log/${lastCompId}/undo`,
      headers: alice,
      payload: {},
    });
    expect(undoComp.statusCode).toBe(200);
    expect(undoComp.json().entry.voidedAt).not.toBeNull();

    // close period
    const close1 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${routine.id}/close-period`,
      headers: alice,
      payload: { baseVersion: routine.version, nextDue: '2027-01-02' },
    });
    expect(close1.statusCode).toBe(200);
    expect(close1.json().task.dueDate).toBe('2027-01-02');
    expect(close1.json().entry.kind).toBe('period_closed');
    const closeEntryId = close1.json().entry.id;
    const vAfterClose = close1.json().task.version;

    // undo period close
    const undoClose = await app.inject({
      method: 'POST',
      url: `/api/task-log/${closeEntryId}/undo`,
      headers: alice,
      payload: { baseVersion: vAfterClose },
    });
    expect(undoClose.statusCode).toBe(200);
    expect(undoClose.json().task.dueDate).toBe('2027-01-01');
    const vAfterUndo = undoClose.json().task.version;

    // close period again (zero new completions)
    const close2 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${routine.id}/close-period`,
      headers: alice,
      payload: { baseVersion: vAfterUndo, nextDue: '2027-01-03' },
    });
    expect(close2.statusCode).toBe(200);
    expect(close2.json().task.dueDate).toBe('2027-01-03');
  });

  it('parallel timers, duplicate timer 409, stop timer, event time & duplicate 409', async () => {
    const { spaceId, alice, bob } = await setupSpace();
    const tRes = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: alice,
      payload: { spaceId, title: 'Timed task', home: 'tasks' },
    });
    const taskId = tRes.json<{ id: string }>().id;

    // alice starts timer
    const s1 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/timer/start`,
      headers: alice,
    });
    expect(s1.statusCode).toBe(201);
    const aliceTimerId = s1.json().entry.id;

    // alice duplicate timer -> 409
    const sDup = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/timer/start`,
      headers: alice,
    });
    expect(sDup.statusCode).toBe(409);
    expect(sDup.json().error).toBe('timer_already_running');

    // bob starts parallel timer on same task -> 201
    const sBob = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/timer/start`,
      headers: bob,
    });
    expect(sBob.statusCode).toBe(201);

    // alice stops her timer
    const stop1 = await app.inject({
      method: 'POST',
      url: `/api/task-log/${aliceTimerId}/stop`,
      headers: alice,
      payload: {},
    });
    expect(stop1.statusCode).toBe(200);
    expect(stop1.json().entry.endedAt).not.toBeNull();

    // create event and log its time
    const evRes = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: alice,
      payload: {
        spaceId,
        title: 'Work session',
        home: 'calendar',
        allDay: false,
        startLocal: '2027-01-01T14:00',
        endLocal: '2027-01-01T15:00',
        timezone: 'UTC',
      },
    });
    expect(evRes.statusCode).toBe(201);
    const eventId = evRes.json<{ id: string }>().id;

    const evLog = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/log-time`,
      headers: alice,
      payload: { taskId },
    });
    expect(evLog.statusCode).toBe(201);
    expect(evLog.json().entry.source).toBe('event');
    expect(evLog.json().entry.durationSeconds).toBe(3600);

    // duplicate event log -> 409
    const evDup = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/log-time`,
      headers: alice,
      payload: { taskId },
    });
    expect(evDup.statusCode).toBe(409);
    expect(evDup.json().error).toBe('event_already_logged');
  });

  it('PATCH/DELETE permissions, system entry note-only edit, viewer 403, outsider 404', async () => {
    const { spaceId, alice, bob, viewer, outsider } = await setupSpace();
    const tRes = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: alice,
      payload: { spaceId, title: 'Perms task', home: 'tasks' },
    });
    const task = tRes.json<{ id: string; version: number }>();

    // viewer cannot log time (403), outsider gets 404
    const vTime = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/log/time`,
      headers: viewer,
      payload: { startedAt: '2027-01-01T08:00:00Z', endedAt: '2027-01-01T08:15:00Z' },
    });
    expect(vTime.statusCode).toBe(403);

    const oLog = await app.inject({
      method: 'GET',
      url: `/api/tasks/${task.id}/log`,
      headers: outsider,
    });
    expect(oLog.statusCode).toBe(404);

    // alice logs time
    const aTime = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/log/time`,
      headers: alice,
      payload: { startedAt: '2027-01-01T08:00:00Z', endedAt: '2027-01-01T08:15:00Z' },
    });
    const timeId = aTime.json().entry.id;

    // bob cannot PATCH or DELETE alice's time entry
    const bPatch = await app.inject({
      method: 'PATCH',
      url: `/api/task-log/${timeId}`,
      headers: bob,
      payload: { note: 'hijack' },
    });
    expect(bPatch.statusCode).toBe(403);

    const bDel = await app.inject({
      method: 'DELETE',
      url: `/api/task-log/${timeId}`,
      headers: bob,
    });
    expect(bDel.statusCode).toBe(403);

    // alice can PATCH her own time entry
    const aPatch = await app.inject({
      method: 'PATCH',
      url: `/api/task-log/${timeId}`,
      headers: alice,
      payload: { note: 'my note' },
    });
    expect(aPatch.statusCode).toBe(200);
    expect(aPatch.json().entry.note).toBe('my note');

    // alice completes task -> system entry
    const comp = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/complete`,
      headers: alice,
      payload: { baseVersion: task.version },
    });
    const compId = comp.json().entry.id;

    // alice can PATCH note on system entry
    const sysNote = await app.inject({
      method: 'PATCH',
      url: `/api/task-log/${compId}`,
      headers: alice,
      payload: { note: 'done well' },
    });
    expect(sysNote.statusCode).toBe(200);
    expect(sysNote.json().entry.note).toBe('done well');

    // alice cannot PATCH non-note fields on system entry
    const sysNonNote = await app.inject({
      method: 'PATCH',
      url: `/api/task-log/${compId}`,
      headers: alice,
      payload: { startedAt: '2027-01-01T07:00:00Z' },
    });
    expect(sysNonNote.statusCode).toBe(403);

    // alice cannot DELETE system entry
    const sysDel = await app.inject({
      method: 'DELETE',
      url: `/api/task-log/${compId}`,
      headers: alice,
    });
    expect(sysDel.statusCode).toBe(403);

    // alice can DELETE her own time entry
    const aDel = await app.inject({
      method: 'DELETE',
      url: `/api/task-log/${timeId}`,
      headers: alice,
    });
    expect(aDel.statusCode).toBe(204);
  });
});
