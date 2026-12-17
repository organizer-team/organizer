export { discoverJwksUri } from './discovery.js';
export {
  AccessTokenError,
  avatarUrlOf,
  createAccessTokenVerifier,
  MAX_AVATAR_URL,
  toAuthUser,
  type AccessTokenClaims,
  type AccessTokenVerifier,
  type AccessTokenVerifierOptions,
  type AuthUser,
} from './verifier.js';
// Re-exported so apps need jose only for tests.
export { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';
