import {
  ApiError,
  EscalateResult,
  KindChangeResult,
  ResolveResult,
  RestoredDocument,
  RestoredEvent,
  RestoredInboxEntry,
  RestoredTask,
  RevisionsPage,
  type ItemType,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { inboxPanelPath } from '../lib/item-paths.ts';
import { showToast } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { kindNoun, localToday, reasonText, TRUNCATED_TEXT } from './inbox.ts';
import { entityKey, itemKindKey, spaceKey } from './keys.ts';
import { itemPlural, refreshItemLinks, titleOf, type ItemRef } from './storage.ts';

// The item actions outside the Inbox (capture-classify.md 5.4, 5.5, 7; CC-05, CC-07, CC-08; PR 13):
// change the type of a filed item (⋯ → Change type ›, it moves back to the Inbox), escalate it to a
// new project or area, and its history across kinds (one numbering, "Restore as <kind>").

const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : 'internal_error');

/** Every list, count and link list of the space, and the item's own objects of every kind. */
async function refreshItem(qc: QueryClient, spaceId: string, id: string) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: spaceKey(spaceId) }),
    qc.invalidateQueries({
      predicate: (q) =>
        (q.queryKey[0] === 'project' || q.queryKey[0] === 'area') && q.queryKey[2] === 'links',
    }),
    ...(['inbox', 'document', 'task', 'event'] as const).map((k) =>
      qc.invalidateQueries({ queryKey: entityKey(k, id) }),
    ),
  ]);
}

/** Records the live kind of `id` (an open panel or document page switches to it in place). */
export function setKnownKind(qc: QueryClient, id: string, kind: ItemType): void {
  qc.setQueryData(itemKindKey(id), kind);
}

/** The kind of `id` as last learnt here (a live `entity.kind_changed`, a type change), if any. */
export function useKnownKind(id: string): ItemType | undefined {
  const { data } = useQuery<ItemType | null>({
    queryKey: itemKindKey(id),
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
  });
  return data ?? undefined;
}

/**
 * A `prepare` step (the document page waiting for collab to save) that failed: the change was not
 * sent; its message is the toast.
 */
export class PrepareFailed extends Error {}

/** The toast of a failed type change or restore (a failed `prepare` names its own reason). */
const failText = (err: unknown, fallback: string) =>
  err instanceof PrepareFailed ? err.message : fallback;

/** The toast of a type change: "“Dentist” is an event now and moved to the Inbox" (P13Moved). */
export const movedText = (title: string, type: ItemType, kind: ItemType, filed: boolean) =>
  `“${titleOf(title, type)}” is ${kindNoun[kind].a} now${filed ? ' and moved to the Inbox' : ''}`;

/**
 * Change type of a filed item (P13ChangeType, P13Moved): `POST /api/items/:id/kind` with `today`;
 * the item lands in the Inbox in its new kind. The toast has Undo (only the old kind back; it stays in
 * the Inbox, CC-05 c2) and Open (its panel in the Inbox). `prepare` runs first (the document page
 * waits there until collab has saved every edit; a rejection cancels the change).
 */
export function useChangeItemType(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { item: ItemRef; kind: ItemType; prepare?: () => Promise<void> }) => {
      await v.prepare?.();
      return api.request('POST', `/api/items/${v.item.id}/kind`, {
        body: { kind: v.kind, baseVersion: v.item.version, today: localToday() },
        schema: KindChangeResult,
      });
    },
    onSuccess: (r, { item, kind }) => {
      qc.setQueryData(entityKey(kind, item.id), r.item);
      setKnownKind(qc, item.id, kind);
      const filed = item.home !== 'inbox';
      const text = movedText(item.title, item.type, kind, filed);
      showToast(r.warnings.length > 0 ? `${text} · ${TRUNCATED_TEXT}` : text, {
        open: inboxPanelPath(spaceId, item.id),
        action: {
          label: 'Undo',
          onClick: () => {
            void undoTypeChange(api, item, r.item.version)
              .then(() => setKnownKind(qc, item.id, item.type))
              .catch(() => showToast('Couldn’t undo. Try again', { tone: 'error' }))
              .finally(() => {
                void refreshItem(qc, spaceId, item.id);
                void refreshItemLinks(qc, [item]);
              });
          },
        },
      });
    },
    onError: (err) => showToast(failText(err, reasonText(codeOf(err))), { tone: 'error' }),
    onSettled: (_r, _e, v) => refreshItem(qc, spaceId, v.item.id),
  });
}

/**
 * The Undo of a type change (CC-05 c2): only the old kind back; the item stays in the Inbox until it
 * is sent again.
 */
async function undoTypeChange(
  api: ReturnType<typeof useApi>,
  item: ItemRef,
  version: number,
): Promise<void> {
  await api.request('POST', `/api/items/${item.id}/kind`, {
    body: { kind: item.type, baseVersion: version, today: localToday() },
    schema: KindChangeResult,
  });
}

export interface EscalateInput {
  to: 'project' | 'area';
  title: string;
  description?: string;
  deadline?: string;
  areaIds?: string[];
}

