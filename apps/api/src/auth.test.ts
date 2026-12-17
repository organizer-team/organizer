import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
  type CryptoKey,
} from 'jose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, redactUrl } from './app.js';
import { loadConfig } from './config.js';
import type { AuthUser } from '@organizer/auth';
import { UserForbiddenError } from './plugins/auth.js';
import { fakeDb } from './test-utils/fake-db.js';

// Tokens are minted locally: RSA keys from jose, a local JWKS, SignJWT. No network
// except a loopback JWKS server in the key-rotation test.
const ISS = 'https://auth.example.test/realms/test';
const DB_URL = 'postgres://organizer_app:x@localhost:5432/organizer';
const WEB = 'https://web.example.test';
const config = loadConfig({ WEB_BASE_URL: WEB, OIDC_ISSUER: ISS, DATABASE_URL: DB_URL });

interface Key {
  kid: string;
  privateKey: CryptoKey;
  jwk: JWK;
}

async function makeKey(kid: string): Promise<Key> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  return {
    kid,
    privateKey,
    jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' },
  };
}

let key: Key;
let otherKey: Key;
let app: FastifyInstance;
/** Callers passed to the resolver stub. */
const resolved: AuthUser[] = [];
/** Stands in for the db-backed resolver: no SQL in these tests. */
const resolveStub = async (u: AuthUser) => {
  resolved.push(u);
  return { id: `id-${u.sub}`, sub: u.sub };
};
/** A protected test route that echoes request.user without touching the db. */
const WHOAMI = '/test/whoami';
function addWhoami(a: FastifyInstance) {
  a.get(WHOAMI, async (request) => request.user);
}

/** A Keycloak-like access token; `overrides` replace claims (undefined removes one). */
async function mint(
  overrides: JWTPayload = {},
  signWith: Key = key,
  kid = key.kid,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: JWTPayload = {
    iss: ISS,
    aud: ['organizer', 'account'],
    azp: 'organizer',
    typ: 'Bearer',
    sub: 'user-1',
    email: 'ann@example.com',
    email_verified: true,
    name: 'Ann Smith',
    preferred_username: 'ann',
    iat: now,
    exp: now + 300,
    ...overrides,
  };
  for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
  return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid }).sign(signWith.privateKey);
}

function me(authorization?: string, url = WHOAMI) {
  return app.inject({
    method: 'GET',
    url,
    headers: authorization === undefined ? {} : { authorization },
  });
}

