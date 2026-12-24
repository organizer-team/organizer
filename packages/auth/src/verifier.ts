import { errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

/** Claims of a verified access token; `sub` and `azp` are guaranteed. */
export type AccessTokenClaims = JWTPayload & { sub: string; azp: string; [claim: string]: unknown };

/** Verified identity of the caller. */
export interface AuthUser {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  username?: string;
  /** The `picture` claim when it is a usable avatar URL (`avatarUrlOf`), else absent. */
  picture?: string;
}

/** Longest avatar URL kept (users.avatar_url CHECK). */
export const MAX_AVATAR_URL = 2048;

/**
 * The `picture` claim as an avatar URL, or undefined: kept only when it is a string of at most 2048
 * characters that starts with `https://` (lowercase, like the database CHECK), contains only
 * printable ASCII (U+0021–U+007E), parses as a URL with a host and carries no user name or password. Anything
 * else is ignored (never an error: the avatar is optional).
 */
export function avatarUrlOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_AVATAR_URL) return undefined;
  if (!value.startsWith('https://')) return undefined;
  // printable ASCII only (no space, control or non-ASCII character), the database CHECK's rule
  if (!/^[\x21-\x7e]+$/.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname === '' ||
    url.username !== '' ||
    url.password !== ''
  )
    return undefined;
  return value;
}

/** A rejected token. `reason` is a short code; it never contains token content. */
export class AccessTokenError extends Error {
  readonly reason: string;
  /** For `reason` `unavailable`: what failed (for the log; no token content). */
  readonly detail?: string;
  constructor(reason: string, detail?: string) {
    super(`access token rejected: ${reason}`);
    this.name = 'AccessTokenError';
    this.reason = reason;
    if (detail !== undefined) this.detail = detail;
  }
}

export interface AccessTokenVerifierOptions {
  /** Exact `iss` value (Keycloak: `https://host/realms/<realm>`, no trailing slash). */
  issuer: string;
  /** Required member of `aud` (string or array). */
  audience: string;
  /** Required `azp` (the client the token was issued to). */
  clientId: string;
  clockToleranceSec: number;
  /**
   * Client role of `clientId` the token must carry in `resource_access.<clientId>.roles`
   * (default `user`); without it the token is rejected with reason `no_access` (`NO_ACCESS`).
   */
  requiredRole?: string;
  /** Key resolver, in production `createRemoteJWKSet(jwksUri)`. */
  keySet: JWTVerifyGetKey;
}

export interface AccessTokenVerifier {
  verify(token: string): Promise<AccessTokenClaims>;
}

/**
 * Reason of an AccessTokenError raised because the signing keys could not be fetched (JWKS endpoint
 * unreachable, timed out, non-200 or not a key set): a server-side failure, not a bad token. The API
 * answers it with 503 `auth_unavailable`, collab rejects the connection with `auth_unavailable`.
 */
export const KEYS_UNAVAILABLE = 'unavailable';

/**
 * A failure of the key set's own fetch that jose does not classify (network error, DNS, connection
 * refused): `createKeySet` wraps such errors in it, so only they count as a fetch failure, never an
 * arbitrary unexpected error.
 */
