import type { FastifyInstance } from 'fastify';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
} from 'jose';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { FixedWindowLimiter } from './routes/client-errors.js';
import { fakeDb } from './test-utils/fake-db.js';

const ISS = 'https://auth.example.test/realms/test';
const config = loadConfig({
  OIDC_ISSUER: ISS,
  DATABASE_URL: 'postgres://organizer_app:x@localhost:5432/organizer',
  WEB_BASE_URL: 'https://web.example.test',
});

let privateKey: CryptoKey;
let jwk: JWK;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey;
  jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
});

async function mint(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: ISS,
    aud: ['organizer'],
    azp: 'organizer',
    resource_access: { organizer: { roles: ['user'] } },
    typ: 'Bearer',
    sub,
    email: `${sub}@example.com`,
    email_verified: true,
    iat: now,
    exp: now + 300,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .sign(privateKey);
}

const report = {
  route: '/tasks',
  message: 'TypeError: x is undefined',
  stack: 'at foo (app.js:1:2)',
  version: 'abc123',
  userAgent: 'Mozilla/5.0',
};

let app: FastifyInstance | undefined;
let lines: string[] = [];
let clock = 1_000_000;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start() {
  lines = [];
  clock = 1_000_000;
  app = await buildApp({
    config,
    keySet: createLocalJWKSet({ keys: [jwk] }),
    db: fakeDb(),
    resolveUser: async (u) => ({ id: `id-${u.sub}`, sub: u.sub }),
    now: () => clock,
    logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } },
  });
  return app;
}

function post(a: FastifyInstance, body: unknown, headers: Record<string, string> = {}) {
  return a.inject({
    method: 'POST',
    url: '/api/client-errors',
    headers: { 'content-type': 'application/json', ...headers },
    payload: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

type Entry = { level: number; msg: string; clientError?: unknown; userId?: string; ip?: string };
const warnings = () =>
  lines.map((l) => JSON.parse(l) as Entry).filter((e) => e.msg === 'client error');

describe('POST /api/client-errors', () => {
  it('takes a report without a token: 204, logged at warn with only the report fields and ip', async () => {
    const a = await start();
    const res = await post(a, report);
    expect(res.statusCode).toBe(204);
    const [entry, ...rest] = warnings();
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ level: 40, clientError: report, ip: '127.0.0.1' });
    expect(entry).not.toHaveProperty('userId');
  });

  it('records the user id of a valid token; an invalid token is ignored', async () => {
    const a = await start();
    expect(
      (await post(a, report, { authorization: `Bearer ${await mint('ann')}` })).statusCode,
    ).toBe(204);
    expect((await post(a, report, { authorization: 'Bearer not.a.token' })).statusCode).toBe(204);
    const [withUser, anon] = warnings();
    expect(withUser?.userId).toBe('id-ann');
    expect(anon).not.toHaveProperty('userId');
  });

  it('rejects extra keys, missing fields and too long fields with 400', async () => {
    const a = await start();
    expect((await post(a, { ...report, content: 'secret text' })).statusCode).toBe(400);
    const noMessage: Record<string, unknown> = { ...report };
    delete noMessage.message;
    expect((await post(a, noMessage)).statusCode).toBe(400);
    const res = await post(a, { ...report, stack: 's'.repeat(8193) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request' });
    expect(warnings()).toEqual([]);
  });

  it('answers 413 for a body over 16 KB', async () => {
    const a = await start();
    const res = await post(a, { ...report, stack: 's'.repeat(17 * 1024) });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'payload_too_large' });
  });

  it('limits each IP to 20 reports a minute (429 rate_limited), then allows again', async () => {
    const a = await start();
    for (let i = 0; i < 20; i++) expect((await post(a, report)).statusCode).toBe(204);
    const res = await post(a, report);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'rate_limited' });
    // Another client address (forwarded by the trusted local proxy) has its own budget.
    expect((await post(a, report, { 'x-forwarded-for': '203.0.113.7' })).statusCode).toBe(204);
    clock += 60_000;
    expect((await post(a, report)).statusCode).toBe(204);
  });

  it('limits each user to 20 reports a minute across IPs', async () => {
    const a = await start();
    const authorization = `Bearer ${await mint('bob')}`;
    for (let i = 0; i < 20; i++) {
      const res = await post(a, report, { authorization, 'x-forwarded-for': `203.0.113.${i}` });
      expect(res.statusCode).toBe(204);
    }
    const res = await post(a, report, { authorization, 'x-forwarded-for': '198.51.100.1' });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'rate_limited' });
  });

  it('redacts invite tokens in route, message and stack before logging', async () => {
    const a = await start();
    const res = await post(a, {
      ...report,
      route: '/invite/SECRETTOKEN',
      message: 'GET /api/invites/SECRETTOKEN failed',
      stack: 'at https://h/invite/SECRETTOKEN?x',
    });
    expect(res.statusCode).toBe(204);
    expect(lines.join('\n')).not.toContain('SECRETTOKEN');
    expect(warnings()[0]?.clientError).toMatchObject({
      route: '/invite/[redacted]',
      message: 'GET /api/invites/[redacted] failed',
      stack: 'at https://h/invite/[redacted]?x',
    });
  });

  it('caps the process at 200 reports a minute whatever the IP', async () => {
    const a = await start();
    for (let i = 0; i < 200; i++) {
      const res = await post(a, report, { 'x-forwarded-for': `203.0.${Math.floor(i / 20)}.1` });
      expect(res.statusCode).toBe(204);
    }
    const res = await post(a, report, { 'x-forwarded-for': '198.51.100.9' });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'rate_limited' });
    clock += 60_000;
    expect((await post(a, report, { 'x-forwarded-for': '198.51.100.9' })).statusCode).toBe(204);
  });
});

describe('FixedWindowLimiter', () => {
  it('drops expired keys at most once per window', () => {
    const l = new FixedWindowLimiter(1, 1000);
    l.hit('a', 0);
    l.hit('b', 10);
    expect(l.size).toBe(2);
    l.hit('c', 999); // no sweep yet: a and b are still tracked
    expect(l.size).toBe(3);
    l.hit('d', 1010); // sweep: a, b expired (c is not)
    expect(l.size).toBe(2);
    expect(l.hit('d', 1500)).toBe(false);
    expect(l.hit('d', 2010)).toBe(true);
  });
});
