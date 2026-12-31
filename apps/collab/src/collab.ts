import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server, type Connection, type Document } from '@hocuspocus/server';
import {
  AccessTokenError,
  createAccessTokenVerifier,
  KEYS_UNAVAILABLE,
  NO_ACCESS,
  type JWTVerifyGetKey,
} from '@organizer/auth';
import type { DB, SpaceRole } from '@organizer/db';
import {
  blocknoteFragment,
  blocksToPlainText,
  blocksToYXmlFragment,
  yDocToBlocks,
} from '@organizer/editor';
import {
  CollabRequest,
  parseDocumentName,
  type CollabErrorCode,
  type CollabReply,
} from '@organizer/shared';
import type { Kysely } from 'kysely';
import pino, { type Logger } from 'pino';
import * as Y from 'yjs';
import type { CollabConfig } from './config.js';
import { createCollabStore, NotFoundError, NotMemberError, type CollabStore } from './db.js';
import { createListener, type Listener } from './listener.js';

/** WebSocket message limit (ws `maxPayload`). */
export const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
/** A stored Yjs state above this size is logged as a warning (it is still stored). */
export const LARGE_YDOC_BYTES = 5 * 1024 * 1024;
/** An authenticated connection that never reaches `connected` stops counting after this long. */
const PENDING_TTL_MS = 10_000;

/** Per-connection context set by onAuthenticate. */
export interface CollabContext {
  userId: string;
  docId: string;
  role: SpaceRole;
  /** The token's `exp` in ms since the epoch (null: the token has none, the connection stays open). */
  expiresAt: number | null;
}

/** setTimeout's largest delay; a longer wait is re-armed. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface CollabOptions {
  config: CollabConfig;
  /** Signing keys: `createRemoteJWKSet(jwksUri)` in production, a local set in tests. */
  keySet: JWTVerifyGetKey;
  /** Kysely over a login role granted organizer_collab; owned (destroyed) by the server. */
  db: Kysely<DB>;
  /** Connection string of the LISTEN connection; without it access is not revoked live. */
  listenUrl?: string;
  logger?: Logger;
  /** True once the signing keys are loaded (readiness); default always true. */
  jwksReady?: () => boolean;
  /** Bind address (default: all interfaces). */
  address?: string;
  /** Readiness query budget in ms (default 2000). */
  readyTimeoutMs?: number;
  /**
   * @internal Test only (never set in server.ts): awaited inside a restore, after the first
   * checkpoint and before the replace.
   */
  testHooks?: { duringRestore?: () => Promise<void> };
}

export interface CollabServer {
  readonly hocuspocus: Server<CollabContext>;
  /** Starts the LISTEN connection and the WebSocket/HTTP server; resolves to the bound port. */
  listen(): Promise<number>;
  /**
   * Graceful shutdown: stop accepting connections, store and checkpoint every loaded document,
   * close all connections, the LISTEN connection and the database pool.
   */
  shutdown(): Promise<void>;
}

/** An onAuthenticate rejection: Hocuspocus sends `reason` to the client (permission denied). */
class Rejection {
  constructor(readonly reason: string) {}
}

interface Pending {
  userId: string;
  timer: NodeJS.Timeout;
}

