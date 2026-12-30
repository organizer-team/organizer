import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { createDb } from '@organizer/db';
import type { StreamMessage } from '@organizer/shared';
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
const adminUrl = dbTestAdminUrl('stream.db.test.ts');
const DB_NAME = 'organizer_api_stream_test';
const LOGIN = 'organizer_api_stream_test_login';
const PASSWORD = 'organizer-api-stream-test-login';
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A client of `GET /api/stream` over a real HTTP connection. */
interface Stream {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  messages: StreamMessage[];
  pings: number;
  ended: Promise<void>;
  isEnded: () => boolean;
  /** Waits for the first message (from index `from`) matching `pred`. */
  next: (
    pred: (m: StreamMessage) => boolean,
    timeoutMs?: number,
    from?: number,
  ) => Promise<StreamMessage>;
  close: () => void;
}

function openStream(base: string, path: string, token?: string): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      `${base}${path}`,
      { headers: token ? { authorization: `Bearer ${token}` } : {} },
      (res) => {
        let buf = '';
        let ended = false;
        const waiters: Array<() => void> = [];
        const s: Stream = {
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: '',
          messages: [],
          pings: 0,
          ended: new Promise((r) => res.on('close', () => ((ended = true), r()))),
          isEnded: () => ended,
          next: (pred, timeoutMs = 5000, from = 0) =>
            new Promise((ok, fail) => {
              const check = () => {
                const m = s.messages.slice(from).find(pred);
                if (m) {
                  clearTimeout(t);
                  ok(m);
                  return true;
                }
                return false;
              };
              const t = setTimeout(
                () => fail(new Error(`no matching message; got ${JSON.stringify(s.messages)}`)),
                timeoutMs,
              );
              if (!check()) waiters.push(() => void check());
            }),
          close: () => req.destroy(),
        };
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          s.body += chunk;
          buf += chunk;
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (frame.startsWith(': ping')) s.pings += 1;
            else if (frame.startsWith('data: ')) s.messages.push(JSON.parse(frame.slice(6)));
          }
          for (const w of waiters) w();
        });
        res.on('error', () => undefined);
        resolve(s);
      },
    );
    req.on('error', reject);
  });
}

