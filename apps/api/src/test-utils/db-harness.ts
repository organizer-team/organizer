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
import { expect } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';

/**
 * A scratch database with db/schema.sql, an API login (organizer_app, organizer_auth) and the app on it,
 * with locally minted tokens (the pattern of every `*.db.test.ts`). `adminUrl` is the superuser URL of
 * a scratch server (`dbTestAdminUrl`); never DATABASE_URL.
 */
export interface DbHarness {
  app: FastifyInstance;
  q: (text: string, params?: unknown[]) => Promise<pg.QueryResult>;
  mint: (name: string) => Promise<string>;
  call: (
    method: string,
    url: string,
    token: string,
    body?: unknown,
  ) => Promise<{ statusCode: number; json: () => unknown; body: string }>;
  team: (prefix: string) => Promise<Team>;
  /** The superuser URL of the scratch database (raw sessions of two-session tests). */
  dbUrl: string;
  close: () => Promise<void>;
}

export interface Team {
  owner: string;
  editor: string;
  viewer: string;
  space: string;
  ownerId: string;
  editorId: string;
  viewerId: string;
}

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

export async function startDbHarness(
  adminUrl: string,
  dbName: string,
  now?: () => number,
): Promise<DbHarness> {
  const login = `${dbName}_login`;
  const password = `${dbName}-password`;
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  const keys = await generateKeyPair('RS256', { extractable: true });
  const privateKey: CryptoKey = keys.privateKey;
  const jwk: JWK = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const schema = await readFile(new URL('../../../../db/schema.sql', import.meta.url), 'utf8');
  await admin(adminUrl, async (c) => {
    await c.query(`drop database if exists ${dbName}`);
    await c.query(`create database ${dbName}`);
  });
  await admin(urlFor(adminUrl, dbName), async (c) => {
    await c.query(schema);
    await c.query(`do $$ begin
      if not exists (select from pg_roles where rolname = '${login}') then
        create role ${login} login password '${password}';
      end if; end $$`);
    await c.query(`grant organizer_app, organizer_auth to ${login} with inherit false`);
  });
  const app = await buildApp({
    config,
    keySet: createLocalJWKSet({ keys: [jwk] }),
    db: createDb(urlFor(adminUrl, dbName, { name: login, password })),
    ...(now ? { now } : {}),
  });

  const q = (text: string, params: unknown[] = []) =>
    admin(urlFor(adminUrl, dbName), (c) => c.query(text, params));

  async function mint(name: string) {
    const t = Math.floor(Date.now() / 1000);
    const claims: JWTPayload = {
      iss: ISS,
      aud: ['organizer'],
      azp: 'organizer',
      resource_access: { organizer: { roles: ['user'] } },
      typ: 'Bearer',
      sub: `sub-${name}`,
      email: `${name}@example.com`,
      email_verified: true,
      name,
      iat: t,
      exp: t + 300,
    };
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
  }

  const call: DbHarness['call'] = (method, url, token, body) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { payload: body as object }),
    });

  const me = async (t: string) => ((await call('GET', '/api/me', t)).json() as { id: string }).id;

  async function team(prefix: string): Promise<Team> {
    const owner = await mint(`${prefix}-owner`);
    const editor = await mint(`${prefix}-editor`);
    const viewer = await mint(`${prefix}-viewer`);
    const res = await call('POST', '/api/spaces', owner, { name: `${prefix} space` });
    expect(res.statusCode).toBe(201);
    const space = (res.json() as { id: string }).id;
    for (const [t, role] of [
      [editor, 'editor'],
      [viewer, 'viewer'],
    ] as const) {
      const inv = await call('POST', `/api/spaces/${space}/invites`, owner, {
        email: `${prefix}-${role}@example.com`,
        role,
      });
      expect(inv.statusCode).toBe(201);
      const token = (inv.json() as { url: string }).url.slice(`${WEB}/invite/`.length);
      expect((await call('POST', '/api/invites/accept', t, { token })).statusCode).toBe(200);
    }
    return {
      owner,
      editor,
      viewer,
      space,
      ownerId: await me(owner),
      editorId: await me(editor),
      viewerId: await me(viewer),
    };
  }

  return {
    app,
    q,
    mint,
    call,
    team,
    dbUrl: urlFor(adminUrl, dbName),
    async close() {
      await app.close();
      await admin(adminUrl, async (c) => {
        await c.query(`drop database if exists ${dbName}`);
        await c.query(`drop role if exists ${login}`);
      });
    },
  };
}
