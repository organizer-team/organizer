import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { buildApp } from '@organizer/api/src/app.js';
import { loadConfig as loadApiConfig } from '@organizer/api/src/config.js';
import { createDb } from '@organizer/db';
import {
  blocknoteFragment,
  blocksToPlainText,
  blocksToYXmlFragment,
  yDocToBlocks,
} from '@organizer/editor';
import {
  documentName,
  textToBlocks,
  textToPlainText,
  type CollabReply,
  type StreamMessage,
} from '@organizer/shared';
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
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { createKeySet, type JWTVerifyGetKey } from '@organizer/auth';
import { createCollabServer, type CollabServer } from './collab.js';
import { loadConfig } from './config.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('collab.db.test.ts');
const DB_NAME = 'organizer_collab_test';
const COLLAB_LOGIN = 'organizer_collab_test_login';
const COLLAB_PASSWORD = 'organizer-collab-test-login';
const API_LOGIN = 'organizer_collab_test_api_login';
const API_PASSWORD = 'organizer-collab-test-api-login';
const ISS = 'https://auth.example.test/realms/test';

function urlFor(url: string, name: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error('waitFor timeout');
    await sleep(20);
  }
}

/** A real HocuspocusProvider client in Node. */
interface Client {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  /** 'authenticated' (synced) or the rejection reason. */
  result: { ok: true; readOnly: boolean } | { ok: false; reason: string };
  replies: CollabReply[];
  closed: { reason: string } | null;
  send(message: unknown): void;
  /** Waits for the next stateless reply (from index `from`). */
  reply(from?: number): Promise<CollabReply>;
  text(): string;
  close(): void;
}

function connect(url: string, name: string, token: string | null): Promise<Client> {
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocket });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name,
    document: doc,
    token: token ?? '',
  });
  const client: Client = {
    doc,
    provider,
    result: { ok: false, reason: 'pending' },
    replies: [],
    closed: null,
    send: (m) => provider.sendStateless(JSON.stringify(m)),
    async reply(from = client.replies.length) {
      await waitFor(() => client.replies.length > from);
      return client.replies[from]!;
    },
    text: () => JSON.stringify(yDocToBlocks(doc)),
    close() {
      provider.destroy();
      socket.destroy();
      doc.destroy();
    },
  };
  provider.on('stateless', ({ payload }: { payload: string }) => {
    client.replies.push(JSON.parse(payload) as CollabReply);
  });
  provider.on('close', ({ event }: { event: { reason: string } }) => {
    client.closed = { reason: event.reason };
  });
  provider.attach();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('connect timeout')), 8000);
    provider.on('authenticationFailed', ({ reason }: { reason: string }) => {
      clearTimeout(timer);
      client.result = { ok: false, reason };
      resolve(client);
    });
    provider.on('authenticated', ({ scope }: { scope: string }) => {
      const readOnly = scope === 'readonly';
      const done = () => {
        clearTimeout(timer);
        client.result = { ok: true, readOnly };
        resolve(client);
      };
      if (provider.synced) done();
      else provider.on('synced', done);
    });
  });
}

/**
 * Appends one paragraph with `text` to the document (one Yjs transaction), as an editor would: into
 * the existing block group, or as the first block of an empty document.
 */
function write(doc: Y.Doc, text: string): void {
  const block = {
    id: `b-${text.replace(/\W/g, '')}-${Math.random().toString(36).slice(2, 8)}`,
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text, styles: {} }],
    children: [],
  };
  const fragment = blocknoteFragment(doc);
  doc.transact(() => {
    const group = fragment.get(0);
    if (!(group instanceof Y.XmlElement)) {
      blocksToYXmlFragment([block], fragment);
      return;
    }
    const scratch = new Y.Doc();
    blocksToYXmlFragment([block], blocknoteFragment(scratch));
    const container = (blocknoteFragment(scratch).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    group.insert(group.length, [container.clone()]);
  });
}

/** A client of `GET /api/stream` over a real HTTP connection. */
function openStream(base: string, token: string) {
  const messages: StreamMessage[] = [];
  let req: http.ClientRequest;
  const opened = new Promise<void>((resolve, reject) => {
    req = http.get(
      `${base}/api/stream`,
      { headers: { authorization: `Bearer ${token}` } },
      (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (frame.startsWith('data: ')) messages.push(JSON.parse(frame.slice(6)));
          }
        });
        res.on('error', () => undefined);
        resolve();
      },
    );
    req.on('error', reject);
  });
  return { messages, opened, close: () => req.destroy() };
}

