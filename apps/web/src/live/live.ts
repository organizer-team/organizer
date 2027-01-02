import type { LiveStatus, StreamMessage } from '@organizer/shared';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import { meKey, spacesKey } from '../api/hooks.ts';
import {
  activityKey,
  agendaKey,
  archiveKey,
  calendarRangeKey,
  calendarsKey,
  entitiesKey,
  entityKey,
  entityMutationKey,
  invitesKey,
  membersKey,
  searchKey,
  taskExecutionLogsKey,
  taskInstancesKey,
  taskStatusesKey,
  trashKey,
} from '../api/keys.ts';
import { cachedVersion } from '../lib/optimistic.ts';

/**
 * Live updates in the web app: the stream client (`createLiveClient` of `@organizer/shared`)
 * is started through a connector from the context; its messages become TanStack Query invalidations.
 */
export interface LiveHandlers {
  onMessage: (m: StreamMessage) => void;
  onReconnect: () => void;
  onPoll: () => void;
  onStatus: (s: LiveStatus) => void;
}

/** Starts a stream; returns its stop. */
export type LiveConnector = (handlers: LiveHandlers) => () => void;

export const LiveContext = createContext<LiveConnector | null>(null);

// ------------------------------------------------------------- store (status, revoked spaces)

interface LiveState {
  status: LiveStatus | null;
  revoked: ReadonlySet<string>;
}
let state: LiveState = { status: null, revoked: new Set() };
const listeners = new Set<() => void>();
function set(change: Partial<LiveState>) {
  state = { ...state, ...change };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const get = () => state;

export function useLiveState(): LiveState {
  return useSyncExternalStore(subscribe, get, get);
}

export function resetLiveState(): void {
  set({ status: null, revoked: new Set() });
}

export function markRevoked(spaceId: string): void {
  set({ revoked: new Set([...state.revoked, spaceId]) });
}

function clearRevoked() {
  if (state.revoked.size > 0) set({ revoked: new Set() });
}

/** Listeners of every stream message (screens that react beyond invalidations, e.g. the editor). */
const messageListeners = new Set<(m: StreamMessage) => void>();
export function onLiveMessage(l: (m: StreamMessage) => void): () => void {
  messageListeners.add(l);
  return () => {
    messageListeners.delete(l);
  };
}

// ------------------------------------------------------------- messages → invalidations

/** The query keys a change makes stale. */
export function keysFor(kind: string, id: string, spaceId: string): QueryKey[] {
  switch (kind) {
    case 'registry':
      return [
        entitiesKey(spaceId),
        entityKey(id),
        archiveKey(spaceId),
        trashKey(spaceId),
        agendaKey(spaceId),
        calendarRangeKey(spaceId),
        taskInstancesKey(spaceId),
        activityKey(spaceId),
        searchKey(),
      ];
    case 'calendar':
      return [calendarsKey(spaceId), calendarRangeKey(spaceId), agendaKey(spaceId)];
    case 'task_status':
      return [taskStatusesKey(spaceId), taskInstancesKey(spaceId), agendaKey(spaceId)];
    case 'task_instance':
      return [
        taskInstancesKey(spaceId),
        taskExecutionLogsKey(spaceId),
        agendaKey(spaceId),
        calendarRangeKey(spaceId),
        activityKey(spaceId),
      ];
    case 'link':
      return [agendaKey(spaceId)];
    case 'space':
      return [spacesKey];
    case 'member':
      return [spacesKey, membersKey(spaceId)];
    case 'invite':
      return [invitesKey(spaceId)];
    default:
      return [];
  }
}

/**
 * Applies one stream message. Own edits do not flicker: a `registry` change for an entity with a
 * pending mutation (`entityMutationKey`) or whose cached copies are all at the event's version or
 * newer is skipped.
 */
export function applyLiveMessage(
  qc: QueryClient,
  m: StreamMessage,
  ctx: { meId: string | undefined },
): void {
  if (m.type === 'ready' || m.type === 'resync' || m.type === 'token_expired') return;
  if (m.type === 'access_revoked') {
    markRevoked(m.spaceId);
    void qc.invalidateQueries({ queryKey: spacesKey });
    return;
  }
  if (m.type === 'registry.content') {
    void qc.invalidateQueries({ queryKey: entityKey(m.id) });
    return;
  }
  const [kind, op] = m.type.split('.') as [string, string];
  if (kind === 'member' && op === 'created' && m.id === ctx.meId) {
    clearRevoked();
    void qc.invalidateQueries({ queryKey: spacesKey });
  }
  if (kind === 'registry') {
    if (qc.isMutating({ mutationKey: entityMutationKey(m.id) }) > 0) return;
    const version = m.version ?? null;
    if (version !== null && op === 'updated') {
      const cached = cachedVersion(qc, m.id, keysFor('registry', m.id, m.spaceId));
      if (cached !== null && cached >= version) return;
    }
  }
  for (const queryKey of keysFor(kind, m.id, m.spaceId)) {
    void qc.invalidateQueries({ queryKey });
  }
  if (kind === 'link') {
    void qc.invalidateQueries({
      predicate: (q) => q.queryKey[0] === 'entity' && q.queryKey[2] === 'links',
    });
  }
  if (kind === 'task_instance') {
    void qc.invalidateQueries({
      predicate: (q) =>
        q.queryKey[0] === 'entity' &&
        (q.queryKey[2] === 'taskInstances' || q.queryKey[2] === 'taskExecutionLogs'),
    });
  }
}

/** Refetch the visible screens (after a reconnect, `resync`, and the polling fallback). */
export function refetchVisible(qc: QueryClient): void {
  void qc.refetchQueries({ type: 'active' });
}

/** Runs the stream while mounted (inside the signed-in shell); returns the status for the sidebar. */
export function useLiveUpdates(): LiveStatus | undefined {
  const connector = useContext(LiveContext);
  const qc = useQueryClient();
  useEffect(() => {
    if (!connector) return;
    const stop = connector({
      onMessage: (m) => {
        applyLiveMessage(qc, m, { meId: qc.getQueryData<{ id: string }>(meKey)?.id });
        for (const l of messageListeners) l(m);
      },
      onReconnect: () => refetchVisible(qc),
      onPoll: () => refetchVisible(qc),
      onStatus: (status) => set({ status }),
    });
    return () => {
      stop();
      set({ status: null });
    };
  }, [connector, qc]);
  const { status } = useLiveState();
  return connector ? (status ?? 'connecting') : undefined;
}
