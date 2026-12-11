export { discoverJwksUri } from './discovery.js';
export {
  AccessTokenError,
  createAccessTokenVerifier,
  toAuthUser,
  type AccessTokenClaims,
  type AccessTokenVerifier,
  type AccessTokenVerifierOptions,
  type AuthUser,
} from './verifier.js';
// Re-exported so apps need jose only for tests.
export { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';
