import { createLocalJWKSet, createRemoteJWKSet, customFetch, type JWTVerifyGetKey } from 'jose';
import { isKeyFetchFailure, KeyFetchError } from './verifier.js';

export interface KeySetOptions {
  /** Timeout of one JWKS request in ms (default 5000). */
  timeoutMs?: number;
  /** How long fetched keys are fresh before a refetch, in ms (default 600000). */
  cacheMaxAgeMs?: number;
  /** Fetch implementation (tests). */
  fetch?: typeof fetch;
}

/** The key resolver plus the last fetched set and an explicit fetch. */
export type KeySet = JWTVerifyGetKey & {
  /** The last fetched key set (also the fallback), or undefined before the first fetch. */
  jwks: () => ReturnType<ReturnType<typeof createRemoteJWKSet>['jwks']>;
  /**
   * Fetches the key set now (e.g. at startup, to fail early). On success it replaces the cached set
   * and so the fallback; on failure it rejects and the previous set stays.
   */
  reload: () => Promise<void>;
};

/**
 * The remote key set of the issuer (`jwks_uri`) with a stale-key fallback: jose refetches the set
 * when it is older than `cacheMaxAgeMs` or a token names an unknown `kid`; when that refetch fails
 * (Keycloak unreachable, timeout, bad response), a token whose key is in the last fetched set is
 * still verified with it. Only a token whose key was never fetched fails, with the fetch error
 * (`AccessTokenError` reason `unavailable` in the verifier).
 */
export function createKeySet(jwksUri: URL, opts: KeySetOptions = {}): KeySet {
  const remote = createRemoteJWKSet(jwksUri, {
    timeoutDuration: opts.timeoutMs ?? 5000,
    cacheMaxAge: opts.cacheMaxAgeMs ?? 600_000,
    // A fetch that rejects (network error) is marked as a key fetch failure (KeyFetchError); a
    // timeout stays a TimeoutError, which jose turns into JWKSTimeout.
    [customFetch]: ((url: string, init: RequestInit) =>
      (opts.fetch ?? fetch)(url, init).catch((err: unknown) => {
        if (err instanceof Error && err.name === 'TimeoutError') throw err;
        throw new KeyFetchError(err);
      })) as typeof fetch,
  });
  const getKey: JWTVerifyGetKey = async (header, token) => {
    try {
      return await remote(header, token);
    } catch (err) {
      if (!isKeyFetchFailure(err)) throw err;
      const last = remote.jwks();
      if (!last) throw err;
      try {
        return await createLocalJWKSet(last)(header, token);
      } catch {
        throw err; // the key is not cached: the fetch failure decides
      }
    }
  };
  return Object.assign(getKey, { jwks: () => remote.jwks(), reload: () => remote.reload() });
}
