import { createAccessTokenVerifier, toAuthUser, type JWTVerifyGetKey } from '@organizer/auth';
import type { DB } from '@organizer/db';
import { sql, type Kysely } from 'kysely';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Config } from './config.js';
import authPlugin from './plugins/auth.js';

export interface BuildAppOptions {
  config: Config;
  /** Signing-key resolver: `createRemoteJWKSet(jwksUri)` in production, a local set in tests. */
  keySet: JWTVerifyGetKey;
  /** Database handle; the app owns it from here and destroys it on close. */
  db: Kysely<DB>;
  /** Readiness check budget for `select 1`, in ms (default 2000). */
  readyTimeoutMs?: number;
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp({
  config,
  keySet,
  db,
  readyTimeoutMs = 2000,
  logger = false,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger });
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
  app.get('/api/me', async (request) => {
    // The auth hook guarantees a user on non-public routes.
    if (!request.user) throw new Error('auth hook did not set request.user');
    return request.user;
  });

  return app;
}
