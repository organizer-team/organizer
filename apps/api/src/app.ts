import {
  createAccessTokenVerifier,
  toAuthUser,
  type AuthUser,
  type JWTVerifyGetKey,
} from '@organizer/auth';
import type { DB } from '@organizer/db';
import { ClientConfigResponse } from '@organizer/shared';
import { sql, type Kysely } from 'kysely';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Config } from './config.js';
import { ApiError, mapDbError } from './errors.js';
import authPlugin, { type CurrentUser } from './plugins/auth.js';
import { registerArchiveRoutes } from './routes/archive.js';
import { registerCalendarRoutes } from './routes/calendar.js';
import { registerMeRoutes } from './routes/me.js';
import { registerContentRoutes } from './routes/content.js';
import { registerLinkRoutes } from './routes/links.js';
import { registerParaRoutes } from './routes/para.js';
import { registerRoutineRoutes } from './routes/routines.js';
import { registerSearchRoutes } from './routes/search.js';
import { registerSpaceRoutes } from './routes/spaces.js';
import { registerStreamRoutes } from './routes/stream.js';
import { registerTrashRoutes } from './routes/trash.js';
import { createListener, type Listener } from './live/listener.js';
import { LiveRegistry } from './live/registry.js';
import { loadLiveSpaces } from './live/spaces.js';
import { resolveUser } from './users.js';

export interface BuildAppOptions {
  config: Config;
  /** Signing-key resolver: `createRemoteJWKSet(jwksUri)` in production, a local set in tests. */
  keySet: JWTVerifyGetKey;
  /** Database handle; the app owns it from here and destroys it on close. */
  db: Kysely<DB>;
  /** Readiness check budget for `select 1`, in ms (default 2000). */
  readyTimeoutMs?: number;
  logger?: FastifyServerOptions['logger'];
  /** Maps a verified caller to an application user; default `resolveUser(db, authUser)`. */
  resolveUser?: (authUser: AuthUser) => Promise<CurrentUser>;
  /** Live updates (`GET /api/stream`). */
  live?: LiveOptions;
}

export interface LiveOptions {
  /**
   * Connection string of the dedicated LISTEN connection (server.ts: `DATABASE_URL`). Without it no
   * listener runs: streams still open (ready, heartbeat, token expiry) but receive no changes.
   */
  listenUrl?: string;
  /** Heartbeat interval in ms (default 25000). */
  heartbeatMs?: number;
  /** LISTEN reconnect backoff in ms (default 100, doubling up to 10000). */
  reconnectInitialMs?: number;
  reconnectMaxMs?: number;
  /** Concurrent streams per user (default 5). */
  maxStreamsPerUser?: number;
  /** Lifetime of a stream whose token has no `exp`, in ms (default 1 h); it ends with `token_expired`. */
  maxStreamMs?: number;
}

/**
 * An invite token in a logged URL is a credential: `/api/invites/<token>` (anything but `accept`) is
 * logged as `/api/invites/[redacted]` (query string included).
 */