/** The Hocuspocus co-editing server of Organizer documents (ADR-018). */
export function createCollabServer(opts: CollabOptions): CollabServer {
  const { config } = opts;
  const log = opts.logger ?? pino({ name: 'collab' });
  const store: CollabStore = createCollabStore(opts.db);
  const verifier = createAccessTokenVerifier({
    issuer: config.issuer,
    audience: config.audience,
    clientId: config.clientId,
    clockToleranceSec: config.jwtClockToleranceSec,
    keySet: opts.keySet,
  });

  let shuttingDown = false;
  /** Users whose updates were applied since the last checkpoint, per document name. */
  const contributors = new Map<string, Set<string>>();
  /** The Yjs state last loaded or stored, per document name (an identical state is not stored again). */
  const lastStored = new Map<string, Uint8Array>();
  /**
   * The time of the last change not yet stored, per document name: passed to the store as the edit
   * time, so the final store of edits made before an archive is accepted (collab_store_document).
   */
  const lastChangeAt = new Map<string, Date>();
  /** The space of each loaded document (from collab_load_document; a document never changes space). */
  const spaceOf = new Map<string, string>();
  const checkpointTimers = new Map<string, NodeJS.Timeout>();
  /** Authenticated connections not yet registered on their document (key: socketId). */
  const pending = new Map<string, Map<string, Pending>>();
  /** Running content restores, per document name; new connections wait for them. */
  const restoring = new Map<string, Promise<void>>();

  const docIdOf = (name: string): string => parseDocumentName(name)!;

  function addPending(name: string, socketId: string, userId: string): void {
    const map = pending.get(name) ?? new Map<string, Pending>();
    pending.set(name, map);
    clearTimeout(map.get(socketId)?.timer);
    const timer = setTimeout(() => removePending(name, socketId), PENDING_TTL_MS);
    timer.unref();
    map.set(socketId, { userId, timer });
  }

  function removePending(name: string, socketId: string): void {
    const map = pending.get(name);
    const entry = map?.get(socketId);
    if (!map || !entry) return;
    clearTimeout(entry.timer);
    map.delete(socketId);
    if (map.size === 0) pending.delete(name);
  }

  /** User ids with a connection on the document, established or authenticated and on its way. */
  function connectedUsers(document: Document): Set<string> {
    const users = new Set<string>();
    for (const c of document.getConnections()) users.add((c.context as CollabContext).userId);
    for (const p of pending.get(document.name)?.values() ?? []) users.add(p.userId);
    return users;
  }

  async function storeNow(name: string, document: Document): Promise<void> {
    const state = Y.encodeStateAsUpdate(document);
    const previous = lastStored.get(name);
    if (previous && Buffer.from(previous).equals(Buffer.from(state))) return;
    const docId = docIdOf(name);
    const content = yDocToBlocks(document);
    if (state.byteLength > LARGE_YDOC_BYTES) {
      log.warn({ docId, bytes: state.byteLength }, 'collab: large document state');
    }
    const editedAt = lastChangeAt.get(name);
    try {
      await store.storeDocument(
        docId,
        state,
        content,
        blocksToPlainText(content),
        editedAt ?? new Date(),
      );
    } catch (err) {
      if (err instanceof NotFoundError) {
        // Trashed, deleted, or archived before these edits were made (read only, ADR-021): refused.
        log.warn(
          { docId },
          'collab: store refused, the document is gone, in the trash or archived (read only)',
        );
        return;
      }
      throw err;
    }
    // a change applied while storing keeps its own (later) time for the next store
    if (lastChangeAt.get(name) === editedAt) lastChangeAt.delete(name);
    lastStored.set(name, state);
    log.info({ docId, bytes: state.byteLength }, 'collab: stored');
  }

  /**
   * A document never stored by collab but with a block tree (`ydoc` null, `content` set: created by a
   * type change, capture-classify.md 6, 9): its Yjs state is built from the blocks once (fragment
   * BLOCKNOTE_FRAGMENT) and written with collab_seed_document (ydoc only: no version, no revision, no
   * unversioned change, also for a viewer or an archived document), so every later load starts from
   * the same Yjs state instead of seeding again with other client ids. If a state was written meanwhile,
   * that one is loaded instead. Not an edit: `lastChangeAt` stays unset, `lastStored` is the seed.
   */
  async function seedFromContent(
    name: string,
    document: Document,
    blocks: unknown[],
  ): Promise<void> {
    const docId = docIdOf(name);
    const scratch = new Y.Doc();
    blocksToYXmlFragment(blocks, blocknoteFragment(scratch));
    const seed = Y.encodeStateAsUpdate(scratch);
    scratch.destroy();
    if (await store.seedDocument(docId, seed)) {
      Y.applyUpdate(document, seed);
      log.info({ docId, blocks: blocks.length }, 'collab: seeded from content');
    } else {
      const loaded = await store.loadDocument(docId);
      if (loaded.state) Y.applyUpdate(document, loaded.state);
    }
    lastStored.set(name, Y.encodeStateAsUpdate(document));
  }

  /** A forced store, serialized with Hocuspocus' own stores of the document. */
  function forceStore(name: string, document: Document): Promise<void> {
    return document.saveMutex.runExclusive(() => storeNow(name, document));
  }

  /** Per-document lock: every checkpoint and the whole restore of a document run one at a time. */
  const docLocks = new Map<string, Promise<void>>();
  async function withDocLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const previous = docLocks.get(name) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => mine);
    docLocks.set(name, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (docLocks.get(name) === tail) docLocks.delete(name);
    }
  }

  /**
   * A checkpoint (caller holds the document lock): the contributor set is taken and swapped first,
   * then a forced store and `collab_create_checkpoint`; the set is put back if either fails.
   * Contributors who are no longer members of the space are left out here; the function also drops
   * any who stop being members before it runs (only a non-member initiator fails, NotMemberError).
   * For an archived document the function writes no revision but keeps the contributors
   * in the database (`unversioned_contributor_ids`) for the checkpoint after the unarchive, so the
   * swapped-out set is not lost even when the document unloads meanwhile. Returns the version and
   * whether a revision was created.
   */
  async function checkpointLocked(
    name: string,
    document: Document,
    createdBy: string | null,
    restoredFromVersion?: number,
  ): Promise<{ version: number; created: boolean }> {
    const docId = docIdOf(name);
    const set = contributors.get(name) ?? new Set<string>();
    contributors.set(name, new Set());
    let result: { version: number; created: boolean };
    let ids: string[] = [];
    try {
      await forceStore(name, document);
      const candidates = new Set(set);
      if (createdBy !== null && restoredFromVersion !== undefined) candidates.add(createdBy);
      for (const id of candidates) {
        if ((await store.checkAccess(id, docId)) !== null) ids.push(id);
      }
      ids = ids.sort();
      result = await store.createCheckpoint(docId, createdBy, ids, restoredFromVersion);
    } catch (err) {
      const now = contributors.get(name) ?? new Set<string>();
      for (const id of set) now.add(id);
      contributors.set(name, now);
      throw err;
    }
    log.info(
      {
        docId,
        version: result.version,
        created: result.created,
        contributors: ids.length,
        createdBy,
      },
      'collab: checkpoint',
    );
    return result;
  }

  function checkpoint(
    name: string,
    document: Document,
    createdBy: string | null,
  ): Promise<{ version: number; created: boolean }> {
    return withDocLock(name, () => checkpointLocked(name, document, createdBy));
  }

  async function checkpointQuietly(name: string, document: Document, why: string): Promise<void> {
    try {
      await checkpoint(name, document, null);
    } catch (err) {
      if (err instanceof NotFoundError) return;
      log.error({ err, docId: docIdOf(name), why }, 'collab: checkpoint failed');
    }
  }

  function stopTimer(name: string): void {
    clearInterval(checkpointTimers.get(name));
    checkpointTimers.delete(name);
  }

  function reply(connection: Connection, message: CollabReply): void {
    connection.sendStateless(JSON.stringify(message));
  }
  const fail = (connection: Connection, code: CollabErrorCode) =>
    reply(connection, { type: 'error', code });

  async function restore(
    connection: Connection,
    document: Document,
    targetVersion: number,
  ): Promise<void> {
    const name = document.name;
    const { userId, docId } = connection.context as CollabContext;
    // Another restore of this document first (e.g. a second tab of the same user).
    while (restoring.has(name)) await restoring.get(name);
    // The check and taking the lock run in one synchronous step: no connection can slip in
    // between (onAuthenticate registers in `pending` synchronously after waiting for the lock).
    for (const other of connectedUsers(document)) {
      if (other !== userId) return fail(connection, 'others_connected');
    }
    let release!: () => void;
    restoring.set(
      name,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      let content: unknown[];
      try {
        content = await store.loadContentAt(docId, targetVersion);
      } catch (err) {
        if (err instanceof NotFoundError) return fail(connection, 'not_found');
        throw err;
      }
      // The whole replace runs under the document lock: no timer, manual or unload checkpoint can
      // take the stored changes between the replace and the restore checkpoint.
      const version = await withDocLock(name, async () => {
        await checkpointLocked(name, document, userId);
        await opts.testHooks?.duringRestore?.();
        document.transact(
          () => {
            const fragment = blocknoteFragment(document);
            fragment.delete(0, fragment.length);
            blocksToYXmlFragment(content, fragment);
          },
          { source: 'local', skipStoreHooks: true },
        );
        // The replace always changes the Yjs state (new items), so the store sets the flag and the
        // restore revision is written even when the restored content equals the current one.
        return (await checkpointLocked(name, document, userId, targetVersion)).version;
      });
      log.info({ docId, userId, version, from: targetVersion }, 'collab: restored');
      reply(connection, { type: 'restore_done', version });
    } catch (err) {
      if (err instanceof NotFoundError) return fail(connection, 'not_found');
      if (err instanceof NotMemberError) return fail(connection, 'forbidden');
      log.error({ err, docId }, 'collab: restore failed');
      fail(connection, 'internal');
    } finally {
      restoring.delete(name);
      release();
    }
  }

  /**
   * Re-checks a connection's access; closes it when access is gone or downgraded to viewer. On an
   * archive change (`archive: true`: `document.archived|unarchived`, `folder.archived|unarchived`) a
   * connection whose role drops to viewer is made read-only instead of closed (an archived document is
   * read only for everyone, PA-11 c6), and a read-only connection whose role is editor or owner again
   * becomes writable (the document was unarchived).
   */
  async function recheck(connection: Connection, archive = false): Promise<void> {
    const ctx = connection.context as CollabContext;
    let role: SpaceRole | null;
    try {
      role = await store.checkAccess(ctx.userId, ctx.docId);
    } catch (err) {
      log.warn({ err, docId: ctx.docId }, 'collab: access re-check failed');
      return;
    }
    if (archive && role !== null) {
      const readOnly = role === 'viewer';
      if (connection.readOnly !== readOnly) {
        log.info(
          { userId: ctx.userId, docId: ctx.docId, role },
          readOnly
            ? 'collab: document archived; read-only'
            : 'collab: document unarchived; writable',
        );
        connection.readOnly = readOnly;
      }
      ctx.role = role;
      return;
    }
    if (role === null || (role === 'viewer' && !connection.readOnly)) {
      log.info(
        { userId: ctx.userId, docId: ctx.docId, role },
        'collab: access revoked; closing the connection',
      );
      connection.close({ code: 4403, reason: 'access_revoked' });
      return;
    }
    ctx.role = role;
  }

  function connectionsWhere(pred: (c: Connection, d: Document) => boolean): Connection[] {
    const out: Connection[] = [];
    for (const d of server.hocuspocus.documents.values()) {
      for (const c of d.getConnections()) if (pred(c, d)) out.push(c);
    }
    return out;
  }

  let queue: Promise<void> = Promise.resolve();
  function enqueue(task: () => Promise<void>): void {
    queue = queue
      .then(task)
      .catch((err: unknown) => log.warn({ err }, 'collab: revocation task failed'));
  }

  function onNotification(payload: string): void {
    let msg: { type?: unknown; id?: unknown; spaceId?: unknown };
    try {
      msg = JSON.parse(payload) as typeof msg;
    } catch {
      return;
    }
    const { type, id, spaceId } = msg;
    if (typeof type !== 'string' || typeof id !== 'string') return;
    if (type === 'member.deleted' || type === 'member.updated') {
      enqueue(async () => {
        const conns = connectionsWhere((c) => (c.context as CollabContext).userId === id);
        for (const c of conns) await recheck(c);
      });
    } else if (
      type === 'document.deleted' ||
      type === 'task.deleted' ||
      type === 'event.deleted' ||
      type === 'inbox.deleted'
    ) {
      enqueue(async () => {
        for (const c of connectionsWhere((_, d) => parseDocumentName(d.name) === id)) {
          closeTrashed(c);
        }
      });
    } else if (type === 'document.updated') {
      // a move (into a trashed folder, …) can hide the document: recheck its connections
      enqueue(async () => {
        for (const c of connectionsWhere((_, d) => parseDocumentName(d.name) === id)) {
          await recheck(c);
        }
      });
    } else if (
      type === 'document.archived' ||
      type === 'document.unarchived' ||
      type === 'task.archived' ||
      type === 'task.unarchived' ||
      type === 'event.archived' ||
      type === 'event.unarchived' ||
      type === 'inbox.archived' ||
      type === 'inbox.unarchived'
    ) {
      // archived: read only for everyone; unarchived: writable again for editors and owners. On
      // archive the pending edits are stored first: made before the archive, they are accepted.
      enqueue(async () => {
        if (type.endsWith('.archived')) {
          await flushWhere((d) => parseDocumentName(d.name) === id);
        }
        for (const c of connectionsWhere((_, d) => parseDocumentName(d.name) === id)) {
          await recheck(c, true);
        }
      });
    } else if (type === 'folder.archived' || type === 'folder.unarchived') {
      // every document below the folder is archived or unarchived with it (which ones is not known
      // here: on archive every loaded document of that space with pending edits is stored first)
      enqueue(async () => {
        if (type === 'folder.archived') {
          await flushWhere((d) => spaceOf.get(d.name) === spaceId);
        }
        for (const c of connectionsWhere(() => true)) await recheck(c, true);
      });
    } else if (type === 'entity.kind_changed') {
      // a loaded document that became another kind (capture-classify.md 9): its pending edits are
      // stored first (made before the change, they are accepted: kind_changed_at is the cut-off), then
      // its connections lose access (collab_check_access: no access to a dormant document) and close
      enqueue(async () => {
        await flushWhere((d) => parseDocumentName(d.name) === id);
        for (const c of connectionsWhere((_, d) => parseDocumentName(d.name) === id)) {
          await recheck(c);
        }
      });
    } else if (type === 'space.deleted' || type === 'folder.deleted' || type === 'folder.updated') {
      // a folder trashed, or moved under a trashed folder, hides every document below it
      enqueue(recheckAll);
    }
  }

  /**
   * Stores the pending edits of the loaded documents matching `pred` now (not after the debounce), so
   * edits made before an archive reach the database before the connections become read-only.
   */
  async function flushWhere(pred: (d: Document) => boolean): Promise<void> {
    for (const [name, document] of server.hocuspocus.documents) {
      if (!pred(document) || !lastChangeAt.has(name)) continue;
      try {
        await forceStore(name, document);
      } catch (err) {
        log.warn(
          { err, docId: docIdOf(name) },
          'collab: store before archive or type change failed',
        );
      }
    }
  }

  function closeTrashed(c: Connection): void {
    const ctx = c.context as CollabContext;
    log.info({ userId: ctx.userId, docId: ctx.docId }, 'collab: document trashed; closing');
    c.close({ code: 4403, reason: 'access_revoked' });
  }

  async function recheckAll(): Promise<void> {
    for (const c of connectionsWhere(() => true)) await recheck(c);
  }

  /**
   * Token expiry: a connection is closed with reason `token_expired` (code 4401) when its token's
   * `exp` passes (the token is checked only at connect); the client reconnects with a fresh token.
   * Keyed by socket and document (one socket may carry several documents).
   */
  const expiryTimers = new Map<string, NodeJS.Timeout>();
  function armExpiry(documentName: string, socketId: string, connection: Connection): void {
    const key = `${socketId}\u0000${documentName}`;
    clearExpiry(documentName, socketId);
    const { expiresAt, userId, docId } = connection.context as CollabContext;
    if (expiresAt === null) return;
    const delay = expiresAt - Date.now();
    const timer = setTimeout(
      () => {
        expiryTimers.delete(key);
        if (Date.now() < expiresAt) return armExpiry(documentName, socketId, connection);
        log.info({ userId, docId }, 'collab: token expired; closing the connection');
        connection.close({ code: 4401, reason: 'token_expired' });
      },
      Math.min(Math.max(delay, 0), MAX_TIMER_MS),
    );
    timer.unref?.();
    expiryTimers.set(key, timer);
  }
  function clearExpiry(documentName: string, socketId: string): void {
    const key = `${socketId}\u0000${documentName}`;
    const timer = expiryTimers.get(key);
    if (timer) clearTimeout(timer);
    expiryTimers.delete(key);
  }

  let listener: Listener | null = null;
  if (opts.listenUrl) {
    listener = createListener({
      connectionString: opts.listenUrl,
      onNotification,
      onReconnect: () => enqueue(recheckAll),
      log,
    });
  }

  async function ready(): Promise<boolean> {
    if (opts.jwksReady && !opts.jwksReady()) return false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const budget = opts.readyTimeoutMs ?? 2000;
      await Promise.race([
        store.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('readiness query timed out')), budget);
        }),
      ]);
      return true;
    } catch (err) {
      log.warn({ err }, 'collab: readiness check failed: database unavailable');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** HEAD gets the same status and headers as GET (Content-Length of the GET body), no body. */
  function sendJson(res: ServerResponse, status: number, body: unknown, head = false): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
    });
    res.end(head ? undefined : text);
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0];
    const version = config.appVersion;
    // HEAD is answered like GET (uptime monitors such as UptimeRobot's free plan use HEAD).
    const head = req.method === 'HEAD';
    const getOrHead = head || req.method === 'GET';
    if (getOrHead && path === '/health') return sendJson(res, 200, { status: 'ok', version }, head);
    if (getOrHead && path === '/health/ready') {
      const ok = await ready();
      return sendJson(res, ok ? 200 : 503, { status: ok ? 'ok' : 'unavailable', version }, head);
    }
    sendJson(res, 404, { error: 'not_found' });
  }

  const server: Server<CollabContext> = new Server<CollabContext>({
    name: 'organizer-collab',
    port: config.port,
    ...(opts.address === undefined ? {} : { address: opts.address }),
    quiet: true,
    stopOnSignals: false,
    debounce: config.storeDebounceMs,
    maxDebounce: config.storeMaxDebounceMs,
    unloadImmediately: true,
    websocketOptions: { maxPayload: MAX_PAYLOAD_BYTES },

    async onRequest({ request, response }) {
      await handleRequest(request, response);
      // A falsy rejection stops Hocuspocus' default answer without logging an error.
      throw null;
    },

    async onAuthenticate({ documentName, token, connectionConfig, socketId }) {
      const reject = (reason: string, extra: object = {}): never => {
        log.warn({ reason, documentName, ...extra }, 'collab: connection rejected');
        throw new Rejection(reason);
      };
      if (shuttingDown) reject('shutting_down');
      const docId = parseDocumentName(documentName);
      if (docId === null) return reject('invalid_document_name');
      if (!token) return reject('missing_token');
      let sub: string;
      let expiresAt: number | null;
      try {
        const claims = await verifier.verify(token);
        sub = claims.sub;
        expiresAt = typeof claims.exp === 'number' ? claims.exp * 1000 : null;
      } catch (err) {
        if (err instanceof AccessTokenError) {
          // the signing keys could not be fetched (Keycloak down): not the token's fault
          if (err.reason === KEYS_UNAVAILABLE) {
            return reject('auth_unavailable', { detail: err.detail });
          }
          // a valid token without the client role `user`
          if (err.reason === NO_ACCESS) return reject('no_access');
          return reject(err.reason === 'expired' ? 'token_expired' : 'invalid_token', {
            detail: err.reason,
          });
        }
        throw err;
      }
      // accepted only through the clock tolerance: already expired, so reject instead of closing at once
      if (expiresAt !== null && expiresAt <= Date.now()) {
        return reject('token_expired', { detail: 'expired_within_tolerance' });
      }
      const userId = await store.resolveUser(sub);
      if (userId === null) return reject('unknown_user', { docId });
      const role = await store.checkAccess(userId, docId);
      if (role === null) return reject('forbidden', { userId, docId });
      // Wait for a running restore of this document; then register synchronously (see restore).
      while (restoring.has(documentName)) await restoring.get(documentName);
      if (shuttingDown) reject('shutting_down');
      addPending(documentName, socketId, userId);
      if (role === 'viewer') connectionConfig.readOnly = true;
      return { userId, docId, role, expiresAt } satisfies CollabContext;
    },

    async connected({ documentName, socketId, context, connection }) {
      removePending(documentName, socketId);
      armExpiry(documentName, socketId, connection);
      log.info(
        { userId: context.userId, docId: context.docId, role: context.role },
        'collab: connected',
      );
    },

    async onDisconnect({ documentName, socketId, context }) {
      removePending(documentName, socketId);
      clearExpiry(documentName, socketId);
      log.info(
        { userId: context?.userId, docId: context?.docId, role: context?.role },
        'collab: disconnected',
      );
    },

    async onLoadDocument({ documentName, document }) {
      let state: Uint8Array | null;
      let seed: unknown[] | null;
      try {
        const loaded = await store.loadDocument(docIdOf(documentName));
        state = loaded.state;
        seed = loaded.content;
        spaceOf.set(documentName, loaded.spaceId);
      } catch (err) {
        // Every connection waiting for this load fails with it: they never reach `connected`.
        for (const socketId of [...(pending.get(documentName)?.keys() ?? [])]) {
          removePending(documentName, socketId);
        }
        throw err;
      }
      if (state) Y.applyUpdate(document, state);
      lastStored.set(documentName, Y.encodeStateAsUpdate(document));
      contributors.set(documentName, new Set());
      if (!state && seed && seed.length > 0) await seedFromContent(documentName, document, seed);
    },

    async afterLoadDocument({ documentName, document }) {
      stopTimer(documentName);
      const timer = setInterval(() => {
        void checkpointQuietly(documentName, document, 'interval');
      }, config.checkpointIntervalMs);
      checkpointTimers.set(documentName, timer);
    },

    async onChange({ documentName, connection }) {
      // The time of the last change not yet stored (the edit time of the next store).
      lastChangeAt.set(documentName, new Date());
      // Only updates applied from a read-write connection count; a viewer's are dropped earlier.
      if (!connection || connection.readOnly) return;
      const set = contributors.get(documentName) ?? new Set<string>();
      set.add((connection.context as CollabContext).userId);
      contributors.set(documentName, set);
    },

    async onStoreDocument({ documentName, document }) {
      await storeNow(documentName, document);
    },

    async beforeUnloadDocument({ documentName, document }) {
      // The last client left (or shutdown): stop the timer, then an automatic checkpoint.
      stopTimer(documentName);
      await checkpointQuietly(documentName, document, 'unload');
    },

    async afterUnloadDocument({ documentName }) {
      stopTimer(documentName);
      contributors.delete(documentName);
      lastStored.delete(documentName);
      lastChangeAt.delete(documentName);
      spaceOf.delete(documentName);
    },

    async onStateless({ connection, document, payload }) {
      // Role first (every request needs editor or owner), then validation.
      const ctx = connection.context as CollabContext;
      if (connection.readOnly || ctx.role === 'viewer') return fail(connection, 'forbidden');
      let raw: unknown;
      try {
        raw = JSON.parse(payload);
      } catch {
        return fail(connection, 'unknown_message');
      }
      const parsed = CollabRequest.safeParse(raw);
      if (!parsed.success) {
        // A restore of an integer version outside 1..2^31-1 is well-formed but names no version.
        const r = raw as { type?: unknown; version?: unknown } | null;
        if (r?.type === 'restore' && Number.isInteger(r.version)) {
          return fail(connection, 'not_found');
        }
        return fail(connection, 'unknown_message');
      }
      const request = parsed.data;
      if (request.type === 'checkpoint') {
        try {
          const { version, created } = await checkpoint(document.name, document, ctx.userId);
          reply(connection, { type: 'checkpoint_done', version, created });
        } catch (err) {
          if (err instanceof NotFoundError) return fail(connection, 'not_found');
          if (err instanceof NotMemberError) return fail(connection, 'forbidden');
          log.error({ err, docId: ctx.docId }, 'collab: manual checkpoint failed');
          fail(connection, 'internal');
        }
        return;
      }
      await restore(connection, document, request.version);
    },
  });

  let shutdownPromise: Promise<void> | undefined;
  async function runShutdown(): Promise<void> {
    shuttingDown = true;
    log.info({}, 'collab: shutting down');
    server.httpServer.close(); // no new connections
    for (const [name, document] of server.hocuspocus.documents) {
      stopTimer(name);
      await checkpointQuietly(name, document, 'shutdown');
    }
    await server.destroy(); // closes connections, flushes stores, unloads documents
    for (const name of [...checkpointTimers.keys()]) stopTimer(name);
    for (const map of pending.values()) for (const p of map.values()) clearTimeout(p.timer);
    for (const t of expiryTimers.values()) clearTimeout(t);
    expiryTimers.clear();
    pending.clear();
    await listener?.close();
    await queue;
    await opts.db.destroy();
    log.info({}, 'collab: shutdown complete');
  }

  return {
    hocuspocus: server,
    async listen() {
      await listener?.start();
      await server.listen();
      const port = server.address.port;
      log.info({ port }, 'collab: listening');
      return port;
    },
    shutdown() {
      shutdownPromise ??= runShutdown();
      return shutdownPromise;
    },
  };
}
