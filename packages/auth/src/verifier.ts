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
}

/** A rejected token. `reason` is a short code; it never contains token content. */
export class AccessTokenError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`access token rejected: ${reason}`);
    this.name = 'AccessTokenError';
    this.reason = reason;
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
  /** Key resolver, in production `createRemoteJWKSet(jwksUri)`. */
  keySet: JWTVerifyGetKey;
}

export interface AccessTokenVerifier {
  verify(token: string): Promise<AccessTokenClaims>;
}

function reasonOf(err: unknown): string {
  if (err instanceof errors.JWTExpired) return 'expired';
  if (err instanceof errors.JWTClaimValidationFailed) return `claim_${err.claim}`;
  if (err instanceof errors.JWSSignatureVerificationFailed) return 'invalid_signature';
  if (err instanceof errors.JOSEAlgNotAllowed) return 'alg_not_allowed';
  if (err instanceof errors.JWKSNoMatchingKey) return 'no_matching_key';
  if (err instanceof errors.JWKSMultipleMatchingKeys) return 'multiple_matching_keys';
  if (err instanceof errors.JWKSTimeout) return 'jwks_timeout';
  if (err instanceof errors.JWSInvalid || err instanceof errors.JWTInvalid) return 'malformed';
  if (err instanceof errors.JOSENotSupported) return 'not_supported';
  // Plain JOSEError: JWKS endpoint returned non-200 or non-JSON.
  if (err instanceof errors.JOSEError && err.code === 'ERR_JOSE_GENERIC')
    return 'jwks_fetch_failed';
  // Anything else (e.g. a network error fetching the JWKS) is unexpected.
  return 'invalid_token';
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
        throw new AccessTokenError(reasonOf(err));
      }
      if (payload.azp !== opts.clientId) throw new AccessTokenError('claim_azp');
      if (payload.typ !== undefined && payload.typ !== 'Bearer')
        throw new AccessTokenError('claim_typ');
      if (typeof payload.sub !== 'string' || payload.sub === '')
        throw new AccessTokenError('claim_sub');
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
  return user;
}
