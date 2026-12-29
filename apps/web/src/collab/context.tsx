import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import {
  createCollabSession,
  type CollabSession,
  type CollabState,
  type Peer,
  type ProviderLike,
} from './session.ts';

/**
 * Opens the co-editing session of a document: the real one in `main.tsx` (Hocuspocus), fakes in
 * tests and Storybook. Without a connector the editor works on a local document only ("Offline").
 */
export type CollabConnector = (docId: string) => CollabSession;

export const CollabContext = createContext<CollabConnector | null>(null);

/** A provider that never connects (no connector: Storybook pages without one, unit tests). */
function offlineProvider(): ProviderLike {
  return {
    awareness: null,
    sendStateless: () => undefined,
    connect: () => undefined,
    disconnect: () => undefined,
    destroy: () => undefined,
  };
}

const localConnector: CollabConnector = (docId) =>
  createCollabSession({
    docId,
    url: '',
    getToken: () => Promise.resolve(null),
    refresh: () => Promise.resolve(null),
    createProvider: offlineProvider,
    isOnline: () => false,
  });

interface Entry {
  session: CollabSession;
  refs: number;
  timer: ReturnType<typeof setTimeout> | null;
}
/**
 * Open sessions per connector and document, shared by the components that show it. Sessions are
 * opened in an effect (never during a render) and read through `useSyncExternalStore`.
 */
const sessions = new WeakMap<CollabConnector, Map<string, Entry>>();
const storeListeners = new Set<() => void>();
const notify = () => {
  for (const l of storeListeners) l();
};
const subscribeStore = (l: () => void) => {
  storeListeners.add(l);
  return () => storeListeners.delete(l);
};

/** Opens (or reuses) the session of `docId` for one more component. */
function acquire(connector: CollabConnector, docId: string): Entry {
  let map = sessions.get(connector);
  if (!map) sessions.set(connector, (map = new Map()));
  let entry = map.get(docId);
  if (!entry) {
    entry = { session: connector(docId), refs: 0, timer: null };
    map.set(docId, entry);
    notify();
  }
  entry.refs += 1;
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = null;
  return entry;
}

/** Releases it; destroyed after the current task when unused (StrictMode remounts reuse it). */
function release(connector: CollabConnector, docId: string, entry: Entry): void {
  entry.refs -= 1;
  if (entry.refs > 0) return;
  entry.timer = setTimeout(() => {
    if (entry.refs > 0) return;
    entry.session.destroy();
    const map = sessions.get(connector);
    if (map?.get(docId) === entry) map.delete(docId);
    notify();
  }, 0);
}

/** The session of `docId` while a component shows it (one per document, shared; null until opened). */
export function useCollabSession(docId: string | null): CollabSession | null {
  const connector = useContext(CollabContext) ?? localConnector;
  const read = () => (docId ? (sessions.get(connector)?.get(docId)?.session ?? null) : null);
  const session = useSyncExternalStore(subscribeStore, read, read);
  useEffect(() => {
    if (!docId) return undefined;
    const entry = acquire(connector, docId);
    return () => release(connector, docId, entry);
  }, [connector, docId]);
  return session;
}

const idle: CollabState = {
  status: 'connecting',
  readOnly: false,
  synced: false,
  denied: false,
  signedOut: false,
  unsynced: 0,
};
const noPeers: Peer[] = [];
const noop = () => () => undefined;

export function useCollabState(session: CollabSession | null): CollabState {
  return useSyncExternalStore(
    session ? session.subscribe : noop,
    session ? session.getState : () => idle,
  );
}

export function useCollabPeers(session: CollabSession | null): Peer[] {
  return useSyncExternalStore(
    session ? session.subscribe : noop,
    session ? session.getPeers : () => noPeers,
  );
}

/**
 * Resolves once the session has no unsynced edits (collab stored them), rejects after `timeoutMs`.
 * The document page waits on it before a type change or a cross-kind restore, and before it leaves
 * the editor after a live type change (CC-05 c3: the last edits are saved first).
 */
export function waitForSaved(session: CollabSession, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (session.getState().unsynced === 0) {
      resolve();
      return;
    }
    let unsubscribe = () => {};
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('unsaved'));
    }, timeoutMs);
    unsubscribe = session.subscribe(() => {
      if (session.getState().unsynced !== 0) return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
  });
}