export class KeyFetchError extends Error {
  constructor(cause: unknown) {
    super(
      `signing keys could not be fetched: ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    );
    this.name = 'KeyFetchError';
  }
}

/**
 * Reason of an AccessTokenError for a valid token that lacks the required client role
 * (`resource_access.<clientId>.roles` without `user`). The API answers 403 `no_access` (not 401),
 * collab rejects the connection with `no_access`.
 */
export const NO_ACCESS = 'no_access';

/** Whether verified claims carry client role `role` of client `clientId`. */
export function hasClientRole(claims: JWTPayload, clientId: string, role: string): boolean {
  const access = claims.resource_access;
  if (typeof access !== 'object' || access === null) return false;
  if (!Object.prototype.hasOwnProperty.call(access, clientId)) return false;
  const client = (access as Record<string, unknown>)[clientId];
  if (typeof client !== 'object' || client === null) return false;
  const roles = (client as { roles?: unknown }).roles;
  return Array.isArray(roles) && roles.includes(role);
}

/** Whether `err` is a failure to fetch the key set (not a verdict on the token). */
export function isKeyFetchFailure(err: unknown): boolean {
  if (err instanceof KeyFetchError) return true;
  if (err instanceof errors.JWKSTimeout || err instanceof errors.JWKSInvalid) return true;
  // Plain JOSEError (ERR_JOSE_GENERIC): the JWKS endpoint returned non-200 or non-JSON.
  return err instanceof errors.JOSEError && err.code === 'ERR_JOSE_GENERIC';
}

function reasonOf(err: unknown): string {
  if (err instanceof errors.JWTExpired) return 'expired';
  if (err instanceof errors.JWTClaimValidationFailed) return `claim_${err.claim}`;
  if (err instanceof errors.JWSSignatureVerificationFailed) return 'invalid_signature';
  if (err instanceof errors.JOSEAlgNotAllowed) return 'alg_not_allowed';
  if (err instanceof errors.JWKSNoMatchingKey) return 'no_matching_key';
  if (err instanceof errors.JWKSMultipleMatchingKeys) return 'multiple_matching_keys';
  if (err instanceof errors.JWSInvalid || err instanceof errors.JWTInvalid) return 'malformed';
  if (err instanceof errors.JOSENotSupported) return 'not_supported';
  if (isKeyFetchFailure(err)) return KEYS_UNAVAILABLE;
  return 'invalid_token';
}

/** Short description of a key fetch failure for the log (never token content). */
function detailOf(err: unknown): string {
  if (err instanceof errors.JWKSTimeout) return 'jwks_timeout';
  if (err instanceof errors.JWKSInvalid) return 'jwks_invalid';
  if (err instanceof KeyFetchError) return `jwks_fetch_failed: ${err.message}`;
  if (err instanceof errors.JOSEError) return `jwks_fetch_failed: ${err.message}`;
  return `jwks_fetch_failed: ${err instanceof Error ? err.message : String(err)}`;
}

export function createAccessTokenVerifier(opts: AccessTokenVerifierOptions): AccessTokenVerifier {
  return {
    async verify(token) {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, opts.keySet, {
          algorithms: ['RS256'],
          issuer: opts.issuer,
          audience: opts.audience,
          clockTolerance: opts.clockToleranceSec,
        }));
      } catch (err) {
        const reason = reasonOf(err);
        throw new AccessTokenError(reason, reason === KEYS_UNAVAILABLE ? detailOf(err) : undefined);
      }
      if (payload.azp !== opts.clientId) throw new AccessTokenError('claim_azp');
      if (payload.typ !== undefined && payload.typ !== 'Bearer')
        throw new AccessTokenError('claim_typ');
      if (typeof payload.sub !== 'string' || payload.sub === '')
        throw new AccessTokenError('claim_sub');
      // Checked last: only an otherwise valid token is a "no access" (403), never a bad one (401).
      if (!hasClientRole(payload, opts.clientId, opts.requiredRole ?? 'user'))
        throw new AccessTokenError(NO_ACCESS);
      return payload as AccessTokenClaims;
    },
  };
}

/** Maps verified claims to the caller's identity; claims of the wrong type are left out. */
export function toAuthUser(claims: AccessTokenClaims): AuthUser {
  const user: AuthUser = { sub: claims.sub };
  if (typeof claims.email === 'string') user.email = claims.email;
  if (typeof claims.email_verified === 'boolean') user.emailVerified = claims.email_verified;
  if (typeof claims.name === 'string') user.name = claims.name;
  if (typeof claims.preferred_username === 'string') user.username = claims.preferred_username;
  const picture = avatarUrlOf(claims.picture);
  if (picture !== undefined) user.picture = picture;
  return user;
}
