import type { AuthUser } from '@organizer/auth';
import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';

/** The caller as an application user: `users.id` and the token's `sub`. */
export interface CurrentUser {
  id: string;
  sub: string;
}

/**
 * The token is valid but the caller may not use the API. The auth hook answers 403 with
 * `{"error": code}` (`missing_email`: no email claim; `account_deleted`: the sub of a deleted
 * account; otherwise `forbidden`) and logs `reason` at warn.
 */
export class UserForbiddenError extends Error {
  readonly reason: string;
  /** The `error` code of the 403 body. */
  readonly code: 'forbidden' | 'missing_email' | 'account_deleted';
  constructor(reason: string, code: UserForbiddenError['code'] = 'forbidden') {
    super(`user forbidden: ${reason}`);
    this.name = 'UserForbiddenError';
    this.reason = reason;
    this.code = code;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Resolved caller; set before every non-public handler runs, null on public routes. */
    user: CurrentUser | null;
    /** The verified access token's `exp` (seconds since the epoch); null on public routes or without `exp`. */
    tokenExp: number | null;
  }
  interface FastifyContextConfig {
    /** Route needs no access token. */
    public?: boolean;
  }
}

export interface AuthPluginOptions {
  /**
   * Verifies an access token and returns the caller (with the token's `exp`, if any); rejects on
   * any invalid token.
   */
  verify: (token: string) => Promise<AuthUser & { exp?: number }>;
  /**
   * Maps a verified caller to an application user (first sign-in creates it).
   * Throws `UserForbiddenError` for 403; any other error gives 500.
   */
  resolve: (authUser: AuthUser) => Promise<CurrentUser>;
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
 * existence is not revealed to unauthenticated callers. After a token verifies,
 * `resolve` turns the caller into `request.user` (403 on `UserForbiddenError`).
 */
const authPlugin: FastifyPluginAsync<AuthPluginOptions> = async (app, opts) => {
  app.decorateRequest('user', null);
  app.decorateRequest('tokenExp', null);
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.config.public) return;
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? BEARER.exec(header) : null;
    let reason = 'missing_or_malformed_header';
    let tokenFault = true;
    if (match?.[1]) {
      let authUser: AuthUser | undefined;
      let exp: number | undefined;
      try {
        ({ exp, ...authUser } = await opts.verify(match[1]));
      } catch (err) {
        reason =
          typeof (err as { reason?: unknown }).reason === 'string'
            ? (err as { reason: string }).reason
            : 'verify_failed';
        tokenFault = !SERVER_FAULTS.has(reason);
      }
      if (authUser) {
        try {
          request.user = await opts.resolve(authUser);
          request.tokenExp = typeof exp === 'number' ? exp : null;
          return;
        } catch (err) {
          if (!(err instanceof UserForbiddenError)) throw err; // 500
          request.log.warn({ reason: err.reason }, 'signed-in user forbidden');
          return reply.code(403).send({ error: err.code });
        }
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
