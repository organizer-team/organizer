/**
 * Exactly one token refresh per browser (decision: refresh-token rotation is on; a reused refresh
 * token fails with `invalid_grant` and detaches the Keycloak session). Every tab refreshes under the
 * same Web Lock; after acquiring it the tab re-reads the stored user and skips its own refresh when
 * the stored access token is no longer the one it wanted to replace. Within one tab, concurrent calls
 * share one attempt.
 */
export const REFRESH_LOCK = 'organizer.token-refresh';

/** The part of `navigator.locks` used here. */
export interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface StoredSession {
  access_token: string;
}

export interface SingleRefresherOptions<U extends StoredSession> {
  /** `navigator.locks`; without it (old browsers) the tab refreshes alone. */
  locks: LockManagerLike | undefined;
  /** Reads the stored (shared) session, or null when signed out. */
  readStored: () => Promise<U | null>;
  /**
   * Runs the refresh-token grant for the stored session just read and stores the result; null when
   * the session ended meanwhile (signed out).
   */
  refresh: (stored: U) => Promise<U | null>;
  lockName?: string;
}

/**
 * Returns `refresh(staleToken)`: resolves to the fresh session (refreshed here or by another tab), or
 * null when the stored session is gone (signed out elsewhere); rejects when the refresh fails.
 * `staleToken` is the access token the caller held when it decided to refresh (null: unknown, always
 * refresh). Only the token is compared, never an expiry: a renewed token may expire no later than the
 * old one (Keycloak caps it at the end of the SSO session).
 */
export function createSingleRefresher<U extends StoredSession>(
  opts: SingleRefresherOptions<U>,
): (staleToken: string | null) => Promise<U | null> {
  let inflight: Promise<U | null> | null = null;
  const refresh = (staleToken: string | null): Promise<U | null> => {
    if (inflight) {
      // the shared attempt may have been for an older token and found this caller's one stored
      return inflight.then((u) => (u && u.access_token === staleToken ? refresh(staleToken) : u));
    }
    const run = async (): Promise<U | null> => {
      const stored = await opts.readStored();
      if (stored === null) return null;
      if (staleToken !== null && stored.access_token !== staleToken) return stored;
      return opts.refresh(stored);
    };
    const name = opts.lockName ?? REFRESH_LOCK;
    inflight = (opts.locks ? opts.locks.request(name, run) : run()).finally(() => {
      inflight = null;
    });
    return inflight;
  };
  return refresh;
}