describe.skipIf(!adminUrl)('live updates over SSE (real database)', () => {
  const config = loadConfig({
    OIDC_ISSUER: ISS,
    DATABASE_URL: 'postgres://x:y@localhost/z',
    WEB_BASE_URL: WEB,
  });
  let privateKey: CryptoKey;
  let jwk: JWK;
  let appUrl: string;
  let app: FastifyInstance;
  let base: string;
  const streams: Stream[] = [];

  async function mint(name: string, ttlSec = 300) {
    const now = Math.floor(Date.now() / 1000);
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
      iat: now,
      exp: now + ttlSec,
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

  async function stream(token?: string, path = '/api/stream', at = base) {
    const s = await openStream(at, path, token);
    streams.push(s);
    return s;
  }

  async function ready(token: string) {
    const s = await stream(token);
    expect(s.status).toBe(200);
    await s.next((m) => m.type === 'ready');
    return s;
  }

  async function newSpace(t: string, name: string): Promise<string> {
    const res = await call('POST', '/api/spaces', t, { name });
    expect(res.statusCode).toBe(201);
    return (res.json() as { id: string }).id;
  }

  async function join(owner: string, space: string, member: string, name: string) {
    const res = await call('POST', `/api/spaces/${space}/invites`, owner, {
      email: `${name}@example.com`,
      role: 'editor',
    });
    expect(res.statusCode).toBe(201);
    const token = (res.json() as { url: string }).url.slice(`${WEB}/invite/`.length);
    expect((await call('POST', '/api/invites/accept', member, { token })).statusCode).toBe(200);
  }

  const meId = async (t: string) => ((await call('GET', '/api/me', t)).json() as { id: string }).id;

  async function newTask(t: string, space: string) {
    const res = await call('POST', '/api/tasks', t, { spaceId: space, title: 'Live' });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; version: number };
  }

  beforeAll(async () => {
    const keys = await generateKeyPair('RS256', { extractable: true });
    privateKey = keys.privateKey;
    jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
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
    appUrl = urlFor(adminUrl!, DB_NAME, { name: LOGIN, password: PASSWORD });
    app = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl),
      live: { listenUrl: appUrl, heartbeatMs: 200, reconnectInitialMs: 50, reconnectMaxMs: 500 },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const s of streams) s.close();
    await app?.close();
    await admin(adminUrl!, async (c) => {
      await c.query(`drop database if exists ${DB_NAME}`);
      await c.query(`drop role if exists ${LOGIN}`);
    });
  });

  it('a: sends ready first with SSE headers, then heartbeats', async () => {
    const s = await ready(await mint('a-user'));
    expect(s.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(s.headers['cache-control']).toBe('no-cache');
    expect(s.headers['x-accel-buffering']).toBe('no');
    expect(s.body.startsWith('data: {"type":"ready"}\n\n')).toBe(true);
    await sleep(500);
    expect(s.pings).toBeGreaterThanOrEqual(1);
    s.close();
  });

  it('b, c: members get task changes with the API versions; a non-member none; a removed member is revoked', async () => {
    const owner = await mint('b-owner');
    const member = await mint('b-member');
    const stranger = await mint('b-stranger');
    const space = await newSpace(owner, 'Shared');
    await join(owner, space, member, 'b-member');
    const sa = await ready(member);
    const sc = await ready(stranger);

    const created = await newTask(owner, space);
    let res = await call('PATCH', `/api/tasks/${created.id}`, owner, {
      baseVersion: 1,
      title: 'Live 2',
    });
    expect(res.statusCode).toBe(200);
    const updated = res.json() as { version: number };
    res = await call('DELETE', `/api/tasks/${created.id}`, owner);
    expect(res.statusCode).toBe(204);
    // DELETE answers 204 without a body: read the trashed row's version from the database
    const { rows: trashed } = await admin(urlFor(adminUrl!, DB_NAME), (c) =>
      c.query<{ version: number }>('select version from tasks where id = $1', [created.id]),
    );
    res = await call('POST', `/api/tasks/${created.id}/restore`, owner);
    expect(res.statusCode).toBe(200);
    const restored = res.json() as { version: number };

    const expected = [
      { type: 'task.created', version: created.version },
      { type: 'task.updated', version: updated.version },
      { type: 'task.deleted', version: trashed[0]!.version },
      { type: 'task.restored', version: restored.version },
    ].map((e) => ({ ...e, id: created.id, spaceId: space }));
    await sa.next((m) => m.type === 'task.restored');
    expect(sa.messages.filter((m) => m.type.startsWith('task.'))).toEqual(expected);
    // (the stranger's own first sign-in may notify their personal space; nothing of the shared one)
    expect(sc.messages.filter((m) => 'spaceId' in m && m.spaceId === space)).toEqual([]);

    // c: the owner removes the member
    const memberId = await meId(member);
    res = await call('DELETE', `/api/spaces/${space}/members/${memberId}`, owner);
    expect(res.statusCode).toBe(204);
    await sa.next((m) => m.type === 'access_revoked');
    expect(sa.messages.at(-1)).toEqual({ type: 'access_revoked', spaceId: space });
    const count = sa.messages.length;
    const so = await ready(owner); // the owner still receives changes of the space
    const later = await newTask(owner, space);
    await so.next((m) => m.type === 'task.created' && 'id' in m && m.id === later.id);
    await sleep(200);
    expect(sa.messages.length).toBe(count);
    for (const s of [sa, sc, so]) s.close();
  });

  it("d: a user accepting an invite gets member.created, then the space's changes", async () => {
    const owner = await mint('d-owner');
    const joiner = await mint('d-joiner');
    const space = await newSpace(owner, 'Join');
    // Opening the stream is the joiner's first sign-in: it creates their personal space, whose
    // space.created and member.created reach the stream asynchronously (LISTEN), possibly after the
    // stream loaded its set, which already holds that space. So wait for the messages of THIS space
    // only, never for "the first member.created".
    const s = await ready(joiner);
    await join(owner, space, joiner, 'd-joiner');
    const joinerId = await meId(joiner);
    const joined = await s.next(
      (m) => m.type === 'member.created' && 'spaceId' in m && m.spaceId === space,
    );
    expect(joined).toEqual({ type: 'member.created', id: joinerId, spaceId: space, version: null });
    const task = await newTask(owner, space);
    const created = await s.next(
      (m) => m.type === 'task.created' && 'spaceId' in m && m.spaceId === space,
    );
    expect(created).toEqual({ type: 'task.created', id: task.id, spaceId: space, version: 1 });
    s.close();
  });

  it('e: trashing a space revokes access on member streams', async () => {
    const owner = await mint('e-owner');
    const member = await mint('e-member');
    const space = await newSpace(owner, 'Trash');
    await join(owner, space, member, 'e-member');
    const so = await ready(owner);
    const sm = await ready(member);
    expect((await call('DELETE', `/api/spaces/${space}`, owner)).statusCode).toBe(204);
    for (const s of [so, sm]) {
      await s.next((m) => m.type === 'access_revoked');
      expect(s.messages.at(-1)).toEqual({ type: 'access_revoked', spaceId: space });
      s.close();
    }
  });

  it('e2: deleting a trashed space forever sends members nothing further (revoked at trash time)', async () => {
    const owner = await mint('e2-owner');
    const member = await mint('e2-member');
    const space = await newSpace(owner, 'Gone');
    await join(owner, space, member, 'e2-member');
    const so = await ready(owner);
    const sm = await ready(member);
    expect((await call('DELETE', `/api/spaces/${space}`, owner)).statusCode).toBe(204);
    for (const s of [so, sm]) await s.next((m) => m.type === 'access_revoked');
    const from = { so: so.messages.length, sm: sm.messages.length };
    const res = await call('POST', `/api/spaces/${space}/delete-forever`, owner, {
      confirmName: 'Gone',
    });
    expect(res.statusCode).toBe(204);
    // a marker in each user's personal space: everything sent before it has arrived
    for (const [t, s] of [
      [owner, so],
      [member, sm],
    ] as const) {
      const personal = ((await call('GET', '/api/me', t)).json() as { personalSpaceId: string })
        .personalSpaceId;
      const task = await newTask(t, personal);
      await s.next((m) => m.type === 'task.created' && 'id' in m && m.id === task.id);
    }
    // the hard delete (space.deleted, member.deleted of the cascade) reaches no stream: the space
    // already left every set when it was trashed
    for (const [s, n] of [
      [so, from.so],
      [sm, from.sm],
    ] as const) {
      const after = s.messages.slice(n);
      expect(after.filter((m) => 'spaceId' in m && m.spaceId === space)).toEqual([]);
      s.close();
    }
  });

  it('f: 401 without a header (also with ?access_token=), 429 for the sixth stream', async () => {
    const token = await mint('f-user');
    let s = await stream();
    expect(s.status).toBe(401);
    s = await stream(undefined, `/api/stream?access_token=${token}`);
    expect(s.status).toBe(401);
    expect(s.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
    const open = [];
    for (let i = 0; i < 5; i++) open.push(await ready(token));
    s = await stream(token);
    expect(s.status).toBe(429);
    await s.ended;
    expect(JSON.parse(s.body)).toEqual({ error: 'too_many_streams' });
    open[0]!.close();
    await open[0]!.ended;
    await sleep(100);
    const again = await ready(token); // a slot is free again
    for (const o of [...open, again]) o.close();
  });

  it('g: the stream ends at the token exp with token_expired', async () => {
    const s = await ready(await mint('g-user', 2));
    await s.ended;
    expect(s.messages.at(-1)).toEqual({ type: 'token_expired' });
  });

  it('h: a member removed while LISTEN is down is revoked on reconnect; one added gets the events', async () => {
    // own app with a long reconnect delay, so the membership changes happen while LISTEN is down
    const other = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl),
      live: { listenUrl: appUrl, reconnectInitialMs: 1500, reconnectMaxMs: 1500 },
    });
    await other.listen({ port: 0, host: '127.0.0.1' });
    const at = `http://127.0.0.1:${(other.server.address() as AddressInfo).port}`;
    try {
      const owner = await mint('h-owner');
      const leaver = await mint('h-leaver');
      const joiner = await mint('h-joiner');
      const space = await newSpace(owner, 'Resync');
      await join(owner, space, leaver, 'h-leaver');
      const leaverId = await meId(leaver);
      await meId(joiner); // signed up, not a member yet
      const open = async (t: string) => {
        const s = await stream(t, '/api/stream', at);
        await s.next((m) => m.type === 'ready');
        return s;
      };
      const so = await open(owner);
      const sl = await open(leaver);
      const sj = await open(joiner);
      const { rows } = await admin(adminUrl!, (c) =>
        c.query(
          `select pg_terminate_backend(pid) as ok from pg_stat_activity
            where datname = $1 and application_name = 'organizer-listen'`,
          [DB_NAME],
        ),
      );
      expect(rows.length).toBeGreaterThanOrEqual(1); // this app's listener (and the shared app's)
      await sleep(100);
      // while LISTEN is down: remove one member, add another
      let res = await call('DELETE', `/api/spaces/${space}/members/${leaverId}`, owner);
      expect(res.statusCode).toBe(204);
      await join(owner, space, joiner, 'h-joiner');
      expect(sl.messages.some((m) => m.type === 'access_revoked')).toBe(false); // missed: LISTEN down
      for (const s of [so, sl, sj]) await s.next((m) => m.type === 'resync', 5000);
      expect(sl.messages).toContainEqual({ type: 'access_revoked', spaceId: space });
      const task = await newTask(owner, space);
      const isTask = (m: StreamMessage) =>
        m.type === 'task.created' && 'id' in m && m.id === task.id;
      await so.next(isTask);
      await sj.next(isTask);
      await sleep(200);
      expect(sl.messages.some(isTask)).toBe(false);
      res = await call('GET', '/api/me', owner);
      expect(res.statusCode).toBe(200);
    } finally {
      await other.close();
    }
  });

  it('owner-only invite events; trash then restore gives a member space.restored and task events again', async () => {
    const owner = await mint('r-owner');
    const member = await mint('r-member');
    const space = await newSpace(owner, 'Restore');
    await join(owner, space, member, 'r-member');
    const so = await ready(owner);
    const sm = await ready(member);
    const inv = await call('POST', `/api/spaces/${space}/invites`, owner, {
      email: 'r-other@example.com',
      role: 'viewer',
    });
    const invId = (inv.json() as { id: string }).id;
    await so.next((m) => m.type === 'invite.created');
    expect(so.messages.at(-1)).toEqual({
      type: 'invite.created',
      id: invId,
      spaceId: space,
      version: null,
    });
    expect((await call('DELETE', `/api/spaces/${space}`, owner)).statusCode).toBe(204);
    await sm.next((m) => m.type === 'access_revoked');
    expect(sm.messages.some((m) => m.type.startsWith('invite.'))).toBe(false); // editor: no invite events
    expect((await call('POST', `/api/spaces/${space}/restore`, owner)).statusCode).toBe(200);
    await sm.next((m) => m.type === 'space.restored');
    const task = await newTask(owner, space);
    await sm.next((m) => m.type === 'task.created' && 'id' in m && m.id === task.id);
    so.close();
    sm.close();
  });

  it('an event split ("this and following") sends event.updated, event.created and link.created', async () => {
    const owner = await mint('sp-owner');
    const member = await mint('sp-member');
    const space = await newSpace(owner, 'Split');
    await join(owner, space, member, 'sp-member');
    let res = await call('POST', '/api/events', owner, {
      spaceId: space,
      title: 'Weekly',
      timezone: 'UTC',
      startLocal: '2027-03-01T09:00',
      endLocal: '2027-03-01T10:00',
      rrule: 'FREQ=WEEKLY',
    });
    const ev = res.json() as { id: string };
    res = await call('POST', '/api/projects', owner, { spaceId: space, title: 'P' });
    const project = res.json() as { id: string };
    res = await call('POST', '/api/links', owner, {
      from: { type: 'project', id: project.id },
      to: { type: 'event', id: ev.id },
    });
    expect(res.statusCode).toBe(201);
    const sm = await ready(member);
    res = await call('PATCH', `/api/events/${ev.id}/occurrences/2027-03-15T09:00`, owner, {
      baseVersion: 1,
      scope: 'following',
      title: 'New',
    });
    expect(res.statusCode).toBe(200);
    const { event, newSeries } = res.json() as {
      event: { version: number };
      newSeries: { id: string };
    };
    await sm.next((m) => m.type === 'event.updated' && 'id' in m && m.id === ev.id);
    expect(
      sm.messages.find((m) => m.type === 'event.updated' && 'id' in m && m.id === ev.id),
    ).toEqual({
      type: 'event.updated',
      id: ev.id,
      spaceId: space,
      version: event.version,
    });
    await sm.next((m) => m.type === 'event.created' && 'id' in m && m.id === newSeries.id);
    await sm.next((m) => m.type === 'link.created');
    sm.close();
  });

  it('a card column move (0011) sends project.updated / area.updated with the same version', async () => {
    const owner = await mint('col-owner');
    const member = await mint('col-member');
    const space = await newSpace(owner, 'Columns');
    await join(owner, space, member, 'col-member');
    const project = (
      await call('POST', '/api/projects', owner, { spaceId: space, title: 'P' })
    ).json() as {
      id: string;
      version: number;
      column: number;
    };
    const area = (
      await call('POST', '/api/areas', owner, { spaceId: space, title: 'A' })
    ).json() as {
      id: string;
      version: number;
      column: number;
    };
    expect([project.column, area.column]).toEqual([0, 0]);
    const sm = await ready(member);
    for (const [kind, obj] of [
      ['project', project],
      ['area', area],
    ] as const) {
      // column only: appended to the empty right column, whose first key 'a0' equals the card's
      // current key, so only the column changes: no new version, still a notification
      let res = await call('POST', `/api/${kind}s/${obj.id}/move`, owner, { column: 1 });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ column: 1, position: 'a0', version: obj.version });
      await sm.next((m) => m.type === `${kind}.updated` && 'id' in m && m.id === obj.id);
      expect(
        sm.messages.filter((m) => m.type === `${kind}.updated` && 'id' in m && m.id === obj.id),
      ).toEqual([{ type: `${kind}.updated`, id: obj.id, spaceId: space, version: obj.version }]);
      // the same move again is a no-op: no message
      res = await call('POST', `/api/${kind}s/${obj.id}/move`, owner, { column: 1 });
      expect(res.statusCode).toBe(200);
    }
    // a later change proves the stream is current: nothing arrived for the no-op moves
    const marker = (
      await call('POST', '/api/areas', owner, { spaceId: space, title: 'M' })
    ).json() as {
      id: string;
    };
    await sm.next((m) => m.type === 'area.created' && 'id' in m && m.id === marker.id);
    for (const obj of [project, area]) {
      expect(sm.messages.filter((m) => 'id' in m && m.id === obj.id)).toHaveLength(1);
    }
    sm.close();
  });

  it('i: app.close() resolves with open streams and ends them', async () => {
    const other = await buildApp({
      config,
      keySet: createLocalJWKSet({ keys: [jwk] }),
      db: createDb(appUrl),
      live: { listenUrl: appUrl },
    });
    await other.listen({ port: 0, host: '127.0.0.1' });
    const at = `http://127.0.0.1:${(other.server.address() as AddressInfo).port}`;
    const token = await mint('i-user');
    const a = await stream(token, '/api/stream', at);
    const b = await stream(token, '/api/stream', at);
    await a.next((m) => m.type === 'ready');
    await b.next((m) => m.type === 'ready');
    await other.close();
    await Promise.all([a.ended, b.ended]);
    expect(a.isEnded() && b.isEnded()).toBe(true);
  });
});
