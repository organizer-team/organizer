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

const adminUrl = dbTestAdminUrl('time-logs.db.test.ts');
const DB_NAME = 'organizer_api_time_logs_test';
const LOGIN = 'organizer_api_time_logs_test_login';
const PASSWORD = 'organizer-api-time-logs-test-login';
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

describe.skipIf(!adminUrl)('time-logs routes (with PostgreSQL)', () => {
  let app: FastifyInstance;
  let privateKey: CryptoKey;
  let jwk: JWK;
  let aliceToken: string;
  let spaceId: string;

  async function sign(claims: JWTPayload): Promise<string> {
    return new SignJWT({
      azp: 'organizer',
      typ: 'Bearer',
      resource_access: { organizer: { roles: ['user'] } },
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISS)
      .setAudience('organizer')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
  }

  function auth(token: string) {
    return { authorization: `Bearer ${token}` };
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };

    const maint = urlFor(adminUrl!, 'postgres');
    await admin(maint, async (c) => {
      await c.query(
        `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
        [DB_NAME],
      );
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`create database ${DB_NAME}`);
      await c.query(`
        do $$ begin
          if not exists (select 1 from pg_roles where rolname = '${LOGIN}') then
            create role ${LOGIN} login password '${PASSWORD}' noinherit;
          else
            alter role ${LOGIN} with login password '${PASSWORD}' noinherit;
          end if;
        end $$;
      `);
    });

    const schemaSql = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    await admin(urlFor(adminUrl!, DB_NAME), async (c) => {
      await c.query(schemaSql);
      await c.query(`grant organizer_app, organizer_auth to ${LOGIN}`);
    });

    const db = createDb(urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD }));
    const config = loadConfig({
      DATABASE_URL: urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD }),
      OIDC_ISSUER: ISS,
      OIDC_AUDIENCE: 'organizer',
      WEB_ORIGIN: WEB,
      WEB_BASE_URL: WEB,
      PORT: '0',
    });
    app = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db,
    });

    aliceToken = await sign({
      sub: 'alice-sub',
      email: 'alice@example.test',
      email_verified: true,
      name: 'Alice',
    });

    const spacesRes = await app.inject({
      method: 'GET',
      url: '/api/spaces',
      headers: auth(aliceToken),
    });
    expect(spacesRes.statusCode).toBe(200);
    spaceId = (spacesRes.json() as { spaces: Array<{ id: string }> }).spaces[0]!.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (adminUrl) {
      const maint = urlFor(adminUrl, 'postgres');
      await admin(maint, async (c) => {
        await c.query(
          `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
          [DB_NAME],
        );
        await c.query(`drop database if exists ${DB_NAME}`);
      });
    }
  });

  it('creates, lists, updates, and deletes task time logs', async () => {
    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: auth(aliceToken),
      payload: { spaceId, title: 'Write Stage 8', home: 'tasks' },
    });
    expect(taskRes.statusCode).toBe(201);
    const taskId = (taskRes.json() as { id: string }).id;

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/time-logs`,
      headers: auth(aliceToken),
      payload: {
        startedAt: '2026-12-30T09:00:00Z',
        endedAt: '2026-12-30T10:30:00Z',
        note: 'First session',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as { id: string; durationSeconds: number; note: string };
    expect(created.durationSeconds).toBe(5400);
    expect(created.note).toBe('First session');

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/tasks/${taskId}/time-logs`,
      headers: auth(aliceToken),
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json() as {
      logs: Array<{ id: string }>;
      totalDurationSeconds: number;
    };
    expect(listBody.logs).toHaveLength(1);
    expect(listBody.totalDurationSeconds).toBe(5400);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/time-logs/${created.id}`,
      headers: auth(aliceToken),
      payload: {
        endedAt: '2026-12-30T11:00:00Z',
        note: 'Extended session',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = patchRes.json() as { durationSeconds: number; note: string };
    expect(patched.durationSeconds).toBe(7200);
    expect(patched.note).toBe('Extended session');

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/time-logs/${created.id}`,
      headers: auth(aliceToken),
    });
    expect(delRes.statusCode).toBe(204);

    const delAgain = await app.inject({
      method: 'DELETE',
      url: `/api/time-logs/${created.id}`,
      headers: auth(aliceToken),
    });
    expect(delAgain.statusCode).toBe(404);
  });

  it('enforces strict 1-to-1 event <-> task time logging', async () => {
    const task1Res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: auth(aliceToken),
      payload: { spaceId, title: 'Task A', home: 'tasks' },
    });
    const task1Id = (task1Res.json() as { id: string }).id;

    const task2Res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: auth(aliceToken),
      payload: { spaceId, title: 'Task B', home: 'tasks' },
    });
    const task2Id = (task2Res.json() as { id: string }).id;

    const eventRes = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: auth(aliceToken),
      payload: {
        spaceId,
        title: 'Focus Block',
        home: 'calendar',
        allDay: false,
        startLocal: '2026-12-30T14:00',
        endLocal: '2026-12-30T15:00',
        timezone: 'UTC',
      },
    });
    expect(eventRes.statusCode).toBe(201);
    const eventId = (eventRes.json() as { id: string }).id;

    // Initially no linked time log
    const getEmpty = await app.inject({
      method: 'GET',
      url: `/api/events/${eventId}/time-log`,
      headers: auth(aliceToken),
    });
    expect(getEmpty.statusCode).toBe(200);
    expect(getEmpty.json()).toEqual({ log: null });

    // Link event to task 1
    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/time-log`,
      headers: auth(aliceToken),
      payload: { taskId: task1Id, note: 'Logged from calendar' },
    });
    expect(linkRes.statusCode).toBe(201);
    const linked = linkRes.json() as {
      eventId: string;
      taskId: string;
      durationSeconds: number;
      eventTitle: string;
      taskTitle: string;
    };
    expect(linked.eventId).toBe(eventId);
    expect(linked.taskId).toBe(task1Id);
    expect(linked.durationSeconds).toBe(3600);
    expect(linked.eventTitle).toBe('Focus Block');
    expect(linked.taskTitle).toBe('Task A');

    // Linking same event to task 2 must return 409 event_already_logged
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/time-log`,
      headers: auth(aliceToken),
      payload: { taskId: task2Id },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json()).toEqual({
      error: {
        code: 'event_already_logged',
        message: 'Calendar event is already logged to a task',
      },
    });

    // GET /api/events/:eventId/time-log returns the linked log
    const getLinked = await app.inject({
      method: 'GET',
      url: `/api/events/${eventId}/time-log`,
      headers: auth(aliceToken),
    });
    expect(getLinked.statusCode).toBe(200);
    expect((getLinked.json() as { log: { taskId: string } }).log.taskId).toBe(task1Id);

    // Unlink event
    const unlinkRes = await app.inject({
      method: 'DELETE',
      url: `/api/events/${eventId}/time-log`,
      headers: auth(aliceToken),
    });
    expect(unlinkRes.statusCode).toBe(204);

    // Now GET returns null again
    const getAfterUnlink = await app.inject({
      method: 'GET',
      url: `/api/events/${eventId}/time-log`,
      headers: auth(aliceToken),
    });
    expect(getAfterUnlink.statusCode).toBe(200);
    expect(getAfterUnlink.json()).toEqual({ log: null });
  });

  it('auto-links time logs on completion, aggregates durationSeconds, and validates completionId', async () => {
    const task1Res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: auth(aliceToken),
      payload: { spaceId, title: 'One-off tracked', home: 'tasks' },
    });
    expect(task1Res.statusCode).toBe(201);
    const task1 = task1Res.json() as { id: string; version: number };

    const task2Res = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: auth(aliceToken),
      payload: { spaceId, title: 'Other task', home: 'tasks' },
    });
    const task2Id = (task2Res.json() as { id: string }).id;

    // Log 30m before completing
    const logRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task1.id}/time-logs`,
      headers: auth(aliceToken),
      payload: {
        startedAt: '2027-01-01T09:00:00Z',
        endedAt: '2027-01-01T09:30:00Z',
        note: 'Prep work',
      },
    });
    expect(logRes.statusCode).toBe(201);
    const log = logRes.json() as { id: string; completionId: string | null };
    expect(log.completionId).toBeNull();

    // Complete one-off task
    const today = new Date().toISOString().slice(0, 10);
    const completeRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task1.id}/complete`,
      headers: auth(aliceToken),
      payload: { baseVersion: task1.version, completedOn: today },
    });
    expect(completeRes.statusCode).toBe(200);
    const completed = completeRes.json() as {
      task: { completionsCount: number; lastCompletedAt: string | null };
      completion: { id: string; durationSeconds: number; timeLogCount: number } | null;
    };
    expect(completed.task.completionsCount).toBe(1);
    expect(completed.task.lastCompletedAt).not.toBeNull();
    expect(completed.completion).not.toBeNull();
    expect(completed.completion!.durationSeconds).toBe(1800);
    expect(completed.completion!.timeLogCount).toBe(1);

    // Completions list returns aggregated durationSeconds and timeLogCount
    const compListRes = await app.inject({
      method: 'GET',
      url: `/api/tasks/${task1.id}/completions`,
      headers: auth(aliceToken),
    });
    expect(compListRes.statusCode).toBe(200);
    const compList = compListRes.json() as {
      items: { id: string; durationSeconds: number; timeLogCount: number }[];
    };
    expect(compList.items).toHaveLength(1);
    expect(compList.items[0]!.durationSeconds).toBe(1800);
    expect(compList.items[0]!.timeLogCount).toBe(1);

    // Manual unlink via PATCH
    const unlinkPatch = await app.inject({
      method: 'PATCH',
      url: `/api/time-logs/${log.id}`,
      headers: auth(aliceToken),
      payload: { completionId: null },
    });
    expect(unlinkPatch.statusCode).toBe(200);
    expect((unlinkPatch.json() as { completionId: string | null }).completionId).toBeNull();

    // Cross-task completionId rejected with 422
    const crossTaskRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${task2Id}/time-logs`,
      headers: auth(aliceToken),
      payload: {
        startedAt: '2027-01-01T10:00:00Z',
        endedAt: '2027-01-01T10:15:00Z',
        completionId: completed.completion!.id,
      },
    });
    expect(crossTaskRes.statusCode).toBe(422);
  });
});