export function redactUrl(url: string): string {
  return url.replace(/^\/api\/invites\/(?!accept(?:[?#]|$)).*$/s, '/api/invites/[redacted]');
}

/** Fastify's default request fields, with the URL redacted (redactUrl). */
function requestSerializer(req: {
  method: string;
  url: string;
  host?: string;
  ip?: string;
  socket?: { remotePort?: number };
}) {
  return {
    method: req.method,
    url: redactUrl(req.url),
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}

/** Longest path parameter Fastify matches (`GET /api/invites/:token`); longer: a generic 404. */
export const MAX_PARAM_LENGTH = 1000;

export async function buildApp({
  config,
  keySet,
  db,
  readyTimeoutMs = 2000,
  logger = false,
  resolveUser: resolve = (authUser) => resolveUser(db, authUser),
  live = {},
}: BuildAppOptions): Promise<FastifyInstance> {
  const loggerOptions: FastifyServerOptions['logger'] =
    logger === false || logger === undefined
      ? false
      : {
          ...(logger === true ? {} : logger),
          serializers: {
            ...(typeof logger === 'object' ? logger.serializers : {}),
            req: requestSerializer,
          },
        };
  const app = Fastify({
    logger: loggerOptions,
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
  });
  // ApiError and mapped database errors: their status and `{"error": code}`.
  // 5xx: log the error, answer a fixed body (no database or internal message leaks).
  // Other 4xx (payload errors, ...) keep Fastify's default reply.
  app.setErrorHandler((err, request, reply) => {
    const dbError = err instanceof ApiError ? null : mapDbError(err);
    // A mapped database error is logged: e.g. a missing GRANT would otherwise be a silent 403.
    if (dbError)
      request.log.warn({ err }, `database error mapped to ${dbError.status} ${dbError.code}`);
    const apiError = err instanceof ApiError ? err : dbError;
    if (apiError)
      return reply.code(apiError.status).send({ ...apiError.extra, error: apiError.code });
    const status =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (status >= 500) {
      request.log.error({ err }, 'request failed');
      return reply.code(status).send({ error: 'internal' });
    }
    return reply.send(err);
  });
  const registry = new LiveRegistry({
    loadSpaces: (userId) => loadLiveSpaces(db, userId),
    maxPerUser: live.maxStreamsPerUser,
    log: app.log,
  });
  let listener: Listener | null = null;
  if (live.listenUrl) {
    listener = createListener({
      connectionString: live.listenUrl,
      onNotification: (payload) => void registry.notify(payload),
      onReconnect: () => registry.resync(),
      initialDelayMs: live.reconnectInitialMs,
      maxDelayMs: live.reconnectMaxMs,
      log: app.log,
    });
    await listener.start();
  }
  // preClose runs before the server stops accepting and waits for open connections, so open
  // streams cannot hold app.close() up; it also runs before every onClose hook (db.destroy).
  app.addHook('preClose', async () => {
    registry.closeAll();
    await listener?.close();
  });
  app.addHook('onClose', async () => {
    await db.destroy();
  });
  const verifier = createAccessTokenVerifier({
    issuer: config.oidcIssuer,
    audience: config.oidcAudience,
    clientId: config.oidcClientId,
    clockToleranceSec: config.jwtClockToleranceSec,
    keySet,
  });
  await app.register(authPlugin, {
    verify: async (token) => {
      const claims = await verifier.verify(token);
      return {
        ...toAuthUser(claims),
        ...(typeof claims.exp === 'number' ? { exp: claims.exp } : {}),
      };
    },
    resolve,
  });

  app.get('/health', { config: { public: true } }, async () => ({ status: 'ok' }));
  app.get('/health/ready', { config: { public: true } }, async (request, reply) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`readiness query timed out after ${readyTimeoutMs} ms`)),
          readyTimeoutMs,
        );
      });
      await Promise.race([sql`select 1`.execute(db), timeout]);
      return { status: 'ok' };
    } catch (err) {
      request.log.warn({ err }, 'readiness check failed: database unavailable');
      return reply.code(503).send({ status: 'unavailable' });
    } finally {
      clearTimeout(timer);
    }
  });
  // CE-07: public, no token; the versions come from the environment (validated at startup).
  const clientConfig = ClientConfigResponse.parse(config.clientVersions);
  app.get('/api/client-config', { config: { public: true } }, async () => clientConfig);
  registerMeRoutes(app, db);
  registerSpaceRoutes(app, db, config);
  registerContentRoutes(app, db);
  registerParaRoutes(app, db);
  registerRoutineRoutes(app, db);
  registerLinkRoutes(app, db);
  registerArchiveRoutes(app, db);
  registerTrashRoutes(app, db);
  registerCalendarRoutes(app, db);
  registerSearchRoutes(app, db);
  registerStreamRoutes(app, registry, {
    heartbeatMs: live.heartbeatMs,
    maxStreamMs: live.maxStreamMs,
  });

  return app;
}
