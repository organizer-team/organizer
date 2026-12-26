import type { DB } from '@organizer/db';
import { createLocalJWKSet } from 'jose';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { createCollabServer, type CollabServer } from './collab.js';
import { loadConfig } from './config.js';

/** No database: DummyDriver answers every query with no rows (the readiness ping succeeds). */
function dummyDb(): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

let server: CollabServer | undefined;
afterEach(async () => {
  await server?.shutdown();
  server = undefined;
});

async function start(env: Record<string, string>, jwksReady?: () => boolean) {
  const config = loadConfig({
    DATABASE_URL: 'postgres://organizer_collab:x@localhost:5432/organizer',
    KEYCLOAK_ISSUER: 'https://auth.example.test/realms/test',
    COLLAB_PORT: '0',
    ...env,
  });
  server = createCollabServer({
    config,
    keySet: createLocalJWKSet({ keys: [] }),
    db: dummyDb(),
    address: '127.0.0.1',
    logger: pino({ level: 'silent' }),
    ...(jwksReady ? { jwksReady } : {}),
  });
  return `http://127.0.0.1:${await server.listen()}`;
}

describe('collab health endpoints', () => {
  it('/health and /health/ready carry APP_VERSION', async () => {
    const base = await start({ APP_VERSION: 'f00ba4' });
    for (const path of ['/health', '/health/ready']) {
      const res = await fetch(base + path);
      expect(res.status, path).toBe(200);
      expect(await res.json(), path).toEqual({ status: 'ok', version: 'f00ba4' });
    }
  });

  it('/health/ready answers 503 with the version (default dev) when not ready', async () => {
    const base = await start({}, () => false);
    const res = await fetch(`${base}/health/ready`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unavailable', version: 'dev' });
  });

  it('HEAD /health and /health/ready answer like GET without a body', async () => {
    const base = await start({ APP_VERSION: 'f00ba4' });
    for (const path of ['/health', '/health/ready']) {
      const get = await fetch(base + path);
      const getBody = await get.text();
      const head = await fetch(base + path, { method: 'HEAD' });
      expect(head.status, path).toBe(200);
      expect(head.headers.get('content-type'), path).toBe(get.headers.get('content-type'));
      expect(head.headers.get('content-length'), path).toBe(String(Buffer.byteLength(getBody)));
      expect(await head.text(), path).toBe('');
    }
  });

  it('HEAD /health/ready answers 503 when not ready, like GET', async () => {
    const base = await start({}, () => false);
    const get = await fetch(`${base}/health/ready`);
    const head = await fetch(`${base}/health/ready`, { method: 'HEAD' });
    expect(get.status).toBe(503);
    expect(head.status).toBe(503);
    expect(head.headers.get('content-length')).toBe(String((await get.text()).length));
    expect(await head.text()).toBe('');
  });

  it('HEAD of an unknown path stays 404', async () => {
    const base = await start({});
    const res = await fetch(`${base}/nope`, { method: 'HEAD' });
    expect(res.status).toBe(404);
  });
});
