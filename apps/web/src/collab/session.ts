import { CollabReply, documentName, type CollabRequest } from '@organizer/shared';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

/**
 * The co-editing session of one open document (ADR-018; CLAUDE.md "Collab"): a Y.Doc bound to the
 * Hocuspocus server through a provider (`HocuspocusProvider` in the app, a fake in tests and
 * Storybook). It keeps the connection state for the header indicator, the token fresh (refresh and
 * reconnect about 60 s before `exp`; a `token_expired` close or rejection reconnects with a fresh
 * one), the presence of the people in the document (awareness) and the stateless requests
 * (`checkpoint`, `restore`). Edits made while disconnected stay in the Y.Doc and are sent when the
 * provider reconnects.
 */

/** Refresh the token this long before its `exp` (the server closes the connection at `exp`). */
export const TOKEN_LEAD_MS = 60_000;
/** Reconnecting longer than this counts as offline (CE-01 c3). */
export const OFFLINE_AFTER_MS = 30_000;
/** A stateless request without an answer after this long fails. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** A token refresh that does not settle within this long counts as failed (backoff and retry). */
export const REFRESH_TIMEOUT_MS = 15_000;
/** Backoff of failed token refreshes: 1 s doubling up to 30 s. */
export const REFRESH_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export type CollabStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface CollabState {
  status: CollabStatus;
  /** The server made the connection read-only (a viewer). */
  readOnly: boolean;
  /** The first sync with the server finished (the content is the latest). */
  synced: boolean;
  /** The connection was refused or closed for good: no access (removed, trashed, no role). */
  denied: boolean;
  /** No token (signed out): the page starts the sign-in flow instead of the no-access screen. */
  signedOut: boolean;
  /** Local edits the server has not confirmed yet (0: everything is saved on the server). */
  unsynced: number;
}

/** A person in the document (awareness field `organizer`). */
export interface Peer {
  id: string;
  name: string;
  avatarUrl: string | null;
  color: string;
}

/** What the session needs from a Hocuspocus provider (the subset of `HocuspocusProvider`). */
export interface ProviderLike {
  awareness: Awareness | null;
  sendStateless(payload: string): void;
  connect(): unknown;
  disconnect(): void;
  destroy(): void;
}

/** The provider's configuration (the subset of `HocuspocusProviderConfiguration` used). */
export interface ProviderConfig {
  url: string;
  name: string;
  document: Y.Doc;
  token: () => Promise<string>;
  onAuthenticated: (data: { scope: 'read-write' | 'readonly' }) => void;
  onAuthenticationFailed: (data: { reason: string }) => void;
  onStatus: (data: { status: 'connecting' | 'connected' | 'disconnected' }) => void;
  onClose: (data: { event: { code: number; reason: string } }) => void;
  onStateless: (data: { payload: string }) => void;
  onSynced: (data: { state: boolean }) => void;
  /** The number of local changes not yet confirmed by the server. */
  onUnsyncedChanges: (data: { number: number }) => void;
}

export type ProviderFactory = (config: ProviderConfig) => ProviderLike;

export interface CollabSession {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  getState(): CollabState;
  /** The other people in the document (distinct users; my own other tabs are not listed). */
  getPeers(): Peer[];
  subscribe(listener: () => void): () => void;
  /**
   * Reconnects so the server checks the access again (an archive through a folder makes the
   * connection read-only without closing it; the new connection's scope tells the page).
   */
  recheckAccess(): void;
  /** Sets my presence (shown to the others as an avatar and the caret's colour and name). */
  setMe(me: Peer): void;
  /** Sends a stateless request and resolves with the server's reply (rejects after a timeout). */
  request(message: CollabRequest): Promise<CollabReply>;
  destroy(): void;
}

export interface CollabSessionOptions {
  docId: string;
  url: string;
  getToken: () => Promise<string | null>;
  /** A fresh token for `stale` (null: the session is gone). */
  refresh: (stale: string | null) => Promise<string | null>;
  createProvider: ProviderFactory;
  /** Clock and timers (tests). */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** `navigator.onLine` (tests). */
  isOnline?: () => boolean;
}