/** The page of a project or area. */
export const containerPath = (spaceId: string, to: 'project' | 'area', id: string) =>
  `/s/${spaceId}/${to === 'project' ? 'projects' : 'areas'}/${id}`;

/**
 * Create project / area from this (P13Escalate, CC-08; `POST /api/items/:id/escalate`): the item
 * stays where it is (an inbox entry becomes a document) and is linked to the new one. The caller
 * opens the new page; the toast "Created project “…” · Open" has no Undo (deleting it is the normal
 * delete).
 */
export function useEscalate(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { item: ItemRef } & EscalateInput) =>
      api.request('POST', `/api/items/${v.item.id}/escalate`, {
        body: {
          to: v.to,
          title: v.title,
          ...(v.description ? { description: v.description } : {}),
          ...(v.to === 'project' && v.deadline ? { deadline: v.deadline } : {}),
          ...(v.to === 'project' && v.areaIds && v.areaIds.length > 0
            ? { areaIds: v.areaIds }
            : {}),
          // an inbox entry first becomes a document (a type change: its version is checked)
          ...(v.item.type === 'inbox' ? { baseVersion: v.item.version } : {}),
        },
        schema: EscalateResult,
      }),
    onSuccess: (r, v) => {
      const made = 'project' in r ? r.project : r.area;
      if (v.item.type === 'inbox') setKnownKind(qc, v.item.id, 'document');
      showToast(`Created ${v.to} “${made.title}”`, {
        open: containerPath(spaceId, v.to, made.id),
      });
    },
    // CC-07 c5: nothing was created
    onError: (err, v) =>
      showToast(
        codeOf(err) === 'conflict'
          ? reasonText('conflict')
          : `Couldn’t create the ${v.to}. Try again.`,
        { tone: 'error' },
      ),
    onSettled: (_r, _e, v) => refreshItem(qc, spaceId, v.item.id),
  });
}

export const itemRevisionsKey = (id: string) => ['itemRevisions', id] as const;

/**
 * `GET /api/items/:id/revisions`: the item's history across every kind it had (one numbering,
 * capture-classify.md 7), newest first, 100 per page ("Load more").
 */
export function useItemRevisions(id: string, enabled = true) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: itemRevisionsKey(id),
    enabled: enabled && id !== '',
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request(
        'GET',
        `/api/items/${id}/revisions${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { schema: RevisionsPage },
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** The answer is in the snapshot's kind's shape (a cross-kind restore: `movedToInbox`). */
const restoredSchema: Record<
  ItemType,
  typeof RestoredTask | typeof RestoredEvent | typeof RestoredDocument | typeof RestoredInboxEntry
> = {
  task: RestoredTask,
  event: RestoredEvent,
  document: RestoredDocument,
  inbox: RestoredInboxEntry,
};

/**
 * Restore a version (`POST /api/<current kind>/:id/revisions/:version/restore`). A version of
 * another kind is a type change: the item takes the snapshot's kind and moves to the Inbox; the
 * toast "Restored as <kind> in the Inbox · Open" opens its Inbox panel.
 */
export function useRestoreItemVersion(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      id: string;
      kind: ItemType;
      version: number;
      baseVersion: number;
      as: ItemType;
      /** Runs first (the document page: wait until collab saved every edit); rejects to cancel. */
      prepare?: () => Promise<void>;
    }) => {
      await v.prepare?.();
      return api.request(
        'POST',
        `/api/${itemPlural[v.kind]}/${v.id}/revisions/${v.version}/restore`,
        { body: { baseVersion: v.baseVersion }, schema: restoredSchema[v.as] },
      );
    },
    onSuccess: (r, v) => {
      if (v.as !== v.kind) {
        setKnownKind(qc, v.id, v.as);
        showToast(`Restored as ${kindNoun[v.as].one} in the Inbox`, {
          open: inboxPanelPath(spaceId, v.id),
        });
        return;
      }
      showToast(r.movedToInbox ? 'Version restored into the Inbox' : 'Version restored', {
        ...(r.movedToInbox ? { open: inboxPanelPath(spaceId, v.id) } : {}),
      });
    },
    onError: (err, v) =>
      showToast(
        err instanceof PrepareFailed
          ? err.message
          : codeOf(err) === 'conflict'
            ? `This ${kindNoun[v.kind].one} changed meanwhile. Check the latest version and try again.`
            : codeOf(err) === 'use_complete'
              ? 'Use Complete for a repeating task; this version cannot be restored over it.'
              : 'Couldn’t update. Try again',
        { tone: 'error' },
      ),
    onSettled: (_r, _e, v) =>
      Promise.all([
        refreshItem(qc, spaceId, v.id),
        qc.invalidateQueries({ queryKey: itemRevisionsKey(v.id) }),
      ]),
  });
}

/** `POST /api/items/resolve` of one id (its live kind, title and space; CC-06). */
export function useResolvedItem(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['resolve', id],
    enabled: enabled && id !== '',
    queryFn: async () => {
      const r = await api.request('POST', '/api/items/resolve', {
        body: { ids: [id] },
        schema: ResolveResult,
      });
      return r.items[0] ?? { id, status: 'purged' as const };
    },
  });
}
