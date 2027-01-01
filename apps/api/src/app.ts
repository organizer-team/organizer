import {
  createAccessTokenVerifier,
  toAuthUser,
  type AuthUser,
  type JWTVerifyGetKey,
} from '@organizer/auth';
import type { DB } from '@organizer/db';
import { ClientConfigResponse } from '@organizer/shared';
import { sql, type Kysely } from 'kysely';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import type { Config } from './config.js';
import { ApiError, fastifyErrorBody, mapDbError } from './errors.js';
import authPlugin, {
  authenticate,
  type AuthPluginOptions,
  type CurrentUser,
} from './plugins/auth.js';
import { registerActivityRoutes } from './routes/activity.js';
import { registerArchiveRoutes } from './routes/archive.js';
import { registerClientErrorRoutes } from './routes/client-errors.js';
import { registerAgendaRoutes } from './routes/agenda.js';
import { registerCalendarRoutes } from './routes/calendar.js';
import { registerMeRoutes } from './routes/me.js';
import { registerContentRoutes } from './routes/content.js';
import { registerItemRoutes } from './routes/items.js';
import { registerLinkRoutes } from './routes/links.js';
import { registerParaRoutes } from './routes/para.js';
import { registerRoutineRoutes } from './routes/routines.js';
import { registerSearchRoutes } from './routes/search.js';
import { registerSpaceRoutes } from './routes/spaces.js';
import { registerStreamRoutes } from './routes/stream.js';
import { registerTimeLogRoutes } from './routes/time-logs.js';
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
  /**
   * The server's clock in ms since the epoch (default `Date.now`): the viewer's local day (Agenda,
   * list cards) and the server date of tasks and routines (`today`, `completedOn`); tests pass a
   * fixed time.
   */
  now?: () => number;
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

/**
 * Longest path parameter Fastify matches (`GET /api/invites/:token`); longer: 404 `not_found` with a
 * valid token, 401 without (the `frameworkErrors` handler in buildApp).
 */
export const MAX_PARAM_LENGTH = 1000;

export async function buildApp({
  config,
  keySet,
  db,
  readyTimeoutMs = 2000,
  logger = false,
  resolveUser: resolve = (authUser) => resolveUser(db, authUser),
  live = {},
  now = () => Date.now(),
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
  const verifier = createAccessTokenVerifier({
    issuer: config.oidcIssuer,
    audience: config.oidcAudience,
    clientId: config.oidcClientId,
    clockToleranceSec: config.jwtClockToleranceSec,
    keySet,
  });
  const authOptions: AuthPluginOptions = {
    verify: async (token) => {
      const claims = await verifier.verify(token);
      return {
        ...toAuthUser(claims),
        ...(typeof claims.exp === 'number' ? { exp: claims.exp } : {}),
      };
    },
    resolve,
  };
  const app = Fastify({
    logger: loggerOptions,
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
    // `request.ip` is the client's address from X-Forwarded-For when the hop is a private or loopback
    // address (the shared Caddy on the Docker network); the per-IP limit of client errors needs it.
    trustProxy: ['loopback', 'uniquelocal'],
    // URLs the router rejects before any hook runs: auth first like every route (no or invalid
    // token: 401, keys unavailable: 503), then a bad escape 400 `bad_request`, a parameter longer than
    // MAX_PARAM_LENGTH 404 `not_found` (as if no route matched), anything else 400 `bad_request`.
    // Fastify's message (which echoes the path) is never sent.
    frameworkErrors: (err, request, rawReply) => {
      const reply = rawReply as FastifyReply;
      void (async () => {
        try {
          if (!(await authenticate(request, reply, authOptions))) return;
          const code = (err as { code?: unknown }).code;
          if (code === 'FST_ERR_MAX_PARAM_LENGTH')
            return void reply.code(404).send({ error: 'not_found' });
          return void reply.code(400).send({ error: 'bad_request' });
        } catch (e) {
          request.log.error({ err: e }, 'request failed');
          if (!reply.sent) reply.code(500).send({ error: 'internal_error' });
        }
      })();
    },
  });
  // Every error answers `{"error": code}` (ApiError extras included); Fastify's own `message` is
  // never sent. ApiError and mapped database errors: their status and code. Fastify's own errors
  // (fastifyErrorBody); anything else: 500 `internal_error`, the full error only in the log.
  app.setErrorHandler((err, request, reply) => {
    const dbError = err instanceof ApiError ? null : mapDbError(err);
    // A mapped database error is logged: e.g. a missing GRANT would otherwise be a silent 403.
    if (dbError)
      request.log.warn({ err }, `database error mapped to ${dbError.status} ${dbError.code}`);
    const apiError = err instanceof ApiError ? err : dbError;
    if (apiError)
      return reply.code(apiError.status).send({ ...apiError.extra, error: apiError.code });
    const mapped = fastifyErrorBody(err);
    if (mapped) {
      request.log.info({ err }, `request error mapped to ${mapped.status} ${mapped.code}`);
      return reply.code(mapped.status).send({ error: mapped.code });
    }
    request.log.error({ err }, 'request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });
  // Unknown routes. The auth hook runs first, so without a valid token they still get 401.
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not_found' }));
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
  await app.register(authPlugin, authOptions);

  // Liveness and readiness; `/api/health*` are the same routes under the public URL prefix (the
  // shared Caddy forwards `/api*` unchanged). Bodies carry the build's version (`APP_VERSION`).
  const version = config.appVersion;
  const liveness = async () => ({ status: 'ok' as const, version });
  const readiness = async (request: FastifyRequest, reply: FastifyReply) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`readiness query timed out after ${readyTimeoutMs} ms`)),
          readyTimeoutMs,
        );
      });
      await Promise.race([sql`select 1`.execute(db), timeout]);
      return { status: 'ok' as const, version };
    } catch (err) {
      request.log.warn({ err }, 'readiness check failed: database unavailable');
      return reply.code(503).send({ status: 'unavailable', version });
    } finally {
      clearTimeout(timer);
    }
  };
  for (const prefix of ['', '/api']) {
    app.get(`${prefix}/health`, { config: { public: true } }, liveness);
    app.get(`${prefix}/health/ready`, { config: { public: true } }, readiness);
  }
  registerClientErrorRoutes(app, { verify: authOptions.verify, resolve: authOptions.resolve, now });
  // CE-07: public, no token; the versions come from the environment (validated at startup).
  const clientConfig = ClientConfigResponse.parse(config.clientVersions);
  app.get('/api/client-config', { config: { public: true } }, async () => clientConfig);
  registerMeRoutes(app, db);
  registerSpaceRoutes(app, db, config);
  registerContentRoutes(app, db, now);
  registerItemRoutes(app, db, now);
  registerParaRoutes(app, db, now);
  registerRoutineRoutes(app, db, now);
  registerTimeLogRoutes(app, db);
  registerLinkRoutes(app, db);
  registerArchiveRoutes(app, db);
  registerTrashRoutes(app, db);
  registerCalendarRoutes(app, db);
  registerAgendaRoutes(app, db, now);
  registerSearchRoutes(app, db);
  registerActivityRoutes(app, db);
  registerStreamRoutes(app, registry, {
    heartbeatMs: live.heartbeatMs,
    maxStreamMs: live.maxStreamMs,
  });

  return app;
}