async function expect401(authorization: string | undefined, token?: string, url?: string) {
  const res = await me(authorization, url);
  expect(res.statusCode).toBe(401);
  expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
  expect(res.json()).toEqual({ error: 'unauthorized' });
  if (token) expect(res.body).not.toContain(token);
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

beforeAll(async () => {
  key = await makeKey('k1');
  otherKey = await makeKey('k1'); // same kid, different key
  app = await buildApp({
    config,
    keySet: createLocalJWKSet({ keys: [key.jwk] }),
    db: fakeDb(),
    resolveUser: resolveStub,
  });
  addWhoami(app);
});

afterAll(async () => {
  await app.close();
});

describe('auth on protected routes', () => {
  it('valid token -> 200 with the resolved user', async () => {
    resolved.length = 0;
    const res = await me(`Bearer ${await mint()}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: 'id-user-1', sub: 'user-1' });
    expect(resolved).toEqual([
      {
        sub: 'user-1',
        email: 'ann@example.com',
        emailVerified: true,
        name: 'Ann Smith',
        username: 'ann',
      },
    ]);
  });

  it('an invalid token never reaches the resolver', async () => {
    resolved.length = 0;
    await expect401(`Bearer ${await mint({ aud: ['account'] })}`);
    await expect401(undefined);
    expect(resolved).toEqual([]);
  });

  it('accepts a lower-case bearer scheme', async () => {
    expect((await me(`bearer ${await mint()}`)).statusCode).toBe(200);
  });

  it('missing Authorization header -> 401', async () => {
    await expect401(undefined);
  });

  it('wrong scheme (Basic) -> 401', async () => {
    await expect401('Basic dXNlcjpwYXNz');
  });

  it('two tokens in the header -> 401', async () => {
    const t = await mint();
    await expect401(`Bearer ${t} ${t}`, t);
  });

  it('token in the query string is ignored -> 401', async () => {
    const t = await mint();
    await expect401(undefined, t, `/api/me?access_token=${t}`);
  });

  it('exp 10 s in the past is accepted within the 30 s tolerance', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await me(`Bearer ${await mint({ iat: now - 300, exp: now - 10 })}`)).statusCode).toBe(
      200,
    );
  });

  it('nbf 10 s in the future is accepted within the 30 s tolerance', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await me(`Bearer ${await mint({ nbf: now + 10 })}`)).statusCode).toBe(200);
  });

  it('bad signature (other key, same kid) -> 401', async () => {
    const t = await mint({}, otherKey, 'k1');
    await expect401(`Bearer ${t}`, t);
  });

  it('wrong issuer -> 401', async () => {
    const t = await mint({ iss: 'https://evil.example.test/realms/test' });
    await expect401(`Bearer ${t}`, t);
  });

  it('expired -> 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = await mint({ iat: now - 600, exp: now - 60 });
    await expect401(`Bearer ${t}`, t);
  });

  it('nbf in the future beyond tolerance -> 401', async () => {
    const t = await mint({ nbf: Math.floor(Date.now() / 1000) + 120 });
    await expect401(`Bearer ${t}`, t);
  });

  it('missing aud -> 401', async () => {
    const t = await mint({ aud: undefined });
    await expect401(`Bearer ${t}`, t);
  });

  it('aud without organizer -> 401', async () => {
    const t = await mint({ aud: ['account'] });
    await expect401(`Bearer ${t}`, t);
  });

  it('aud array ["organizer","account"] accepted', async () => {
    expect((await me(`Bearer ${await mint({ aud: ['organizer', 'account'] })}`)).statusCode).toBe(
      200,
    );
  });

  it('aud string "organizer" accepted', async () => {
    expect((await me(`Bearer ${await mint({ aud: 'organizer' })}`)).statusCode).toBe(200);
  });

  it('wrong azp -> 401', async () => {
    const t = await mint({ azp: 'other-client' });
    await expect401(`Bearer ${t}`, t);
  });

  it('missing sub -> 401', async () => {
    const t = await mint({ sub: undefined });
    await expect401(`Bearer ${t}`, t);
  });

  it('alg none (unsigned) -> 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
      iss: ISS,
      aud: 'organizer',
      azp: 'organizer',
      sub: 'user-1',
      iat: now,
      exp: now + 300,
    })}.`;
    await expect401(`Bearer ${t}`, t);
  });

  it('HS256 token -> 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = await new SignJWT({ azp: 'organizer' })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setIssuer(ISS)
      .setAudience('organizer')
      .setSubject('user-1')
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(new TextEncoder().encode('a-shared-secret-of-at-least-32-bytes!!'));
    await expect401(`Bearer ${t}`, t);
  });

  it('typ "ID" -> 401', async () => {
    const t = await mint({ typ: 'ID' });
    await expect401(`Bearer ${t}`, t);
  });

  it('unknown route: 401 without a token, 404 with one', async () => {
    expect((await app.inject({ method: 'GET', url: '/nope' })).statusCode).toBe(401);
    const res = await app.inject({
      method: 'GET',
      url: '/nope',
      headers: { authorization: `Bearer ${await mint()}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('user resolution in the auth hook', () => {
  let other: FastifyInstance | undefined;
  afterEach(async () => {
    await other?.close();
    other = undefined;
  });

  it('UserForbiddenError codes: missing_email and account_deleted keep their code, others forbidden', async () => {
    for (const [err, code] of [
      [new UserForbiddenError('missing_email_claim', 'missing_email'), 'missing_email'],
      [new UserForbiddenError('account_deleted', 'account_deleted'), 'account_deleted'],
      [new UserForbiddenError('something_else'), 'forbidden'],
    ] as const) {
      const one = await buildApp({
        config,
        keySet: createLocalJWKSet({ keys: [key.jwk] }),
        db: fakeDb(),
        resolveUser: async () => {
          throw err;
        },
      });
      const res = await one.inject({
        method: 'GET',
        url: '/api/me',
        headers: { authorization: `Bearer ${await mint()}` },
      });
      await one.close();
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: code });
    }
  });

  it('UserForbiddenError -> 403 {"error":"forbidden"}, logged at warn', async () => {
    const lines: string[] = [];
    other = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [key.jwk] }),
      db: fakeDb(),
      resolveUser: async () => {
        throw new UserForbiddenError('not_allowed');
      },
      logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } },
    });
    const res = await other.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${await mint()}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden' });
    const entries = lines.map((l) => JSON.parse(l) as { level: number; reason?: string });
    expect(entries.some((e) => e.level === 40 && e.reason === 'not_allowed')).toBe(true);
  });

  it('an invite token in the URL never reaches the log (req serializer)', async () => {
    const lines: string[] = [];
    other = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [key.jwk] }),
      db: fakeDb(),
      resolveUser: async () => ({ id: '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d', sub: 'sub-log' }),
      logger: { level: 'debug', stream: { write: (line: string) => void lines.push(line) } },
    });
    const inviteToken = 'SECRETinviteTOKEN0123456789abcdefghijklmnop';
    const auth = { authorization: `Bearer ${await mint()}` };
    await other.inject({ method: 'GET', url: `/api/invites/${inviteToken}`, headers: auth });
    await other.inject({ method: 'GET', url: `/api/invites/${inviteToken}?x=1`, headers: auth });
    await other.inject({ method: 'GET', url: `/api/invites/${inviteToken}` });
    await other.inject({ method: 'POST', url: '/api/invites/accept', headers: auth, payload: {} });
    const all = lines.join('');
    expect(all).not.toContain(inviteToken);
    const urls = lines
      .map((l) => (JSON.parse(l) as { req?: { url?: string } }).req?.url)
      .filter((u) => u !== undefined);
    expect(urls).toContain('/api/invites/[redacted]');
    expect(urls).toContain('/api/invites/accept');
  });

  it('redactUrl: /api/invites/<anything but accept> is redacted', () => {
    expect(redactUrl('/api/invites/abc')).toBe('/api/invites/[redacted]');
    expect(redactUrl('/api/invites/abc?q=1')).toBe('/api/invites/[redacted]');
    expect(redactUrl('/api/invites/acceptX')).toBe('/api/invites/[redacted]');
    expect(redactUrl('/api/invites/accept/x')).toBe('/api/invites/[redacted]');
    expect(redactUrl('/api/invites/accept')).toBe('/api/invites/accept');
    expect(redactUrl('/api/invites/accept?x=1')).toBe('/api/invites/accept?x=1');
    expect(redactUrl('/api/spaces/x/invites/y')).toBe('/api/spaces/x/invites/y');
  });

  it('the default resolver answers 403 missing_email for a token without email, without a query', async () => {
    let queries = 0;
    other = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [key.jwk] }),
      db: fakeDb({ onQuery: () => queries++ }),
    });
    const res = await other.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${await mint({ email: undefined })}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'missing_email' });
    expect(queries).toBe(0);
  });

  it('a database failure during resolution -> 500, not 401', async () => {
    other = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [key.jwk] }),
      db: fakeDb({ mode: 'failing' }),
    });
    const res = await other.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${await mint()}` },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal' });
    expect(res.body).not.toContain('connection refused');
    expect(res.headers['www-authenticate']).toBeUndefined();
  });
});

describe('error handler', () => {
  it('keeps 4xx: invalid JSON body -> 400 with Fastify default body', async () => {
    const a = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [key.jwk] }),
      db: fakeDb(),
      resolveUser: resolveStub,
    });
    a.post('/test/echo', async (request) => request.body);
    a.get('/test/bad-request', async () => {
      throw Object.assign(new Error('bad input'), { statusCode: 400 });
    });
    try {
      const auth = { authorization: `Bearer ${await mint()}` };
      const res = await a.inject({
        method: 'POST',
        url: '/test/echo',
        headers: { ...auth, 'content-type': 'application/json' },
        payload: '{not json',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ statusCode: 400, code: 'FST_ERR_CTP_INVALID_JSON_BODY' });
      const thrown = await a.inject({ method: 'GET', url: '/test/bad-request', headers: auth });
      expect(thrown.statusCode).toBe(400);
      expect(thrown.json()).toMatchObject({ statusCode: 400, message: 'bad input' });
    } finally {
      await a.close();
    }
  });
});

