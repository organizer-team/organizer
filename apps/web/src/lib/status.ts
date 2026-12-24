import { useSyncExternalStore } from 'react';

/**
 * App-wide states the API client and the refresher report (ON-06, CE-01, CE-03): the session expired,
 * the token lacks access, the server or the network is unreachable. One small store, read with
 * `useAppStatus()`.
 */
export type Connection = 'online' | 'offline' | 'unavailable';

export interface AppStatus {
  sessionExpired: boolean;
  noAccess: boolean;
  connection: Connection;
}

const initial: AppStatus = { sessionExpired: false, noAccess: false, connection: 'online' };
let state: AppStatus = initial;
const listeners = new Set<() => void>();

export function getAppStatus(): AppStatus {
  return state;
}

export function setAppStatus(change: Partial<AppStatus>): void {
  const next = { ...state, ...change };
  if (
    next.sessionExpired === state.sessionExpired &&
    next.noAccess === state.noAccess &&
    next.connection === state.connection
  )
    return;
  state = next;
  for (const l of listeners) l();
}

/** Back to the initial state (sign-in, tests). */
export function resetAppStatus(): void {
  state = initial;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppStatus(): AppStatus {
  return useSyncExternalStore(subscribe, getAppStatus, getAppStatus);
}

/** Follows the browser's online/offline events; returns the cleanup. */
export function watchOnline(): () => void {
  const offline = () => setAppStatus({ connection: 'offline' });
  const online = () => {
    if (state.connection === 'offline') setAppStatus({ connection: 'online' });
  };
  window.addEventListener('offline', offline);
  window.addEventListener('online', online);
  if (navigator.onLine === false) offline();
  return () => {
    window.removeEventListener('offline', offline);
    window.removeEventListener('online', online);
  };
}
