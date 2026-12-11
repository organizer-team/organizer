import { createAccessTokenVerifier, toAuthUser, type JWTVerifyGetKey } from '@organizer/auth';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Config } from './config.js';
import authPlugin from './plugins/auth.js';

export interface BuildAppOptions {
  config: Config;
  /** Signing-key resolver: `createRemoteJWKSet(jwksUri)` in production, a local set in tests. */
  keySet: JWTVerifyGetKey;
  logger?: FastifyServerOptions['logger'];
}

export async function buildApp({
  config,
  keySet,
  logger = false,
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger });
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
  app.get('/api/me', async (request) => {
    // The auth hook guarantees a user on non-public routes.
    if (!request.user) throw new Error('auth hook did not set request.user');
    return request.user;
  });

  return app;
}