describe.skipIf(!adminUrl)(
  'co-editing server (real database, real Hocuspocus)',
  { timeout: 30_000 },
  () => {
    let privateKey: CryptoKey;
    let jwk: JWK;
    let collabUrl: string;
    let apiUrl: string;
    let admin: pg.Client;
    const servers: CollabServer[] = [];
    const clients: Client[] = [];

    async function q<T extends pg.QueryResultRow = pg.QueryResultRow>(
      text: string,
      values?: unknown[],
    ) {
      return admin.query<T>(text, values);
    }

    async function mint(name: string, claims: Partial<JWTPayload> = {}) {
      const now = Math.floor(Date.now() / 1000);
      const payload: JWTPayload = {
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
        exp: now + 300,
        ...claims,
      };
      return new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
    }

    /** Starts a collab server on a random port; `env` overrides the test defaults. */
    async function start(
      env: Record<string, string> = {},
      testHooks?: { duringRestore?: () => Promise<void> },
      /** Collects the server's log lines (JSON, level warn and above) when given. */
      logLines?: string[],
      /** Replaces the local signing keys when given. */
      keySet?: JWTVerifyGetKey,
    ) {
      const config = loadConfig({
        DATABASE_URL: collabUrl,
        KEYCLOAK_ISSUER: ISS,
        COLLAB_PORT: '0',
        STORE_DEBOUNCE_MS: '100',
        STORE_MAX_DEBOUNCE_MS: '300',
        CHECKPOINT_INTERVAL_MS: '600000',
        ...env,
      });
      const server = createCollabServer({
        config,
        keySet: keySet ?? createLocalJWKSet({ keys: [jwk] }),
        db: createDb(collabUrl),
        listenUrl: collabUrl,
        address: '127.0.0.1',
        logger: logLines
          ? pino({ level: 'warn' }, { write: (line: string) => void logLines.push(line) })
          : pino({ level: 'silent' }),
        ...(testHooks ? { testHooks } : {}),
      });
      servers.push(server);
      const port = await server.listen();
      return { server, url: `ws://127.0.0.1:${port}` };
    }

    async function open(url: string, docId: string, token: string | null) {
      const c = await connect(url, documentName(docId), token);
      clients.push(c);
      return c;
    }

    /** A user created as the API would (the sign-up trigger adds the personal space). */
    async function user(name: string): Promise<{ id: string; token: string; name: string }> {
      const { rows } = await q<{ id: string }>(
        `insert into users (keycloak_sub, email, idp_name, email_verified)
       values ($1, $2, $3, true) returning id`,
        [`sub-${name}`, `${name}@example.com`, name],
      );
      return { id: rows[0]!.id, token: await mint(name), name };
    }

    /** A shared space owned by `owner`, with members, and one document in it. */
    async function space(
      owner: string,
      members: Record<string, 'editor' | 'viewer' | 'owner'> = {},
    ) {
      const { rows } = await q<{ id: string }>(
        `insert into spaces (title, created_by) values ('Team', $1) returning id`,
        [owner],
      );
      const sp = rows[0]!.id;
      for (const [id, role] of Object.entries(members)) {
        await q(`insert into space_members (space_id, user_id, role) values ($1, $2, $3)`, [
          sp,
          id,
          role,
        ]);
      }
      return sp;
    }

    async function newDoc(sp: string, by: string): Promise<string> {
      await q(`select set_config('app.user_id', $1, false)`, [by]);
      const { rows } = await q<{ id: string }>(
        `with _e as (insert into entities (space_id, kind, title) values ($1, 'document', 'Doc') returning id)
         insert into documents (id, space_id) select _e.id, $1 from _e returning id`,
        [sp],
      );
      await q(`select set_config('app.user_id', '', false)`);
      return rows[0]!.id;
    }

    /** Moves `doc` into Resources, folder `inner` inside folder `outer` of space `sp`. */
    async function nestedFolder(
      sp: string,
      doc: string,
    ): Promise<{ outer: string; inner: string }> {
      const outer = (
        await q<{ id: string }>(
          `insert into folders (space_id, title) values ($1, 'Outer') returning id`,
          [sp],
        )
      ).rows[0]!.id;
      const inner = (
        await q<{ id: string }>(
          `insert into folders (space_id, parent_id, title) values ($1, $2, 'Inner') returning id`,
          [sp, outer],
        )
      ).rows[0]!.id;
      await q(`update documents set home = 'resources', folder_id = $2 where id = $1`, [
        doc,
        inner,
      ]);
      return { outer, inner };
    }

    async function team() {
      const owner = await user(`o${Math.random().toString(36).slice(2, 8)}`);
      const editor = await user(`e${Math.random().toString(36).slice(2, 8)}`);
      const viewer = await user(`v${Math.random().toString(36).slice(2, 8)}`);
      const sp = await space(owner.id, { [editor.id]: 'editor', [viewer.id]: 'viewer' });
      const doc = await newDoc(sp, owner.id);
      return { owner, editor, viewer, sp, doc };
    }

    const docRow = async (id: string) =>
      (
        await q<{
          version: number;
          has_unversioned_changes: boolean;
          content: unknown[];
          ydoc: Buffer | null;
          content_updated_at: Date | null;
        }>(
          `select version, has_unversioned_changes, content, ydoc, content_updated_at
           from documents where id = $1`,
          [id],
        )
      ).rows[0]!;

    const revisions = async (id: string) =>
      (
        await q<{
          id: string;
          version: number;
          created_by: string | null;
          contributor_ids: string[];
          content: unknown[] | null;
          restored_from: number | null;
          source: string;
          op: string;
        }>(
          `select id, version, created_by, contributor_ids, content, restored_from, source, op
           from revisions where entity_id = $1 order by version`,
          [id],
        )
      ).rows;

    const stored = (id: string, text: string) =>
      waitFor(async () => JSON.stringify((await docRow(id)).content).includes(text));

    beforeAll(async () => {
      const keys = await generateKeyPair('RS256', { extractable: true });
      privateKey = keys.privateKey;
      jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
      const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
      const root = new pg.Client({ connectionString: adminUrl });
      await root.connect();
      await root.query(`drop database if exists ${DB_NAME}`);
      await root.query(`create database ${DB_NAME}`);
      await root.end();
      admin = new pg.Client({ connectionString: urlFor(adminUrl!, DB_NAME) });
      await admin.connect();
      await admin.query(schema);
      for (const [login, password] of [
        [COLLAB_LOGIN, COLLAB_PASSWORD],
        [API_LOGIN, API_PASSWORD],
      ] as const) {
        await admin.query(`do $$ begin
        if not exists (select from pg_roles where rolname = '${login}') then
          create role ${login} login password '${password}';
        end if; end $$`);
      }
      await admin.query(`grant organizer_collab to ${COLLAB_LOGIN}`);
      await admin.query(`grant organizer_app, organizer_auth to ${API_LOGIN} with inherit false`);
      collabUrl = urlFor(adminUrl!, DB_NAME, { name: COLLAB_LOGIN, password: COLLAB_PASSWORD });
      apiUrl = urlFor(adminUrl!, DB_NAME, { name: API_LOGIN, password: API_PASSWORD });
    });

    afterAll(async () => {
      for (const c of clients) c.close();
      for (const s of servers) await s.shutdown().catch(() => undefined);
      await admin?.end();
      if (!adminUrl) return;
      const root = new pg.Client({ connectionString: adminUrl });
      await root.connect();
      await root.query(`drop database if exists ${DB_NAME}`);
      await root.query(`drop role if exists ${COLLAB_LOGIN}`);
      await root.query(`drop role if exists ${API_LOGIN}`);
      await root.end();
    });

    it('scenario 1: two editors edit concurrently and their states converge', async () => {
      const { url } = await start();
      const t = await team();
      const a = await open(url, t.doc, t.owner.token);
      const b = await open(url, t.doc, t.editor.token);
      expect([a.result, b.result]).toEqual([
        { ok: true, readOnly: false },
        { ok: true, readOnly: false },
      ]);
      write(a.doc, 'base');
      await waitFor(() => b.text().includes('base'));
      // both edit at the same time, before either has seen the other's edit
      write(a.doc, 'from A');
      write(b.doc, 'from B');
      await waitFor(() => a.text().includes('from B') && b.text().includes('from A'));
      expect(yDocToBlocks(a.doc)).toEqual(yDocToBlocks(b.doc));
      expect(Y.encodeStateVector(a.doc)).toEqual(Y.encodeStateVector(b.doc));
      await stored(t.doc, 'from B');
      await stored(t.doc, 'from A');
    });

    it('web editor presence: a remote cursor and the member field reach the other client', async () => {
      const { url } = await start();
      const t = await team();
      const a = await open(url, t.doc, t.owner.token);
      const b = await open(url, t.doc, t.viewer.token);
      write(a.doc, 'cursor here');
      await waitFor(() => b.text().includes('cursor here'));
      const awareness = a.provider.awareness!;
      // what the web client sets: BlockNote's `user` and `cursor` (relative positions), Organizer's
      // `organizer` (avatars, restore check); moving the caret updates `cursor`
      const pos = (i: number) =>
        Y.relativePositionToJSON(
          Y.createRelativePositionFromTypeIndex(blocknoteFragment(a.doc), i),
        );
      awareness.setLocalState({
        user: { name: 'Owner', color: '#1D5FB8' },
        organizer: { id: t.owner.id, name: 'Owner', avatarUrl: null, color: '#1D5FB8' },
        cursor: { anchor: pos(0), head: pos(0) },
      });
      const seen = () =>
        [...b.provider.awareness!.getStates().values()].find(
          (s) => (s as { organizer?: { id: string } }).organizer?.id === t.owner.id,
        ) as { cursor?: { anchor: unknown } } | undefined;
      await waitFor(() => seen()?.cursor !== undefined);
      expect(seen()!.cursor!.anchor).toEqual(pos(0));
      // a move
      awareness.setLocalStateField('cursor', { anchor: pos(1), head: pos(1) });
      await waitFor(() => JSON.stringify(seen()?.cursor?.anchor) === JSON.stringify(pos(1)));
      // leaving removes the presence
      a.close();
      await waitFor(() => seen() === undefined);
    });

    it('scenario 2: a viewer edit is dropped, absent for others and absent in the database', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const v = await open(url, t.doc, t.viewer.token);
      expect(v.result).toEqual({ ok: true, readOnly: true });
      write(e.doc, 'editor text');
      await waitFor(() => v.text().includes('editor text'));
      write(v.doc, 'viewer text');
      await sleep(500); // more than the store debounce
      write(e.doc, 'editor again');
      await stored(t.doc, 'editor again');
      expect(e.text()).not.toContain('viewer text');
      expect(JSON.stringify((await docRow(t.doc)).content)).not.toContain('viewer text');
      // a fresh client loads the server's state: no viewer text either
      const fresh = await open(url, t.doc, t.owner.token);
      expect(fresh.text()).toContain('editor again');
      expect(fresh.text()).not.toContain('viewer text');
    });

    it('closes a connection with token_expired when its token expires; others stay open', async () => {
      const { url } = await start();
      const t = await team();
      const now = Math.floor(Date.now() / 1000);
      const short = await open(url, t.doc, await mint(t.editor.name, { exp: now + 2 }));
      const long = await open(url, t.doc, t.owner.token);
      const noExp = await open(url, t.doc, await mint(t.editor.name, { exp: undefined }));
      expect(short.result).toEqual({ ok: true, readOnly: false });
      expect(noExp.result).toEqual({ ok: true, readOnly: false });
      expect(short.closed).toBeNull();
      await waitFor(() => short.closed !== null, 6000);
      expect(short.closed).toEqual({ reason: 'token_expired' });
      await sleep(200);
      expect(long.closed).toBeNull();
      expect(noExp.closed).toBeNull();
      // a reconnect with a fresh token works
      const again = await open(url, t.doc, await mint(t.editor.name));
      expect(again.result).toEqual({ ok: true, readOnly: false });
    });

    it('rejects with no_access a token without the client role user', async () => {
      const { url } = await start();
      const t = await team();
      const c = await open(
        url,
        t.doc,
        await mint(t.editor.name, { resource_access: { account: { roles: ['user'] } } }),
      );
      expect(c.result).toEqual({ ok: false, reason: 'no_access' });
    });

    it('rejects with auth_unavailable when the signing keys cannot be fetched', async () => {
      // a local JWKS endpoint that fails (no network): 500 for every request
      const jwks = http.createServer((_, res) => res.writeHead(500).end('down'));
      await new Promise<void>((r) => jwks.listen(0, '127.0.0.1', r));
      try {
        const port = (jwks.address() as AddressInfo).port;
        const lines: string[] = [];
        const keySet = createKeySet(new URL(`http://127.0.0.1:${port}/certs`));
        const { url } = await start({}, undefined, lines, keySet);
        const t = await team();
        const c = await open(url, t.doc, t.editor.token);
        expect(c.result).toEqual({ ok: false, reason: 'auth_unavailable' });
        expect(lines.some((l) => l.includes('auth_unavailable'))).toBe(true);
      } finally {
        await new Promise((r) => jwks.close(r));
      }
    });

    it('scenario 3: rejected at connect: no token, expired, wrong aud, foreign space, trashed document, malformed name', async () => {
      const { url } = await start();
      const t = await team();
      const stranger = await user(`s${Math.random().toString(36).slice(2, 8)}`);
      const now = Math.floor(Date.now() / 1000);
      const cases: Array<[string, Promise<Client>]> = [
        ['missing_token', open(url, t.doc, null)],
        [
          'token_expired',
          open(url, t.doc, await mint(t.editor.name, { exp: now - 3600, iat: now - 7200 })),
        ],
        // expired 5 s ago: inside the clock tolerance, so it verifies, but it is rejected at connect
        [
          'token_expired',
          open(url, t.doc, await mint(t.editor.name, { exp: now - 5, iat: now - 600 })),
        ],
        ['invalid_token', open(url, t.doc, await mint(t.editor.name, { aud: ['someone-else'] }))],
        ['forbidden', open(url, t.doc, stranger.token)],
        ['unknown_user', open(url, t.doc, await mint('nobody-at-all'))],
      ];
      for (const [reason, pending] of cases) {
        expect((await pending).result, reason).toEqual({ ok: false, reason });
      }
      const malformed = await connect(url, `doc:${t.doc}`, t.editor.token);
      clients.push(malformed);
      expect(malformed.result).toEqual({ ok: false, reason: 'invalid_document_name' });
      const notUuid = await connect(url, 'document:123', t.editor.token);
      clients.push(notUuid);
      expect(notUuid.result).toEqual({ ok: false, reason: 'invalid_document_name' });
      // a soft-deleted document, and a document of a trashed space
      await q(`update documents set deleted_at = now() where id = $1`, [t.doc]);
      expect((await open(url, t.doc, t.editor.token)).result).toEqual({
        ok: false,
        reason: 'forbidden',
      });
      const t2 = await team();
      await q(`update spaces set deleted_at = now() where id = $1`, [t2.sp]);
      expect((await open(url, t2.doc, t2.owner.token)).result).toEqual({
        ok: false,
        reason: 'forbidden',
      });
      // a document in a subfolder of a trashed folder
      const t3 = await team();
      const inner = await nestedFolder(t3.sp, t3.doc);
      await q(`update folders set deleted_at = now() where id = $1`, [inner.outer]);
      expect((await open(url, t3.doc, t3.owner.token)).result).toEqual({
        ok: false,
        reason: 'forbidden',
      });
    });

    it('trashing a folder above the document during a session closes the connection; restoring it allows reconnecting', async () => {
      const { url } = await start();
      const t = await team();
      const { outer } = await nestedFolder(t.sp, t.doc);
      const e = await open(url, t.doc, t.editor.token);
      expect(e.result).toEqual({ ok: true, readOnly: false });
      await q(`update folders set deleted_at = now() where id = $1`, [outer]);
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      await q(`update folders set deleted_at = null where id = $1`, [outer]);
      expect((await open(url, t.doc, t.editor.token)).result).toEqual({
        ok: true,
        readOnly: false,
      });
    });

    it('moving the document under a trashed folder closes its connections; other documents stay open', async () => {
      const { url } = await start();
      const t = await team();
      const other = await newDoc(t.sp, t.owner.id);
      const trashed = (
        await q<{ id: string }>(
          `insert into folders (space_id, title, deleted_at) values ($1, 'Bin', now()) returning id`,
          [t.sp],
        )
      ).rows[0]!.id;
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, other, t.editor.token);
      expect([e.result, o.result]).toEqual([
        { ok: true, readOnly: false },
        { ok: true, readOnly: false },
      ]);
      // a plain metadata change (document.updated) keeps an accessible connection open
      await q(`update entities set title = 'Renamed' where id = $1`, [t.doc]);
      await new Promise((r) => setTimeout(r, 300));
      expect(e.closed).toBeNull();
      await q(`update documents set home = 'resources', folder_id = $2 where id = $1`, [
        t.doc,
        trashed,
      ]);
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      await new Promise((r) => setTimeout(r, 300));
      expect(o.closed).toBeNull();
    });

    it('trashing a folder, or moving it under a trashed folder, closes the connections below it only', async () => {
      const { url } = await start();
      const t = await team();
      const outside = await newDoc(t.sp, t.owner.id);
      const { outer } = await nestedFolder(t.sp, t.doc);
      const bin = (
        await q<{ id: string }>(
          `insert into folders (space_id, title, deleted_at) values ($1, 'Bin', now()) returning id`,
          [t.sp],
        )
      ).rows[0]!.id;
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, outside, t.editor.token);
      expect([e.result, o.result]).toEqual([
        { ok: true, readOnly: false },
        { ok: true, readOnly: false },
      ]);
      // moving the folder under a trashed folder (folder.updated)
      await q(`update folders set parent_id = $2 where id = $1`, [outer, bin]);
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      await new Promise((r) => setTimeout(r, 300));
      expect(o.closed).toBeNull();
      // back to the root: reconnect; then trash the folder itself (folder.deleted)
      await q(`update folders set parent_id = null where id = $1`, [outer]);
      const e2 = await open(url, t.doc, t.editor.token);
      expect(e2.result).toEqual({ ok: true, readOnly: false });
      await q(`update folders set deleted_at = now() where id = $1`, [outer]);
      await waitFor(() => e2.closed !== null);
      expect(e2.closed).toEqual({ reason: 'access_revoked' });
      expect(o.closed).toBeNull();
    });

    it('archiving the document makes open connections read-only (not closed); unarchiving makes them writable', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      write(e.doc, 'before');
      await stored(t.doc, 'before');
      await waitFor(() => o.text().includes('before'));
      await q(`update documents set archived_at = now() where id = $1`, [t.doc]);
      await sleep(400); // the document.archived recheck
      write(e.doc, 'during');
      await sleep(600); // more than the store debounce
      expect(e.closed).toBeNull();
      expect(o.closed).toBeNull();
      expect(o.text()).not.toContain('during');
      expect(JSON.stringify((await docRow(t.doc)).content)).not.toContain('during');
      // a new connection to an archived document is read-only, also for the owner
      expect((await open(url, t.doc, t.owner.token)).result).toEqual({ ok: true, readOnly: true });
      // not even the owner can checkpoint while archived
      const from = o.replies.length;
      o.send({ type: 'checkpoint' });
      expect(await o.reply(from)).toEqual({ type: 'error', code: 'forbidden' });
      await q(`update documents set archived_at = null where id = $1`, [t.doc]);
      await sleep(400); // the document.unarchived recheck
      write(o.doc, 'after');
      await stored(t.doc, 'after');
      expect(o.closed).toBeNull();
    });

    it('archiving a folder above the document makes its connections read-only; other documents stay writable', async () => {
      const { url } = await start();
      const t = await team();
      const other = await newDoc(t.sp, t.owner.id);
      const { outer } = await nestedFolder(t.sp, t.doc);
      const e = await open(url, t.doc, t.editor.token);
      const x = await open(url, other, t.editor.token);
      await q(`update folders set archived_at = now() where id = $1`, [outer]);
      await sleep(400); // the folder.archived recheck
      write(e.doc, 'hidden');
      write(x.doc, 'elsewhere');
      await stored(other, 'elsewhere');
      await sleep(300);
      expect(e.closed).toBeNull();
      expect(JSON.stringify((await docRow(t.doc)).content)).not.toContain('hidden');
      expect((await open(url, t.doc, t.editor.token)).result).toEqual({ ok: true, readOnly: true });
      await q(`update folders set archived_at = null where id = $1`, [outer]);
      await sleep(400); // the folder.unarchived recheck
      const fresh = await open(url, t.doc, t.editor.token);
      expect(fresh.result).toEqual({ ok: true, readOnly: false });
      write(fresh.doc, 'back');
      await stored(t.doc, 'back');
    });

    it('edits made just before an archive are stored on document.archived (no revision, no new version); later ones are refused', async () => {
      // a long debounce: only the flush on the archive notification can store the edits
      const logs: string[] = [];
      const { server, url } = await start(
        { STORE_DEBOUNCE_MS: '20000', STORE_MAX_DEBOUNCE_MS: '30000' },
        undefined,
        logs,
      );
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      write(e.doc, 'justbefore');
      await waitFor(() => o.text().includes('justbefore')); // the server has applied the edit
      const before = await docRow(t.doc);
      const revs = (await revisions(t.doc)).length;
      await sleep(20);
      await q(`update documents set archived_at = now() where id = $1`, [t.doc]);
      await stored(t.doc, 'justbefore');
      const after = await docRow(t.doc);
      expect(after.version).toBe(before.version + 1); // the archive itself, not the store
      expect((await revisions(t.doc)).length).toBe(revs + 1);
      expect(e.closed).toBeNull();
      // the clients leave: the unload checkpoint of the archived document writes nothing
      e.close();
      o.close();
      await waitFor(() => !server.hocuspocus.hocuspocus.documents.has(documentName(t.doc)));
      await sleep(200);
      expect((await docRow(t.doc)).version).toBe(after.version);
      // compared in SQL (microseconds): no revision after the archive's own
      expect(
        (
          await q(
            `select 1 from revisions r join documents d on d.id = r.entity_id
              where r.entity_id = $1 and r.created_at > d.archived_at`,
            [t.doc],
          )
        ).rowCount,
      ).toBe(0);

      // edits made after the archive time are refused: the archive time lies before the pending edit
      const t2 = await team();
      const e2 = await open(url, t2.doc, t2.editor.token);
      const o2 = await open(url, t2.doc, t2.owner.token);
      write(e2.doc, 'toolate');
      await waitFor(() => o2.text().includes('toolate'));
      const storedAt = (await docRow(t2.doc)).content_updated_at;
      await q(`update documents set archived_at = now() - interval '1 minute' where id = $1`, [
        t2.doc,
      ]);
      // the flush on document.archived attempted the store and the database refused it
      await waitFor(() => logs.some((l) => l.includes('store refused') && l.includes(t2.doc)));
      const row = await docRow(t2.doc);
      expect(JSON.stringify(row.content)).not.toContain('toolate');
      expect(row.content_updated_at).toEqual(storedAt);
      expect(e2.closed).toBeNull();
    });

    /** change_item_kind as the user `by` (security definer, checks their role) at the current version. */
    async function changeKind(
      id: string,
      kind: string,
      by: string,
      values: object,
      backdate = false,
    ) {
      await q('begin');
      try {
        await q(`select set_config('app.user_id', $1, true)`, [by]);
        await q(
          `select change_item_kind($1, $2::entity_type, (select version from entities where id = $1), $3::jsonb)`,
          [id, kind, JSON.stringify(values)],
        );
        // the type change happened before the pending edits (the cut-off lies before them)
        // (tied to the cut-off's source: collab_store_document takes the created_at of the revision of
        // the type change that made the document dormant, not entities.kind_changed_at)
        if (backdate) {
          await q(
            `update revisions set created_at = now() - interval '1 minute'
              where entity_id = $1 and version = (select version from entities where id = $1)`,
            [id],
          );
        }
        await q('commit');
      } catch (err) {
        await q('rollback');
        throw err;
      }
    }

    it('a document that becomes a task: edits made before are stored, its connections close (capture-classify.md 9)', async () => {
      const logs: string[] = [];
      const { server, url } = await start(
        { STORE_DEBOUNCE_MS: '20000', STORE_MAX_DEBOUNCE_MS: '30000' },
        undefined,
        logs,
      );
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      write(e.doc, 'beforechange');
      await waitFor(() => o.text().includes('beforechange'));
      await sleep(20);
      await changeKind(t.doc, 'task', t.owner.id, { title: 'Now a task' });
      // the flush on entity.kind_changed stored the edits in the (now dormant) document row
      await waitFor(async () =>
        (
          (await q<{ p: string }>(`select plain_text as p from documents where id = $1`, [t.doc]))
            .rows[0]!.p ?? ''
        ).includes('beforechange'),
      );
      await waitFor(() => e.closed !== null && o.closed !== null);
      expect(e.closed!.reason).toBe('access_revoked');
      // a new connection is refused: no access to a dormant document
      const late = await open(url, t.doc, t.owner.token);
      expect(late.result.ok).toBe(false);
      await waitFor(() => !server.hocuspocus.hocuspocus.documents.has(documentName(t.doc)));
      const row = await q<{ dormant: boolean; has_unversioned_changes: boolean }>(
        `select dormant, has_unversioned_changes from documents where id = $1`,
        [t.doc],
      );
      expect(row.rows[0]).toEqual({ dormant: true, has_unversioned_changes: true });

      // the race: edits made after the type change (cut-off before them) are refused
      const t2 = await team();
      const e2 = await open(url, t2.doc, t2.editor.token);
      const o2 = await open(url, t2.doc, t2.owner.token);
      write(e2.doc, 'afterchange');
      await waitFor(() => o2.text().includes('afterchange'));
      await changeKind(t2.doc, 'task', t2.owner.id, { title: 'Too late' }, true);
      await waitFor(() => logs.some((l) => l.includes('store refused') && l.includes(t2.doc)));
      await waitFor(() => e2.closed !== null);
      const row2 = await docRow(t2.doc);
      expect(JSON.stringify(row2.content)).not.toContain('afterchange');
    });

    it('seeds the Yjs document from content when ydoc is null (a document created by a type change)', async () => {
      const { server, url } = await start();
      const t = await team();
      await q(`select set_config('app.user_id', $1, false)`, [t.owner.id]);
      const { rows } = await q<{ id: string }>(
        `with _e as (insert into entities (space_id, kind, title, description) values ($1, 'inbox', 'Seed', 'Hello seed\nSecond line') returning id)
         insert into inbox_entries (id, space_id) select _e.id, $1 from _e returning id`,
        [t.sp],
      );
      await q(`select set_config('app.user_id', '', false)`);
      const id = rows[0]!.id;
      const blocks = textToBlocks('Hello seed\nSecond line');
      await changeKind(id, 'document', t.owner.id, {
        title: 'Seed',
        content: blocks,
        plain_text: textToPlainText('Hello seed\nSecond line'),
      });
      expect((await docRow(id)).ydoc).toBeNull();
      const before = await docRow(id);
      const revsBefore = (await revisions(id)).length;
      // a viewer opens it: seeded (ydoc only), no version, no revision, no unversioned change
      const c = await open(url, id, t.viewer.token);
      expect(c.result).toEqual({ ok: true, readOnly: true });
      await waitFor(() => c.text().includes('Hello seed') && c.text().includes('Second line'));
      expect(blocksToPlainText(yDocToBlocks(c.doc))).toBe(
        textToPlainText('Hello seed\nSecond line'),
      );
      const seeded = await docRow(id);
      expect(seeded.ydoc).not.toBeNull();
      expect(seeded.has_unversioned_changes).toBe(false);
      expect(seeded.content_updated_at).toEqual(before.content_updated_at);
      c.close();
      await waitFor(() => !server.hocuspocus.hocuspocus.documents.has(documentName(id)));
      const left = await docRow(id);
      expect(left.version).toBe(before.version);
      expect(await revisions(id)).toHaveLength(revsBefore);
      // the next load starts from the stored state: no second seed (ydoc unchanged)
      const d = await open(url, id, t.editor.token);
      await waitFor(() => d.text().includes('Hello seed'));
      expect(Buffer.from((await docRow(id)).ydoc!).equals(Buffer.from(seeded.ydoc!))).toBe(true);
      expect(d.text().split('Hello seed').length).toBe(2); // the text once, not twice
      d.close();
      await waitFor(() => !server.hocuspocus.hocuspocus.documents.has(documentName(id)));
      expect((await docRow(id)).version).toBe(before.version);
    });

    it('contributors of edits made before an archive reach the checkpoint after the unarchive', async () => {
      const { server, url } = await start({
        STORE_DEBOUNCE_MS: '20000',
        STORE_MAX_DEBOUNCE_MS: '30000',
      });
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      write(e.doc, 'byeditor');
      await waitFor(() => o.text().includes('byeditor'));
      await sleep(20);
      await q(`update documents set archived_at = now() where id = $1`, [t.doc]);
      await stored(t.doc, 'byeditor');
      // everyone leaves: the unload checkpoint of the archived document writes no revision
      const before = (await revisions(t.doc)).length;
      e.close();
      o.close();
      await waitFor(() => !server.hocuspocus.hocuspocus.documents.has(documentName(t.doc)));
      await sleep(200);
      expect((await revisions(t.doc)).length).toBe(before);
      await q(`update documents set archived_at = null where id = $1`, [t.doc]);
      // after the unarchive the owner checkpoints (no edits of their own)
      const o2 = await open(url, t.doc, t.owner.token);
      expect(o2.result).toEqual({ ok: true, readOnly: false });
      const from = o2.replies.length;
      o2.send({ type: 'checkpoint' });
      const done = await o2.reply(from);
      expect(done.type).toBe('checkpoint_done');
      const last = (await revisions(t.doc)).at(-1)!;
      expect(last.content).not.toBeNull();
      expect(JSON.stringify(last.content)).toContain('byeditor');
      expect(last.contributor_ids).toContain(t.editor.id);
    });

    it('archiving a folder stores the pending edits of the documents below it first', async () => {
      const { url } = await start({ STORE_DEBOUNCE_MS: '20000', STORE_MAX_DEBOUNCE_MS: '30000' });
      const t = await team();
      const { outer } = await nestedFolder(t.sp, t.doc);
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      write(e.doc, 'folderflush');
      await waitFor(() => o.text().includes('folderflush'));
      // a document of another space with pending edits is not flushed by this folder's archive
      const other = await team();
      const x = await open(url, other.doc, other.editor.token);
      const y = await open(url, other.doc, other.owner.token);
      write(x.doc, 'otherspace');
      await waitFor(() => y.text().includes('otherspace'));
      await sleep(20);
      await q(`update folders set archived_at = now() where id = $1`, [outer]);
      await stored(t.doc, 'folderflush');
      await sleep(300);
      expect(JSON.stringify((await docRow(other.doc)).content)).not.toContain('otherspace');
    });

    it('deleting a trashed space forever closes the connections of its documents', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      expect(e.result).toEqual({ ok: true, readOnly: false });
      // trash and delete forever in one transaction: the open connection sees both notifications
      await q('begin');
      await q(`select set_config('app.user_id', $1, true)`, [t.owner.id]);
      await q(`update spaces set deleted_at = now() where id = $1`, [t.sp]);
      await q(`select delete_space_forever($1, 'Team')`, [t.sp]);
      await q('commit');
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      expect((await q(`select 1 from documents where id = $1`, [t.doc])).rowCount).toBe(0);
    });

    it("deleting an account (delete_account) closes that user's connections; others stay open", async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      expect(e.result).toEqual({ ok: true, readOnly: false });
      await q('begin');
      await q(`select set_config('app.user_id', $1, true)`, [t.editor.id]);
      await q('select delete_account()');
      await q('commit');
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      expect(o.closed).toBeNull();
      // the deleted sub no longer resolves to a user
      expect((await open(url, t.doc, t.editor.token)).result).toMatchObject({ ok: false });
    });

    it('scenario 4: edit, stop and restart the server, reconnect: the content is there', async () => {
      const first = await start();
      const t = await team();
      const a = await open(first.url, t.doc, t.editor.token);
      write(a.doc, 'survives a restart');
      await stored(t.doc, 'survives a restart');
      a.close();
      await first.server.shutdown();
      // the old instance is gone: a new connection to it fails
      const gone = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(first.url);
        ws.on('open', () => (ws.close(), resolve(false)));
        ws.on('error', () => resolve(true));
      });
      expect(gone).toBe(true);
      const second = await start();
      const b = await open(second.url, t.doc, t.owner.token);
      expect(b.result).toEqual({ ok: true, readOnly: false });
      expect(b.text()).toContain('survives a restart');
      expect(blocknoteFragment(b.doc).length).toBeGreaterThan(0);
    });

    it('scenario 5: after a store the content matches the blocks, the flag is set and the version unchanged', async () => {
      const { url } = await start();
      const t = await team();
      const a = await open(url, t.doc, t.editor.token);
      write(a.doc, 'first block');
      write(a.doc, 'second block');
      await stored(t.doc, 'second block');
      const row = await docRow(t.doc);
      expect(row.content).toEqual(JSON.parse(JSON.stringify(yDocToBlocks(a.doc))));
      expect(row.has_unversioned_changes).toBe(true);
      expect(row.version).toBe(1);
      expect(row.content_updated_at).not.toBeNull();
      // the stored ydoc is the Yjs state of the same blocks
      const copy = new Y.Doc();
      Y.applyUpdate(copy, new Uint8Array(row.ydoc!));
      expect(yDocToBlocks(copy)).toEqual(row.content);
      expect(await revisions(t.doc)).toHaveLength(1);
    });

    it('scenario 6: the last client leaves: a revision with created_by null and the contributors', async () => {
      const { url } = await start();
      const t = await team();
      const a = await open(url, t.doc, t.owner.token);
      const b = await open(url, t.doc, t.editor.token);
      const v = await open(url, t.doc, t.viewer.token);
      write(a.doc, 'by owner');
      await waitFor(() => b.text().includes('by owner'));
      write(b.doc, 'by editor');
      await waitFor(() => a.text().includes('by editor') && b.text().includes('by owner'));
      v.close();
      a.close();
      await sleep(200);
      expect(await revisions(t.doc)).toHaveLength(1); // b is still connected
      b.close();
      await waitFor(async () => (await revisions(t.doc)).length === 2);
      const rev = (await revisions(t.doc))[1]!;
      expect(rev.created_by).toBeNull();
      expect(rev.source).toBe('checkpoint');
      expect([...rev.contributor_ids].sort()).toEqual([t.owner.id, t.editor.id].sort());
      expect(JSON.stringify(rev.content)).toContain('by editor');
      const row = await docRow(t.doc);
      expect(row.has_unversioned_changes).toBe(false);
      expect(row.version).toBe(2);
    });

    it('scenario 7: open and close without edits: no revision', async () => {
      const { url } = await start();
      const t = await team();
      const a = await open(url, t.doc, t.editor.token);
      const b = await open(url, t.doc, t.owner.token);
      await sleep(300);
      a.close();
      b.close();
      await sleep(800);
      expect(await revisions(t.doc)).toHaveLength(1);
      const row = await docRow(t.doc);
      expect([row.version, row.has_unversioned_changes, row.ydoc]).toEqual([1, false, null]);
    });

    it('scenario 8: the checkpoint timer creates a revision only when there are changes', async () => {
      const { url } = await start({ CHECKPOINT_INTERVAL_MS: '400' });
      const t = await team();
      const a = await open(url, t.doc, t.editor.token);
      await sleep(1000); // two intervals without edits
      expect(await revisions(t.doc)).toHaveLength(1);
      write(a.doc, 'timer edit');
      await waitFor(async () => (await revisions(t.doc)).length === 2);
      const rev = (await revisions(t.doc))[1]!;
      expect([rev.created_by, rev.contributor_ids, rev.source]).toEqual([
        null,
        [t.editor.id],
        'checkpoint',
      ]);
      expect(JSON.stringify(rev.content)).toContain('timer edit');
      await sleep(1000); // more intervals, no changes
      expect(await revisions(t.doc)).toHaveLength(2);
      expect(a.result).toEqual({ ok: true, readOnly: false }); // still connected
      expect(a.closed).toBeNull();
    });

    it('scenario 9: manual checkpoint: editor gets checkpoint_done and a revision, viewer gets forbidden', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const v = await open(url, t.doc, t.viewer.token);
      write(e.doc, 'save me');
      e.send({ type: 'checkpoint' });
      expect(await e.reply()).toEqual({ type: 'checkpoint_done', version: 2, created: true });
      const rev = (await revisions(t.doc))[1]!;
      expect([rev.created_by, rev.source, rev.contributor_ids]).toEqual([
        t.editor.id,
        'manual',
        [t.editor.id],
      ]);
      expect(JSON.stringify(rev.content)).toContain('save me');
      // nothing changed since: no revision, still checkpoint_done with the current version
      e.send({ type: 'checkpoint' });
      expect(await e.reply(1)).toEqual({ type: 'checkpoint_done', version: 2, created: false });
      expect(await revisions(t.doc)).toHaveLength(2);
      v.send({ type: 'checkpoint' });
      expect(await v.reply()).toEqual({ type: 'error', code: 'forbidden' });
      v.send({ type: 'restore', version: rev.version });
      expect(await v.reply(1)).toEqual({ type: 'error', code: 'forbidden' });
      v.send({ type: 'restore', version: 0 }); // the role is checked before validation
      expect(await v.reply(2)).toEqual({ type: 'error', code: 'forbidden' });
      e.send({ type: 'bogus' });
      expect(await e.reply(2)).toEqual({ type: 'error', code: 'unknown_message' });
      expect(await revisions(t.doc)).toHaveLength(2);
    });

    it('scenario 10: restore while another user is connected: others_connected', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      write(e.doc, 'version one');
      e.send({ type: 'checkpoint' });
      await e.reply();
      const rid = (await revisions(t.doc))[1]!.version;
      const other = await open(url, t.doc, t.viewer.token); // a viewer counts too
      e.send({ type: 'restore', version: rid });
      expect(await e.reply(1)).toEqual({ type: 'error', code: 'others_connected' });
      expect(await revisions(t.doc)).toHaveLength(2);
      other.close();
      await sleep(200);
      e.send({ type: 'restore', version: rid });
      expect((await e.reply(2)).type).toBe('restore_done');
    });

    it("scenario 11: restore with only the same user's second tab connected succeeds and the tab gets the content", async () => {
      const { url } = await start();
      const t = await team();
      const tab1 = await open(url, t.doc, t.editor.token);
      write(tab1.doc, 'old text');
      tab1.send({ type: 'checkpoint' });
      expect(await tab1.reply()).toEqual({ type: 'checkpoint_done', version: 2, created: true });
      const rid = (await revisions(t.doc))[1]!.version;
      write(tab1.doc, 'new text');
      const tab2 = await open(url, t.doc, t.editor.token);
      await waitFor(() => tab2.text().includes('new text'));
      tab1.send({ type: 'restore', version: rid });
      expect(await tab1.reply(1)).toEqual({ type: 'restore_done', version: 4 });
      await waitFor(() => !tab2.text().includes('new text'));
      expect(tab2.text()).toContain('old text');
      expect(yDocToBlocks(tab2.doc)).toEqual(yDocToBlocks(tab1.doc));
    });

    it('scenario 12: a successful restore creates two revisions; restored_from is set; the content equals the revision', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.owner.token);
      write(e.doc, 'restore target');
      e.send({ type: 'checkpoint' });
      await e.reply();
      const target = (await revisions(t.doc))[1]!;
      write(e.doc, 'later edit');
      await stored(t.doc, 'later edit');
      // a version above the current one or below 1: not_found
      e.send({ type: 'restore', version: 999_999 });
      expect(await e.reply(1)).toEqual({ type: 'error', code: 'not_found' });
      e.send({ type: 'restore', version: 0 });
      expect(await e.reply(2)).toEqual({ type: 'error', code: 'not_found' });
      expect(await revisions(t.doc)).toHaveLength(2);

      e.send({ type: 'restore', version: target.version });
      expect(await e.reply(3)).toEqual({ type: 'restore_done', version: 4 });
      const revs = await revisions(t.doc);
      expect(revs.map((r) => r.version)).toEqual([1, 2, 3, 4]);
      const [before, after] = [revs[2]!, revs[3]!];
      expect(JSON.stringify(before.content)).toContain('later edit');
      expect([before.created_by, before.restored_from, before.source]).toEqual([
        t.owner.id,
        null,
        'manual',
      ]);
      expect([after.created_by, after.restored_from, after.op]).toEqual([t.owner.id, 2, 'restore']);
      expect(after.content).toEqual(target.content);
      const row = await docRow(t.doc);
      expect(row.content).toEqual(target.content);
      expect([row.version, row.has_unversioned_changes]).toEqual([4, false]);
      expect(yDocToBlocks(e.doc)).toEqual(target.content);
    });

    it('a connection opened while a restore runs waits for it and then sees the restored content', async () => {
      let entered!: () => void;
      const inRestore = new Promise<void>((r) => (entered = r));
      let proceed!: () => void;
      const gate = new Promise<void>((r) => (proceed = r));
      const { url } = await start({}, { duringRestore: () => (entered(), gate) });
      const t = await team();
      const e = await open(url, t.doc, t.owner.token);
      write(e.doc, 'restored text');
      e.send({ type: 'checkpoint' });
      expect(await e.reply()).toEqual({ type: 'checkpoint_done', version: 2, created: true });
      const rid = (await revisions(t.doc))[1]!.version;
      write(e.doc, 'text after the target');
      e.send({ type: 'restore', version: rid });
      await inRestore; // the restore holds its lock now
      let joined = false;
      const late = open(url, t.doc, t.editor.token).then((c) => ((joined = true), c));
      await sleep(400);
      expect(joined).toBe(false); // authenticated, but waiting for the restore
      proceed();
      expect(await e.reply(1)).toEqual({ type: 'restore_done', version: 4 });
      const other = await late;
      expect(other.result).toEqual({ ok: true, readOnly: false });
      expect(other.text()).toContain('restored text');
      expect(other.text()).not.toContain('text after the target');
      expect(yDocToBlocks(other.doc)).toEqual((await revisions(t.doc))[3]!.content);
    });

    it('store: a co-edited text is written to plain_text (searched by the API)', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const word = `вомбат${Math.random().toString(36).slice(2, 8).replace(/\d/g, 'x')}`;
      write(e.doc, `текст про ${word}`);
      await stored(t.doc, word);
      const { rows } = await q<{ plain_text: string }>(
        'select plain_text from documents where id = $1',
        [t.doc],
      );
      expect(rows[0]!.plain_text).toBe(`текст про ${word}`);
    });

    it('restore of a metadata-only version', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.owner.token);
      write(e.doc, 'alpha');
      e.send({ type: 'checkpoint' });
      expect(await e.reply()).toEqual({ type: 'checkpoint_done', version: 2, created: true });
      // version 3: a rename only (no content in its revision)
      await q(`update entities set title = 'Renamed' where id = $1`, [t.doc]);
      write(e.doc, 'beta');
      e.send({ type: 'checkpoint' });
      expect(await e.reply(1)).toEqual({ type: 'checkpoint_done', version: 4, created: true });
      const before = await revisions(t.doc);
      expect(before[2]!.content).toBeNull();

      e.send({ type: 'restore', version: 3 });
      expect(await e.reply(2)).toEqual({ type: 'restore_done', version: 5 });
      const revs = await revisions(t.doc);
      expect(revs.map((r) => r.version)).toEqual([1, 2, 3, 4, 5]);
      expect([revs[4]!.op, revs[4]!.restored_from]).toEqual(['restore', 3]);
      // the content as of version 3 is the content of version 2
      expect(revs[4]!.content).toEqual(before[1]!.content);
      expect((await docRow(t.doc)).content).toEqual(before[1]!.content);
      expect(e.text()).toContain('alpha');
      expect(e.text()).not.toContain('beta');
    });

    it('restore with an invalid version gives not_found', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      // never edited: version 1 exists but has no content at or before it
      e.send({ type: 'restore', version: 1 });
      expect(await e.reply()).toEqual({ type: 'error', code: 'not_found' });
      write(e.doc, 'some text');
      e.send({ type: 'checkpoint' });
      expect(await e.reply(1)).toEqual({ type: 'checkpoint_done', version: 2, created: true });
      // above the current version
      e.send({ type: 'restore', version: 3 });
      expect(await e.reply(2)).toEqual({ type: 'error', code: 'not_found' });
      // version 0 (and a negative one): rejected by the schema (positive), answered not_found
      e.send({ type: 'restore', version: 0 });
      expect(await e.reply(3)).toEqual({ type: 'error', code: 'not_found' });
      e.send({ type: 'restore', version: -2 });
      expect(await e.reply(4)).toEqual({ type: 'error', code: 'not_found' });
      // above the int range (rejected by the schema's max), answered not_found
      e.send({ type: 'restore', version: 2 ** 31 });
      expect(await e.reply(5)).toEqual({ type: 'error', code: 'not_found' });
      // still before any content
      e.send({ type: 'restore', version: 1 });
      expect(await e.reply(6)).toEqual({ type: 'error', code: 'not_found' });
      expect(await revisions(t.doc)).toHaveLength(2);
      expect(e.text()).toContain('some text');
      // the document is trashed during the session: the connection is closed (access_revoked)
      // before any restore could run, so no request reaches the server any more
      await q(`update documents set deleted_at = now() where id = $1`, [t.doc]);
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      // only the trash itself added a revision (version 3); no restore
      const revs = await revisions(t.doc);
      expect(revs).toHaveLength(3);
      expect(revs.some((r) => r.op === 'restore')).toBe(false);
    });

    it('restore of the current content succeeds and adds a restore revision', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      write(e.doc, 'x');
      e.send({ type: 'checkpoint' });
      expect(await e.reply()).toEqual({ type: 'checkpoint_done', version: 2, created: true });
      const textBefore = e.text();
      e.send({ type: 'restore', version: 2 });
      expect(await e.reply(1)).toEqual({ type: 'restore_done', version: 3 });
      const revs = await revisions(t.doc);
      expect(revs.map((r) => r.version)).toEqual([1, 2, 3]);
      expect([revs[2]!.op, revs[2]!.restored_from]).toEqual(['restore', 2]);
      expect(revs[2]!.content).toEqual(revs[1]!.content);
      expect(JSON.stringify(yDocToBlocks(e.doc))).toBe(textBefore);
    });

    it('scenario 13: removed or downgraded during a session: closed; on reconnect rejected or read-only', async () => {
      const { url } = await start();
      const t = await team();
      const e = await open(url, t.doc, t.editor.token);
      const o = await open(url, t.doc, t.owner.token);
      // downgrade the editor to viewer
      await q(`update space_members set role = 'viewer' where space_id = $1 and user_id = $2`, [
        t.sp,
        t.editor.id,
      ]);
      await waitFor(() => e.closed !== null);
      expect(e.closed).toEqual({ reason: 'access_revoked' });
      expect(o.closed).toBeNull();
      const again = await open(url, t.doc, t.editor.token);
      expect(again.result).toEqual({ ok: true, readOnly: true });
      // remove the member
      await q(`delete from space_members where space_id = $1 and user_id = $2`, [
        t.sp,
        t.editor.id,
      ]);
      await waitFor(() => again.closed !== null);
      expect((await open(url, t.doc, t.editor.token)).result).toEqual({
        ok: false,
        reason: 'forbidden',
      });
      expect(o.closed).toBeNull();
      // trashing the document closes every connection of it
      await q(`update documents set deleted_at = now() where id = $1`, [t.doc]);
      await waitFor(() => o.closed !== null);
    });

    it('scenario 14: a store reaches SSE subscribers of the same space as document.content, not others', async () => {
      const { url } = await start();
      const apiConfig = loadApiConfig({
        OIDC_ISSUER: ISS,
        DATABASE_URL: apiUrl,
        WEB_BASE_URL: 'https://web.example.test',
      });
      const app = await buildApp({
        config: apiConfig,
        keySet: createLocalJWKSet({ keys: [jwk] }),
        db: createDb(apiUrl),
        live: { listenUrl: apiUrl, heartbeatMs: 1000 },
      });
      try {
        await app.listen({ port: 0, host: '127.0.0.1' });
        const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
        // users are created by the API first (GET /api/me), then given access
        const names = ['sse-editor', 'sse-viewer', 'sse-outsider'];
        const tokens = await Promise.all(names.map((n) => mint(n)));
        const ids: string[] = [];
        for (const token of tokens) {
          const res = await app.inject({
            method: 'GET',
            url: '/api/me',
            headers: { authorization: `Bearer ${token}` },
          });
          ids.push((res.json() as { id: string }).id);
        }
        const [editorId, viewerId] = ids as [string, string];
        const sp = await space(editorId, { [viewerId]: 'viewer' });
        const doc = await newDoc(sp, editorId);
        const viewerStream = openStream(base, tokens[1]!);
        const outsiderStream = openStream(base, tokens[2]!);
        await Promise.all([viewerStream.opened, outsiderStream.opened]);
        await waitFor(
          () =>
            viewerStream.messages.some((m) => m.type === 'ready') &&
            outsiderStream.messages.some((m) => m.type === 'ready'),
        );
        const e = await open(url, doc, tokens[0]!);
        write(e.doc, 'live text');
        await waitFor(() => viewerStream.messages.some((m) => m.type === 'document.content'));
        const msg = viewerStream.messages.find((m) => m.type === 'document.content')!;
        const row = await docRow(doc);
        expect(msg).toEqual({
          type: 'document.content',
          id: doc,
          spaceId: sp,
          contentUpdatedAt: row.content_updated_at!.toISOString(),
        });
        await sleep(300);
        expect(outsiderStream.messages.map((m) => m.type)).toEqual(['ready']);
        // a checkpoint is a normal document.updated with the new version
        e.send({ type: 'checkpoint' });
        expect(await e.reply()).toEqual({ type: 'checkpoint_done', version: 2, created: true });
        await waitFor(() =>
          viewerStream.messages.some(
            (m) => m.type === 'document.updated' && 'version' in m && m.version === 2,
          ),
        );
        viewerStream.close();
        outsiderStream.close();
      } finally {
        await app.close();
      }
    });

    it('scenario 15: graceful shutdown with unsaved edits: the edits are in the database and in a revision', async () => {
      const { server, url } = await start({
        STORE_DEBOUNCE_MS: '60000',
        STORE_MAX_DEBOUNCE_MS: '60000',
      });
      const t = await team();
      const a = await open(url, t.doc, t.editor.token);
      write(a.doc, 'unsaved at shutdown');
      await waitFor(() => a.provider.unsyncedChanges === 0);
      await sleep(100);
      expect(JSON.stringify((await docRow(t.doc)).content)).not.toContain('unsaved at shutdown');
      await server.shutdown();
      const row = await docRow(t.doc);
      expect(JSON.stringify(row.content)).toContain('unsaved at shutdown');
      expect([row.version, row.has_unversioned_changes]).toEqual([2, false]);
      const revs = await revisions(t.doc);
      expect(revs).toHaveLength(2);
      expect(JSON.stringify(revs[1]!.content)).toContain('unsaved at shutdown');
      expect(revs[1]!.contributor_ids).toEqual([t.editor.id]);
      expect(revs[1]!.created_by).toBeNull();
    });
  },
);
