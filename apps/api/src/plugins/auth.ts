import type { AuthUser } from '@organizer/auth';
import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';

declare module 'fastify' {
  interface FastifyRequest {
    /** Verified caller; set before every non-public handler runs, null on public routes. */
    user: AuthUser | null;
  }
  interface FastifyContextConfig {
    /** Route needs no access token. */
    public?: boolean;
  }
}

export interface AuthPluginOptions {
  /** Verifies an access token and returns the caller; rejects on any invalid token. */
  verify: (token: string) => Promise<AuthUser>;
}

/** Reasons caused by the key fetch or an unexpected error, not by the token itself. */
const SERVER_FAULTS = new Set([
  'jwks_fetch_failed',
  'jwks_timeout',
  'invalid_token',
  'verify_failed',
]);

const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*)$/i;

/**
 * Requires `Authorization: Bearer <token>` on every route except those with
 * `config: { public: true }`. Unknown routes go through Fastify's not-found
 * handler, which also runs this hook and has no public flag: without a valid
 * token they get 401, with one they get Fastify's normal 404. So route
 * existence is not revealed to unauthenticated callers.
 */
const authPlugin: FastifyPluginAsync<AuthPluginOptions> = async (app, opts) => {
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.config.public) return;
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? BEARER.exec(header) : null;
    let reason = 'missing_or_malformed_header';
    let tokenFault = true;
    if (match?.[1]) {
      try {
        request.user = await opts.verify(match[1]);
        return;
      } catch (err) {
        reason =
          typeof (err as { reason?: unknown }).reason === 'string'
            ? (err as { reason: string }).reason
            : 'verify_failed';
        tokenFault = !SERVER_FAULTS.has(reason);
      }
    }
    if (tokenFault) request.log.debug({ reason }, 'access token rejected');
    else request.log.warn({ reason }, 'access token could not be verified (server-side failure)');
    return reply
      .code(401)
      .header('WWW-Authenticate', 'Bearer error="invalid_token"')
      .send({ error: 'unauthorized' });
  });
};

export default fp(authPlugin, { name: 'organizer-auth', fastify: '5.x' });