describe('public routes', () => {
  it('GET /health works without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /api/client-config works without a token and answers the configured versions', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/client-config' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      minVersion: { ios: '0.0.0', android: '0.0.0' },
      latestVersion: { ios: '0.0.0', android: '0.0.0' },
    });
    const cfg = loadConfig({
      WEB_BASE_URL: WEB,
      OIDC_ISSUER: ISS,
      DATABASE_URL: DB_URL,
      MIN_CLIENT_VERSION_IOS: '1.2.0',
      MIN_CLIENT_VERSION_ANDROID: '1.1.0',
      LATEST_CLIENT_VERSION_IOS: '1.10.0',
      LATEST_CLIENT_VERSION_ANDROID: '1.1.0',
    });
    const one = await buildApp({
      config: cfg,
      keySet: createLocalJWKSet({ keys: [key.jwk] }),
      db: fakeDb(),
    });
    const r = await one.inject({ method: 'GET', url: '/api/client-config' });
    await one.close();
    expect(r.json()).toEqual({
      minVersion: { ios: '1.2.0', android: '1.1.0' },
      latestVersion: { ios: '1.10.0', android: '1.1.0' },
    });
  });
});

describe('key rotation', () => {
  let server: Server;
  let rotApp: FastifyInstance;
  afterEach(async () => {
    await rotApp?.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('picks up a new kid from the JWKS endpoint without rebuilding the app', async () => {
    let served: JWK[] = [key.jwk];
    let fetches = 0;
    server = createServer((_req, res) => {
      fetches++;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: served }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    // jose refetches on an unknown kid, but at most once per cooldownDuration
    // (default 30 s); 0 here so the test needs no wait.
    const keySet = createRemoteJWKSet(new URL(`http://127.0.0.1:${port}/certs`), {
      cooldownDuration: 0,
    });
    rotApp = await buildApp({ config, keySet, db: fakeDb(), resolveUser: resolveStub });
    addWhoami(rotApp);
    const call = async (t: string) =>
      (
        await rotApp.inject({
          method: 'GET',
          url: WHOAMI,
          headers: { authorization: `Bearer ${t}` },
        })
      ).statusCode;

    expect(await call(await mint())).toBe(200);
    const newKey = await makeKey('k2');
    served = [key.jwk, newKey.jwk];
    expect(await call(await mint({}, newKey, 'k2'))).toBe(200);
    expect(fetches).toBe(2);
  });
});

describe('key set fetch failure', () => {
  let server: Server;
  let failApp: FastifyInstance;
  afterEach(async () => {
    await failApp?.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('answers 401, logs a warning and never logs the token', async () => {
    // The JWKS endpoint returns HTTP 500: jose throws a generic JOSEError,
    // which the verifier reports as jwks_fetch_failed (a server-side fault).
    server = createServer((_req, res) => {
      res.statusCode = 500;
      res.end('boom');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const lines: string[] = [];
    failApp = await buildApp({
      config,
      keySet: createRemoteJWKSet(new URL(`http://127.0.0.1:${port}/certs`)),
      db: fakeDb(),
      logger: { level: 'debug', stream: { write: (line: string) => void lines.push(line) } },
    });
    const token = await mint();
    const res = await failApp.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
    const entries = lines.map((l) => JSON.parse(l) as { level: number; reason?: string });
    expect(entries.some((e) => e.level === 40 && e.reason === 'jwks_fetch_failed')).toBe(true);
    const all = lines.join('');
    expect(all).not.toContain(token);
    expect(all).not.toContain(token.split('.')[2]);
  });
});

describe('loadConfig', () => {
  it('fails when OIDC_ISSUER is missing, naming the variable', () => {
    expect(() => loadConfig({ WEB_BASE_URL: WEB, DATABASE_URL: DB_URL })).toThrow(
      /OIDC_ISSUER: is required/,
    );
  });

  it('fails on an invalid value and lists it', () => {
    expect(() =>
      loadConfig({
        WEB_BASE_URL: WEB,
        DATABASE_URL: DB_URL,
        OIDC_ISSUER: 'not a url',
        JWT_CLOCK_TOLERANCE_SEC: '-1',
      }),
    ).toThrow(
      /OIDC_ISSUER[\s\S]*JWT_CLOCK_TOLERANCE_SEC|JWT_CLOCK_TOLERANCE_SEC[\s\S]*OIDC_ISSUER/,
    );
  });

  it('rejects a non-http(s) issuer', () => {
    expect(() =>
      loadConfig({
        WEB_BASE_URL: WEB,
        DATABASE_URL: DB_URL,
        OIDC_ISSUER: 'ftp://auth.example.test/realms/test',
      }),
    ).toThrow(/OIDC_ISSUER: must be an http\(s\) URL/);
  });

  it('rejects an issuer with a trailing slash', () => {
    expect(() =>
      loadConfig({ WEB_BASE_URL: WEB, DATABASE_URL: DB_URL, OIDC_ISSUER: `${ISS}/` }),
    ).toThrow(/OIDC_ISSUER: must not end with '\/'/);
  });

  it('requires WEB_BASE_URL as an http(s) URL without a trailing slash', () => {
    expect(() => loadConfig({ OIDC_ISSUER: ISS, DATABASE_URL: DB_URL })).toThrow(
      /WEB_BASE_URL: is required/,
    );
    expect(() =>
      loadConfig({ OIDC_ISSUER: ISS, DATABASE_URL: DB_URL, WEB_BASE_URL: 'ftp://x.test' }),
    ).toThrow(/WEB_BASE_URL: must be an http\(s\) URL/);
    expect(() =>
      loadConfig({ OIDC_ISSUER: ISS, DATABASE_URL: DB_URL, WEB_BASE_URL: `${WEB}/` }),
    ).toThrow(/WEB_BASE_URL: must not end with '\/'/);
  });

  it('fails when DATABASE_URL is missing, naming the variable', () => {
    expect(() => loadConfig({ WEB_BASE_URL: WEB, OIDC_ISSUER: ISS })).toThrow(
      /DATABASE_URL: is required/,
    );
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    for (const v of ['mysql://u:p@localhost/db', 'not a url']) {
      expect(() => loadConfig({ WEB_BASE_URL: WEB, OIDC_ISSUER: ISS, DATABASE_URL: v })).toThrow(
        /DATABASE_URL: must be a postgres:\/\/ or postgresql:\/\/ URL/,
      );
    }
  });

  it('accepts a postgresql:// DATABASE_URL', () => {
    const url = 'postgresql://organizer_app:x@db:5432/organizer';
    expect(loadConfig({ WEB_BASE_URL: WEB, OIDC_ISSUER: ISS, DATABASE_URL: url }).databaseUrl).toBe(
      url,
    );
  });

  it('applies defaults', () => {
    expect(loadConfig({ WEB_BASE_URL: WEB, OIDC_ISSUER: ISS, DATABASE_URL: DB_URL })).toEqual({
      oidcIssuer: ISS,
      databaseUrl: DB_URL,
      webBaseUrl: WEB,
      oidcAudience: 'organizer',
      oidcClientId: 'organizer',
      jwtClockToleranceSec: 30,
      port: 3000,
      host: '0.0.0.0',
      clientVersions: {
        minVersion: { ios: '0.0.0', android: '0.0.0' },
        latestVersion: { ios: '0.0.0', android: '0.0.0' },
      },
    });
  });

  it('validates the client versions (x.y.z; latest not below minimum), naming the variable', () => {
    const base = { WEB_BASE_URL: WEB, OIDC_ISSUER: ISS, DATABASE_URL: DB_URL };
    for (const bad of ['1.2', 'v1.2.3', '1.2.3-beta', '01.2.3', 'x']) {
      expect(() => loadConfig({ ...base, MIN_CLIENT_VERSION_IOS: bad })).toThrow(
        /MIN_CLIENT_VERSION_IOS: must be a version x\.y\.z/,
      );
      expect(() => loadConfig({ ...base, LATEST_CLIENT_VERSION_ANDROID: bad })).toThrow(
        /LATEST_CLIENT_VERSION_ANDROID/,
      );
    }
    expect(() =>
      loadConfig({
        ...base,
        MIN_CLIENT_VERSION_ANDROID: '2.0.0',
        LATEST_CLIENT_VERSION_ANDROID: '1.9.9',
      }),
    ).toThrow(/LATEST_CLIENT_VERSION_ANDROID: must not be below MIN_CLIENT_VERSION_ANDROID/);
    expect(
      loadConfig({ ...base, MIN_CLIENT_VERSION_IOS: '1.9.0', LATEST_CLIENT_VERSION_IOS: '1.10.0' })
        .clientVersions.latestVersion.ios,
    ).toBe('1.10.0');
  });
});
