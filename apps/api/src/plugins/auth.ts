import { KEYS_UNAVAILABLE, NO_ACCESS, type AuthUser } from '@organizer/auth';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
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

/** Reasons caused by an unexpected error, not by the token itself (still 401). */
const SERVER_FAULTS = new Set(['invalid_token', 'verify_failed']);

const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*)$/i;

/**
 * Checks `Authorization: Bearer <token>` of one request: verifies the token and turns the caller into
 * `request.user` (`resolve`). Returns true when the request is authenticated; otherwise it has sent the
 * answer and returns false: 401 `unauthorized` (with `WWW-Authenticate`) for a missing or invalid
 * token, 503 `auth_unavailable` with `Retry-After: 10` when the signing keys cannot be fetched
 * (`AccessTokenError` reason `unavailable`), 403 `no_access` for a token without the client role
 * `user` (reason `no_access`), 403 on `UserForbiddenError`. Any other error from
 * `resolve` is thrown (a 500). Used by the onRequest hook and by the app's `frameworkErrors` handler.
 */
export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
  opts: AuthPluginOptions,
): Promise<boolean> {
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
      if ((err as { reason?: unknown }).reason === KEYS_UNAVAILABLE) {
        // The signing keys could not be fetched (and this token's key is not cached): not the
        // token's fault, so 503 and the client retries.
        request.log.error(
          { reason: KEYS_UNAVAILABLE, detail: (err as { detail?: unknown }).detail },
          'access token could not be verified: signing keys unavailable',
        );
        await reply.code(503).header('Retry-After', '10').send({ error: 'auth_unavailable' });
        return false;
      }
      if ((err as { reason?: unknown }).reason === NO_ACCESS) {
        // A valid token without the client role `user` of `organizer`: 403, not 401 (the client
        // shows "no access" instead of signing in again).
        request.log.warn({ reason: NO_ACCESS }, 'access token lacks the client role');
        await reply.code(403).send({ error: 'no_access' });
        return false;
      }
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
        return true;
      } catch (err) {
        if (!(err instanceof UserForbiddenError)) throw err; // 500
        request.log.warn({ reason: err.reason }, 'signed-in user forbidden');
        await reply.code(403).send({ error: err.code });
        return false;
      }
    }
  }
  if (tokenFault) request.log.debug({ reason }, 'access token rejected');
  else request.log.warn({ reason }, 'access token could not be verified (server-side failure)');
  await reply
    .code(401)
    .header('WWW-Authenticate', 'Bearer error="invalid_token"')
    .send({ error: 'unauthorized' });
  return false;
}

/**
 * Requires a valid access token (`authenticate`) on every route except those with
 * `config: { public: true }`. Unknown routes go through the not-found handler, which also runs this
 * hook and has no public flag: without a valid token they get 401, with one 404 `not_found`. So route
 * existence is not revealed to unauthenticated callers. URLs the router rejects before any hook (a bad
 * escape, a too long parameter) go through the app's `frameworkErrors` handler, which applies the same
 * rule.
 */
const authPlugin: FastifyPluginAsync<AuthPluginOptions> = async (app, opts) => {
  app.decorateRequest('user', null);
  app.decorateRequest('tokenExp', null);
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.config.public) return;
    if (!(await authenticate(request, reply, opts))) return reply;
  });
};

export default fp(authPlugin, { name: 'organizer-auth', fastify: '5.x' });
