import { readFile } from 'node:fs/promises';
import { createDb, type DB } from '@organizer/db';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet } from 'jose';
import { sql, type Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { fakeDb } from './test-utils/fake-db.js';
import { dbTestAdminUrl } from '@organizer/db/test-gate';

const config = loadConfig({
  OIDC_ISSUER: 'https://auth.example.test/realms/test',
  DATABASE_URL: 'postgres://organizer_app:x@localhost:5432/organizer',
  WEB_BASE_URL: 'https://web.example.test',
});
const keySet = createLocalJWKSet({ keys: [] });

describe('health endpoints with a fake db', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  // UptimeRobot's free plan checks with HEAD: Fastify's exposeHeadRoutes adds a HEAD route for each
  // GET, which keeps `config.public`, so no token is needed.
  it('HEAD of every health URL answers like GET (status, headers), without a body', async () => {
    app = await buildApp({ config, keySet, db: fakeDb() });
    for (const url of ['/health', '/health/ready', '/api/health', '/api/health/ready']) {
      const get = await app.inject({ method: 'GET', url });
      const head = await app.inject({ method: 'HEAD', url });
      expect(head.statusCode, url).toBe(200);
      expect(head.headers['content-type'], url).toBe(get.headers['content-type']);
      expect(head.headers['content-length'], url).toBe(get.headers['content-length']);
      expect(head.body, url).toBe('');
    }
  });

  it('HEAD of the readiness URLs answers 503 when the query fails, like GET', async () => {
    app = await buildApp({ config, keySet, db: fakeDb({ mode: 'failing' }) });
    for (const url of ['/health/ready', '/api/health/ready']) {
      const get = await app.inject({ method: 'GET', url });
      const head = await app.inject({ method: 'HEAD', url });
      expect(get.statusCode, url).toBe(503);
      expect(head.statusCode, url).toBe(503);
      expect(head.headers['content-length'], url).toBe(get.headers['content-length']);
      expect(head.body, url).toBe('');
    }
  });

  it('HEAD of a protected or unknown route without a token stays 401', async () => {
    app = await buildApp({ config, keySet, db: fakeDb() });
    for (const url of ['/api/me', '/api/nope']) {
      const res = await app.inject({ method: 'HEAD', url });
      expect(res.statusCode, url).toBe(401);
    }
  });

  it('GET /health answers 200 without touching the db', async () => {
    let queries = 0;
    app = await buildApp({ config, keySet, db: fakeDb({ onQuery: () => queries++ }) });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', version: 'dev' });
    expect(queries).toBe(0);
    await app.inject({ method: 'GET', url: '/health/ready' });
    expect(queries).toBeGreaterThanOrEqual(1);
  });

  it('GET /api/health and /api/health/ready are public aliases carrying APP_VERSION', async () => {
    const versioned = loadConfig({
      OIDC_ISSUER: 'https://auth.example.test/realms/test',
      DATABASE_URL: 'postgres://organizer_app:x@localhost:5432/organizer',
      WEB_BASE_URL: 'https://web.example.test',
      APP_VERSION: '0123abc',
    });
    app = await buildApp({ config: versioned, keySet, db: fakeDb() });
    for (const url of ['/health', '/health/ready', '/api/health', '/api/health/ready']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.json(), url).toEqual({ status: 'ok', version: '0123abc' });
    }
  });

  it('GET /api/health/ready answers 503 with the version when the query fails', async () => {
    app = await buildApp({ config, keySet, db: fakeDb({ mode: 'failing' }) });
    const res = await app.inject({ method: 'GET', url: '/api/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable', version: 'dev' });
  });

  it('GET /health/ready answers 200 when the query succeeds (no token needed)', async () => {
    app = await buildApp({ config, keySet, db: fakeDb() });
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', version: 'dev' });
  });

  it('GET /health/ready answers 503 and logs a warning when the query fails', async () => {
    const lines: string[] = [];
    app = await buildApp({
      config,
      keySet,
      db: fakeDb({ mode: 'failing' }),
      logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } },
    });
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable', version: 'dev' });
    expect(res.body).not.toContain('connection refused');
    const entries = lines.map(
      (l) => JSON.parse(l) as { level: number; err?: { message?: string } },
    );
    expect(entries.some((e) => e.level === 40 && e.err?.message === 'connection refused')).toBe(
      true,
    );
  });

  it('GET /health/ready answers 503 and logs a warning when the query hangs', async () => {
    const lines: string[] = [];
    app = await buildApp({
      config,
      keySet,
      db: fakeDb({ mode: 'hanging' }),
      readyTimeoutMs: 20,
      logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } },
    });
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable', version: 'dev' });
    const entries = lines.map(
      (l) => JSON.parse(l) as { level: number; err?: { message?: string } },
    );
    expect(entries.some((e) => e.level === 40 && /timed out/.test(e.err?.message ?? ''))).toBe(
      true,
    );
  });

  it('app.close() destroys the db', async () => {
    const db = fakeDb();
    const destroy = vi.spyOn(db, 'destroy');
    const a = await buildApp({ config, keySet, db });
    expect(destroy).not.toHaveBeenCalled();
    await a.close();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('ready.test.ts');
const DB_NAME = 'organizer_api_ready_test';

function urlFor(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function admin(url: string, run: (client: pg.Client) => Promise<unknown>): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await run(client);
  } finally {
    await client.end();
  }
}

describe.skipIf(!adminUrl)('GET /health/ready against a real database', () => {
  let db: Kysely<DB>;
  let app: FastifyInstance | undefined;
  const poolErrors: Error[] = [];

  beforeAll(async () => {
    const url = adminUrl!;
    const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
    await admin(url, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`create database ${DB_NAME}`);
    });
    await admin(urlFor(url, DB_NAME), (c) => c.query(schema));
    db = createDb(urlFor(url, DB_NAME), { onPoolError: (err) => poolErrors.push(err) });
  });

  afterAll(async () => {
    // app.close() destroys db; destroy it directly only if the app was never built.
    if (app) await app.close();
    else await db?.destroy();
    await admin(adminUrl!, (c) => c.query(`drop database if exists ${DB_NAME}`));
  });

  it('runs a typed query and answers 200', async () => {
    // As organizer_app, so RLS applies as in production.
    const rows = await db.transaction().execute(async (trx) => {
      await sql`set local role organizer_app`.execute(trx);
      return trx.selectFrom('registry').select('id').execute();
    });
    expect(rows).toEqual([]);
    app = await buildApp({ config, keySet, db });
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', version: 'dev' });
  });

  it('survives an idle connection being terminated and answers 200 after reconnect', async () => {
    app ??= await buildApp({ config, keySet, db });
    // Make sure the pool holds an idle client, then kill its backend.
    await app.inject({ method: 'GET', url: '/health/ready' });
    await admin(adminUrl!, (c) =>
      c.query(
        'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
        [DB_NAME],
      ),
    );
    await expect.poll(() => poolErrors.length, { timeout: 5000 }).toBeGreaterThan(0);
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
  });
});
