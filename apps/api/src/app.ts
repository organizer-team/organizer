import {
  createAccessTokenVerifier,
  toAuthUser,
  type AuthUser,
  type JWTVerifyGetKey,
} from '@organizer/auth';
import type { DB } from '@organizer/db';
import { sql, type Kysely } from 'kysely';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Config } from './config.js';
import { ApiError, mapDbError } from './errors.js';
import authPlugin, { type CurrentUser } from './plugins/auth.js';
import { registerMeRoutes } from './routes/me.js';
import { registerContentRoutes } from './routes/content.js';
import { registerSpaceRoutes } from './routes/spaces.js';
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
}

export async function buildApp({
  config,
  keySet,
  db,
  readyTimeoutMs = 2000,
  logger = false,
  resolveUser: resolve = (authUser) => resolveUser(db, authUser),
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger });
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
    verify: async (token) => toAuthUser(await verifier.verify(token)),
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
  registerMeRoutes(app, db);
  registerSpaceRoutes(app, db, config);
  registerContentRoutes(app, db);

  return app;
}
