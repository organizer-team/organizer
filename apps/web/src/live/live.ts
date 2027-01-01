import type { LiveStatus, StreamMessage } from '@organizer/shared';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import { meKey, spacesKey } from '../api/hooks.ts';
import { entityKey, entityMutationKey, itemKindKey, listKey } from '../api/keys.ts';
import { cachedVersion, isPending } from '../lib/optimistic.ts';

/**
 * Live updates in the web app (decision 7, LU-01…LU-06): the stream client (`createLiveClient` of
 * `@organizer/shared`) is started through a connector from the context (the real one in `main.tsx`,
 * none in unit tests and Storybook); its messages become TanStack Query invalidations.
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

const lists = (spaceId: string, ...names: Parameters<typeof listKey>[1][]): QueryKey[] =>
  names.map((n) => listKey(spaceId, n));

/** The storage screens an item change can touch (Inbox, Resources, Archive, Trash). */
const storage = ['inbox', 'resources', 'archive', 'trash'] as const;

/** The queries a change makes stale (lists, pages, counts). */
export function keysFor(kind: string, id: string, spaceId: string): QueryKey[] {
  switch (kind) {
    case 'project':
    case 'area':
      return [
        ...lists(
          spaceId,
          'projects',
          'areas',
          'tasks',
          'counts',
          'agenda',
          'calendar',
          'archive',
          'trash',
        ),
        entityKey(kind, id),
      ];
    case 'task':
      // `entityKey` is a prefix: the task's links, revisions and completions (`taskCompletionsKey`) too
      return [
        ...lists(spaceId, 'tasks', 'projects', 'areas', 'counts', 'agenda', 'calendar', ...storage),
        entityKey('task', id),
      ];
    case 'document':
    case 'event':
      return [
        ...lists(
          spaceId,
          'projects',
          'areas',
          'counts',
          ...storage,
          ...(kind === 'document'
            ? (['documents'] as const)
            : (['events', 'agenda', 'calendar'] as const)),
        ),
        entityKey(kind, id),
      ];
    case 'inbox':
      // an inbox entry (capture-classify PR 7): the Inbox, counts, Trash, Archive and link lists
      return [...lists(spaceId, 'projects', 'areas', 'counts', ...storage), entityKey('inbox', id)];
    case 'link':
      // a link id says nothing about its ends: every list and page that shows links
      return [
        ...lists(spaceId, 'projects', 'areas', 'tasks', 'agenda', 'resources', 'inbox'),
        ['project'],
        ['area'],
        ['task'],
        ['event'],
        ['document'],
      ];
    case 'folder':
      return [
        // a folder's trash or archive hides or shows its items: counts and the Tasks view change
        ...lists(spaceId, 'folders', 'resources', 'archive', 'trash', 'counts', 'tasks'),
        entityKey('folder', id),
      ];
    case 'space':
      return [spacesKey];
    case 'member':
      return [spacesKey, listKey(spaceId, 'members')];
    case 'invite':
      return [['space', spaceId, 'invites']];
    default:
      return [];
  }
}

/**
 * The owners whose `linksKey` queries (project and area pages, the edit dialog) a change
 * makes stale: an item appears on, changes or leaves its owners' pages; a project or area is listed
 * on the other side of project ↔ area links.
 */
export function linkOwnersFor(kind: string): ('project' | 'area')[] {
  if (
    kind === 'task' ||
    kind === 'document' ||
    kind === 'event' ||
    kind === 'inbox' ||
    kind === 'link'
  )
    return ['project', 'area'];
  if (kind === 'project') return ['area'];
  if (kind === 'area') return ['project'];
  return [];
}

/** The `linksKey` queries of `owner` pages in `spaceId` (never another space's). */
const linksQuery = (owner: string, spaceId: string) => (q: { queryKey: readonly unknown[] }) =>
  q.queryKey[0] === owner && q.queryKey[2] === 'links' && q.queryKey[3] === spaceId;

const versioned = new Set(['project', 'area', 'folder', 'document', 'task', 'event']);

/**
 * Applies one stream message. Own edits do not flicker: a change of an entity with a pending mutation
 * (`entityMutationKey`) or whose cached copies are all at the event's version or newer is skipped.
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
  if (m.type === 'document.content') {
    void qc.invalidateQueries({ queryKey: entityKey('document', m.id) });
    return;
  }
  if (m.type === 'entity.kind_changed') {
    applyKindChange(qc, m.id, m.kind, m.spaceId);
    return;
  }
  if ('taskId' in m) {
    void qc.invalidateQueries({ queryKey: [...entityKey('task', m.taskId), 'log'] });
    void qc.invalidateQueries({ queryKey: entityKey('task', m.taskId) });
    return;
  }
  const [kind, op] = m.type.split('.') as [string, string];
  if (kind === 'member' && op === 'created' && m.id === ctx.meId) {
    clearRevoked();
    void qc.invalidateQueries({ queryKey: spacesKey });
  }
  if (versioned.has(kind)) {
    if (qc.isMutating({ mutationKey: entityMutationKey(kind, m.id) }) > 0) return;
    if (isPending(kind, m.id)) return;
    const cached = cachedVersion(qc, m.id, keysFor(kind, m.id, m.spaceId));
    // a card column change makes no version (0011): a project or area at the cached version is
    // still refetched, only an older event is skipped
    const columned = kind === 'project' || kind === 'area';
    if (
      m.version !== null &&
      cached !== null &&
      (columned ? cached > m.version : cached >= m.version) &&
      op === 'updated'
    )
      return;
  }
  for (const queryKey of keysFor(kind, m.id, m.spaceId)) void qc.invalidateQueries({ queryKey });
  for (const owner of linkOwnersFor(kind))
    void qc.invalidateQueries({ predicate: linksQuery(owner, m.spaceId) });
}

const ITEM_KINDS = ['inbox', 'document', 'task', 'event'] as const;

/**
 * An item changed its kind (`entity.kind_changed`, capture-classify.md 8): every list any item kind is
 * shown in and the counts are stale (the id left one kind's lists and joined another's, in the Inbox);
 * the old kinds' cached objects are dropped when no screen shows them (an open one refetches and
 * resolves the item again), the new kind's object is refetched; link lists of its space too.
 */
function applyKindChange(qc: QueryClient, id: string, kind: string, spaceId: string): void {
  // an open panel or document page of this id switches to the new kind in place
  qc.setQueryData(itemKindKey(id), kind);
  const keys = new Map<string, QueryKey>();
  for (const k of ITEM_KINDS) {
    for (const key of keysFor(k, id, spaceId)) keys.set(JSON.stringify(key), key);
    if (k !== kind) qc.removeQueries({ queryKey: entityKey(k, id), type: 'inactive' });
  }
  for (const queryKey of keys.values()) void qc.invalidateQueries({ queryKey });
  for (const owner of ['project', 'area'] as const)
    void qc.invalidateQueries({ predicate: linksQuery(owner, spaceId) });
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