/** The `exp` of a JWT in ms since the epoch, or null (not a JWT, no `exp`). */
export function tokenExpiry(token: string | null): number | null {
  if (!token) return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Rejections after which reconnecting cannot help: no access to this document. */
const DENIED_REASONS = new Set(['forbidden', 'no_access', 'unknown_user', 'invalid_document_name']);
/** Rejections and closes that a fresh token fixes. */
const TOKEN_REASONS = new Set(['token_expired', 'invalid_token']);

export function createCollabSession(opts: CollabSessionOptions): CollabSession {
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const isOnline = opts.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine);
  const doc = new Y.Doc();
  let state: CollabState = {
    status: 'connecting',
    readOnly: false,
    synced: false,
    denied: false,
    signedOut: false,
    unsynced: 0,
  };
  const listeners = new Set<() => void>();
  let connectedOnce = false;
  let destroyed = false;
  let providerStatus: 'connecting' | 'connected' | 'disconnected' = 'connecting';
  let pendingReconnect = false;
  let tokenFailures = 0;
  let refreshTimer: unknown = null;
  let offlineTimer: unknown = null;
  let lastToken: string | null = null;
  let peers: Peer[] = [];
  let me: Peer | null = null;
  const waiting: { resolve: (r: CollabReply) => void; timer: unknown }[] = [];

  const emit = () => {
    for (const l of listeners) l();
  };
  const set = (change: Partial<CollabState>) => {
    const next = { ...state, ...change };
    if (
      next.status === state.status &&
      next.readOnly === state.readOnly &&
      next.synced === state.synced &&
      next.denied === state.denied &&
      next.signedOut === state.signedOut &&
      next.unsynced === state.unsynced
    )
      return;
    state = next;
    emit();
  };

  const stopOfflineTimer = () => {
    if (offlineTimer !== null) clearTimer(offlineTimer);
    offlineTimer = null;
  };
  /** Disconnected: reconnecting (offline when the device says so, or after 30 s). */
  const disconnected = () => {
    if (state.denied || state.signedOut || destroyed) return;
    if (!isOnline()) {
      stopOfflineTimer();
      set({ status: 'offline' });
      return;
    }
    if (!connectedOnce) {
      set({ status: 'connecting' });
      return;
    }
    if (state.status !== 'reconnecting' && state.status !== 'offline') {
      set({ status: 'reconnecting' });
      stopOfflineTimer();
      offlineTimer = setTimer(() => {
        offlineTimer = null;
        if (state.status === 'reconnecting') set({ status: 'offline' });
      }, OFFLINE_AFTER_MS);
    }
  };

  const reconnect = () => {
    if (destroyed || state.denied || state.signedOut) return;
    if (providerStatus === 'disconnected') {
      pendingReconnect = false;
      void provider.connect();
      return;
    }
    // HocuspocusProviderWebsocket.disconnect() closes the socket asynchronously while its status
    // is still `connected`, and connect() is a no-op until the socket is `disconnected`. Wait for
    // the disconnect event before reconnecting so shouldConnect is not left false.
    pendingReconnect = true;
    provider.disconnect();
  };

  let retryTimer: unknown = null;
  /**
   * A fresh token for `stale`: a refresh that fails or does not settle within 15 s is retried with
   * backoff (like the live client); null (signed out) is final.
   */
  const refreshToken = (stale: string | null, attempt = 0): Promise<string | null> =>
    new Promise<string | null>((resolve, reject) => {
      const timer = setTimer(() => reject(new Error('refresh timed out')), REFRESH_TIMEOUT_MS);
      opts.refresh(stale).then(
        (t) => {
          clearTimer(timer);
          resolve(t);
        },
        (err: unknown) => {
          clearTimer(timer);
          reject(err instanceof Error ? err : new Error('refresh failed'));
        },
      );
    }).catch(
      () =>
        new Promise<string | null>((resolve) => {
          if (destroyed) return resolve(null);
          const delay = REFRESH_BACKOFF_MS[Math.min(attempt, REFRESH_BACKOFF_MS.length - 1)]!;
          retryTimer = setTimer(() => {
            retryTimer = null;
            if (destroyed) return resolve(null);
            void refreshToken(stale, attempt + 1).then(resolve);
          }, delay);
        }),
    );

  /** Refreshes the token shortly before its `exp` and reconnects with the fresh one. */
  const scheduleRefresh = (token: string | null) => {
    if (refreshTimer !== null) clearTimer(refreshTimer);
    refreshTimer = null;
    const exp = tokenExpiry(token);
    if (exp === null) return;
    refreshTimer = setTimer(
      () => {
        refreshTimer = null;
        void refreshToken(token).then((fresh) => {
          if (fresh && fresh !== token) reconnect();
        });
      },
      Math.max(0, exp - TOKEN_LEAD_MS - now()),
    );
  };

  /** The token of a (re)connect: refreshed first when it expires within the lead time. */
  const token = async (): Promise<string> => {
    let t = await opts.getToken();
    const exp = tokenExpiry(t);
    if (t !== null && exp !== null && exp - TOKEN_LEAD_MS <= now()) {
      // a refresh that does not settle within 15 s: connect with the current token (the server's
      // answer or the scheduled refresh takes it from there)
      const stale = t;
      t =
        (await new Promise<string | null>((resolve) => {
          const timer = setTimer(() => resolve(null), REFRESH_TIMEOUT_MS);
          opts.refresh(stale).then(
            (fresh) => {
              clearTimer(timer);
              resolve(fresh);
            },
            () => {
              clearTimer(timer);
              resolve(null);
            },
          );
        })) ?? t;
    }
    lastToken = t;
    scheduleRefresh(t);
    return t ?? '';
  };

  const signOut = () => {
    pendingReconnect = false;
    set({ signedOut: true, status: 'offline' });
    stopOfflineTimer();
    provider.disconnect();
  };
  const deny = () => {
    pendingReconnect = false;
    set({ denied: true, status: 'offline' });
    stopOfflineTimer();
    provider.disconnect();
  };

  const provider = opts.createProvider({
    url: opts.url,
    name: documentName(opts.docId),
    document: doc,
    token,
    onAuthenticated: ({ scope }) => {
      connectedOnce = true;
      tokenFailures = 0;
      stopOfflineTimer();
      set({ status: 'connected', readOnly: scope === 'readonly' });
    },
    onAuthenticationFailed: ({ reason }) => {
      if (reason === 'missing_token') return signOut();
      if (DENIED_REASONS.has(reason)) return deny();
      if (TOKEN_REASONS.has(reason)) {
        tokenFailures += 1;
        // a fresh token was refused too: not a token problem
        if (tokenFailures > 2) return deny();
        void refreshToken(lastToken).then((fresh) => (fresh ? reconnect() : signOut()));
        return;
      }
      // auth_unavailable, shutting_down: the provider retries
      disconnected();
    },
    onStatus: ({ status }) => {
      providerStatus = status;
      if (status === 'disconnected') {
        if (pendingReconnect && !destroyed && !state.denied && !state.signedOut) {
          pendingReconnect = false;
          void provider.connect();
        }
        disconnected();
      } else if (status === 'connecting' && !connectedOnce) {
        set({ status: 'connecting' });
      }
    },
    onClose: ({ event }) => {
      // 4401 token_expired: the reconnect's token function refreshes it; 4403 access_revoked: the
      // reconnect either comes back read-only (a downgrade) or is refused (no access)
      if (event.code === 4401 || event.reason === 'token_expired') {
        void refreshToken(lastToken);
      }
      disconnected();
    },
    onStateless: ({ payload }) => {
      let parsed: CollabReply;
      try {
        parsed = CollabReply.parse(JSON.parse(payload));
      } catch {
        return;
      }
      const next = waiting.shift();
      if (!next) return;
      clearTimer(next.timer);
      next.resolve(parsed);
    },
    onSynced: ({ state: synced }) => {
      if (synced) set({ synced: true });
    },
    onUnsyncedChanges: ({ number }) => set({ unsynced: Math.max(0, number) }),
  });

  const awareness = provider.awareness ?? new Awareness(doc);

  const readPeers = () => {
    const byId = new Map<string, Peer>();
    for (const [clientId, s] of awareness.getStates()) {
      if (clientId === awareness.clientID) continue;
      const p = (s as { organizer?: Peer }).organizer;
      if (!p || typeof p.id !== 'string' || p.id === me?.id) continue;
      if (!byId.has(p.id)) byId.set(p.id, p);
    }
    const next = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (
      next.length === peers.length &&
      next.every((p, i) => p.id === peers[i]?.id && p.name === peers[i]?.name)
    )
      return;
    peers = next;
    emit();
  };
  awareness.on('change', readPeers);

  const onOnline = () => {
    if (state.status === 'offline' && !state.denied && !state.signedOut) {
      set({ status: 'reconnecting' });
      void provider.connect();
    }
  };
  const onOffline = () => disconnected();
  const onVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (destroyed || state.denied || state.signedOut || !isOnline()) return;
    if (providerStatus === 'disconnected' || state.status === 'offline') {
      if (state.status === 'offline') set({ status: 'reconnecting' });
      pendingReconnect = false;
      void provider.connect();
      return;
    }
    const exp = tokenExpiry(lastToken);
    if (lastToken !== null && exp !== null && exp - TOKEN_LEAD_MS <= now()) {
      const stale = lastToken;
      void refreshToken(stale).then((fresh) => {
        if (fresh && fresh !== stale) reconnect();
      });
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return {
    doc,
    awareness,
    getState: () => state,
    getPeers: () => peers,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    recheckAccess: reconnect,
    setMe(p) {
      me = p;
      awareness.setLocalStateField('organizer', p);
      readPeers();
    },
    request(message) {
      return new Promise<CollabReply>((resolve, reject) => {
        const entry = {
          resolve,
          timer: setTimer(() => {
            const i = waiting.indexOf(entry);
            if (i >= 0) waiting.splice(i, 1);
            reject(new Error('collab request timed out'));
          }, REQUEST_TIMEOUT_MS),
        };
        waiting.push(entry);
        provider.sendStateless(JSON.stringify(message));
      });
    },
    destroy() {
      destroyed = true;
      if (refreshTimer !== null) clearTimer(refreshTimer);
      if (retryTimer !== null) clearTimer(retryTimer);
      stopOfflineTimer();
      awareness.off('change', readPeers);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      provider.destroy();
      doc.destroy();
    },
  };
}
