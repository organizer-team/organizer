/**
 * Exactly one token refresh per browser (decision: refresh-token rotation is on; a reused refresh
 * token fails with `invalid_grant` and detaches the Keycloak session). Every tab refreshes under the
 * same Web Lock; after acquiring it the tab re-reads the stored user and skips its own refresh when
 * another tab already stored a newer one. Within one tab, concurrent calls share one attempt.
 */
export const REFRESH_LOCK = 'organizer.token-refresh';

/** The part of `navigator.locks` used here. */
export interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface StoredSession {
  /** Access token expiry, seconds since the epoch. */
  expiresAt: number;
}

export interface SingleRefresherOptions<U extends StoredSession> {
  /** `navigator.locks`; without it (old browsers) the tab refreshes alone. */
  locks: LockManagerLike | undefined;
  /** Reads the stored (shared) session, or null when signed out. */
  readStored: () => Promise<U | null>;
  /** Runs the refresh-token grant and stores the result. */
  refresh: () => Promise<U>;
  lockName?: string;
}

/**
 * Returns `refresh(knownExpiresAt)`: resolves to the fresh session (refreshed here or by another tab),
 * or null when the stored session is gone (signed out elsewhere); rejects when the refresh fails.
 * `knownExpiresAt` is the expiry of the token the caller holds (null: unknown, always refresh).
 */
export function createSingleRefresher<U extends StoredSession>(
  opts: SingleRefresherOptions<U>,
): (knownExpiresAt: number | null) => Promise<U | null> {
  let inflight: Promise<U | null> | null = null;
  return (knownExpiresAt) => {
    if (inflight) return inflight;
    const run = async (): Promise<U | null> => {
      const stored = await opts.readStored();
      if (stored === null) return null;
      if (knownExpiresAt !== null && stored.expiresAt > knownExpiresAt) return stored;
      return opts.refresh();
    };
    const name = opts.lockName ?? REFRESH_LOCK;
    inflight = (opts.locks ? opts.locks.request(name, run) : run()).finally(() => {
      inflight = null;
    });
    return inflight;
  };
}
