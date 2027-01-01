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

const NOW = Date.parse('2026-06-10T12:00:00Z');

describe.skipIf(!adminUrl)('routines: repeating task creation and guards (real database)', () => {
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
    app = await buildApp({ config, db, now: () => NOW, keySet: jwks });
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

  it('creates a routine with default dueDate and refuses PATCH status=done (422 use_complete)', async () => {
    const alice = await auth('alice');
    await app.inject({ method: 'GET', url: '/api/me', headers: alice });
    const spaceRes = await app.inject({
      method: 'POST',
      url: '/api/spaces',
      headers: alice,
      payload: { name: 'Routines Space' },
    });
    const spaceId = spaceRes.json<{ id: string }>().id;

    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: alice,
      payload: {
        spaceId,
        title: 'Standup',
        home: 'tasks',
        repeatRule: 'FREQ=DAILY',
        repeatMode: 'by_schedule',
      },
    });
    expect(created.statusCode).toBe(201);
    const task = created.json();
    expect(task.dueDate).toBe('2026-06-10');
    expect(task.repeatStart).toBe('2026-06-10');

    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${task.id}`,
      headers: alice,
      payload: { baseVersion: task.version, status: 'done' },
    });
    expect(badPatch.statusCode).toBe(422);
    expect(badPatch.json().error).toBe('use_complete');
  });
});
