export { discoverJwksUri } from './discovery.js';
export { createKeySet, type KeySet, type KeySetOptions } from './jwks.js';
export {
  AccessTokenError,
  avatarUrlOf,
  createAccessTokenVerifier,
  hasClientRole,
  isKeyFetchFailure,
  KeyFetchError,
  KEYS_UNAVAILABLE,
  MAX_AVATAR_URL,
  NO_ACCESS,
  toAuthUser,
  type AccessTokenClaims,
  type AccessTokenVerifier,
  type AccessTokenVerifierOptions,
  type AuthUser,
} from './verifier.js';
// Re-exported so apps need jose only for tests.
export { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';
