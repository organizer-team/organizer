import {
  ApiError,
  ArchivePage,
  CalendarEvent,
  DocumentMeta,
  EmptyTrashResult,
  Folder,
  KIND_HOME,
  FoldersResponse,
  InboxPage,
  inboxEntryLabel,
  LinkBatchResponse,
  ResourcesPage,
  Task,
  TrashPage,
  type ApiClient,
  type ArchiveEntry,
  type FolderNode,
  type InboxItem,
  type ItemHome,
  type ItemType,
  type ResourceEntry,
  type TrashItem,
  type TypedItem,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { applyOptimistic, updateListItems } from '../lib/optimistic.ts';
import { folderPagePath, readyOpenPath } from '../lib/item-paths.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey, listKey, spaceKey } from './keys.ts';
import { PAGE_LIMIT } from './para.ts';

// Storage screens (plan section 5, step 7; IN-*, RS-*, AR-*, TR-*): the Inbox, Resources and the
// folder tree, the item actions (link, move, archive) with one Undo, the Archive and the Trash.

export const itemPlural: Record<ItemType, string> = {
  document: 'documents',
  task: 'tasks',
  event: 'events',
  inbox: 'inbox-entries',
};
export const kindPlural = {
  ...itemPlural,
  project: 'projects',
  area: 'areas',
  folder: 'folders',
} as const;
export type StorageKind = keyof typeof kindPlural;

/** What the item actions need of an item (Inbox row, Resources entry). */
export interface ItemRef {
  type: ItemType;
  id: string;
  title: string;
  version: number;
  home: ItemHome;
  folderId: string | null;
}

export const refOf = (i: TypedItem | InboxItem): ItemRef => ({
  type: i.type,
  id: i.id,
  title: i.type === 'inbox' ? inboxEntryLabel(i) : i.title,
  version: i.version,
  home: i.home,
  folderId: i.folderId,
});

/** The shown name of an item's home. */
export const homeLabel = (home: ItemHome): string =>
  home === 'inbox'
    ? 'Inbox'
    : home === 'tasks'
      ? 'Tasks'
      : home === 'calendar'
        ? 'Calendar'
        : 'Resources';

/**
 * The home chip of a row (2026-12-29): the home's label only when it differs from the list the row
 * is in (`list`: that list's home), so Tasks never shows "Tasks", the Calendar never "Calendar".
 */
export const homeChipLabel = (home: ItemHome, list: ItemHome | null): string | null =>
  home === list ? null : homeLabel(home);

/** Only documents go into folders; tasks and events live in Tasks and Calendar (ADR-037). */
export const canFile = (i: Pick<ItemRef, 'type'>) => i.type === 'document';

/** A shown title (documents may have an empty one). */
export const titleOf = (title: string, type?: string) =>
  title.trim() !== '' ? title : type === 'document' ? 'Untitled document' : 'Untitled';

/**
 * The shown label of any listed object: an inbox entry's title, else the first line of its text
 * (`text`, or a list's `firstLine`), else "Untitled" (`inboxEntryLabel`); anything else `titleOf`.
 */
export const labelOf = (i: { type: string; title: string; text?: string; firstLine?: string }) =>
  i.type === 'inbox' ? inboxEntryLabel(i) : titleOf(i.title, i.type);

/** `?limit=100&cursor=…` plus the list's own parameters. */
const pageQuery = (cursor: string | null, extra: Record<string, string> = {}) => {
  const q = new URLSearchParams({ limit: String(PAGE_LIMIT), ...extra });
  if (cursor) q.set('cursor', cursor);
  return q.toString();
};

// ------------------------------------------------------------------------------------ lists

/** `GET /api/spaces/:id/inbox`: tasks, documents and events, newest arrival first. */
export function useInbox(spaceId: string) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: listKey(spaceId, 'inbox'),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', `/api/spaces/${spaceId}/inbox?${pageQuery(pageParam)}`, {
        schema: InboxPage,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** `GET /api/spaces/:id/resources?folderId=`: subfolders, items and links of a folder (or the root). */
export function useResources(spaceId: string, folderId: string | null) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: [...listKey(spaceId, 'resources'), folderId ?? 'root'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request(
        'GET',
        `/api/spaces/${spaceId}/resources?${pageQuery(pageParam, folderId ? { folderId } : {})}`,
        { schema: ResourcesPage },
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });
}

/** `GET /api/spaces/:id/folders`: the whole active folder tree (flat). */
export function useFolders(spaceId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    enabled,
    queryKey: listKey(spaceId, 'folders'),
    queryFn: async () =>
      (await api.request('GET', `/api/spaces/${spaceId}/folders`, { schema: FoldersResponse }))
        .folders,
  });
}

/** The folders from the root down to `id` (empty for the root or an unknown folder). */
export function folderPath(folders: FolderNode[], id: string | null): FolderNode[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: FolderNode[] = [];
  let at = id ? byId.get(id) : undefined;
  while (at && path.length <= 20) {
    path.unshift(at);
    at = at.parentId ? byId.get(at.parentId) : undefined;
  }
  return path;
}

/** The tree in display order (depth first, by position): each folder with its depth. */
export function flattenTree(folders: FolderNode[]): { folder: FolderNode; depth: number }[] {
  const children = new Map<string | null, FolderNode[]>();
  for (const f of folders) {
    const list = children.get(f.parentId) ?? [];
    list.push(f);
    children.set(f.parentId, list);
  }
  for (const list of children.values())
    list.sort((a, b) =>
      a.position < b.position ? -1 : a.position > b.position ? 1 : a.id.localeCompare(b.id),
    );
  const out: { folder: FolderNode; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of children.get(parent) ?? []) {
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** `GET /api/spaces/:id/archive`: archived objects, newest first. */
export function useArchive(spaceId: string, q = '') {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: [...listKey(spaceId, 'archive'), q],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', `/api/spaces/${spaceId}/archive?${pageQuery(pageParam, q ? { q } : {})}`, {
        schema: ArchivePage,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** `GET /api/spaces/:id/trash`: entries in the trash, newest first. */
export function useTrash(spaceId: string) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: listKey(spaceId, 'trash'),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', `/api/spaces/${spaceId}/trash?${pageQuery(pageParam)}`, {
        schema: TrashPage,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Every storage list and count of the space (after a change that moves things between them). */
export async function refreshStorage(qc: QueryClient, spaceId: string): Promise<void> {
  await qc.invalidateQueries({ queryKey: spaceKey(spaceId) });
}

// ------------------------------------------------------------------------------ item actions

export type MoveDestination = { home: 'inbox' } | { folderId: string | null };

/**
 * A task or an event has no folder: any place outside the Inbox is its kind's home (ADR-037). An
 * inbox entry never moves (callers skip it).
 */
function moveBody(type: ItemType, to: MoveDestination) {
  if ('home' in to || type === 'inbox') return { home: 'inbox' };
  if (type !== 'document') return { home: KIND_HOME[type] };
  return to.folderId ? { folderId: to.folderId } : { home: 'resources' };
}

/**
 * `POST /api/<items>/:id/move` to the Inbox, a folder or the Resources root (appended); a task or an
 * event out of the Inbox goes to Tasks or Calendar.
 */
export function moveItem(api: ApiClient, item: Pick<ItemRef, 'type' | 'id'>, to: MoveDestination) {
  // an inbox entry has no move route: it always stays in the Inbox
  if (item.type === 'inbox') return Promise.reject(batchError('invalid_request'));
  const path = `/api/${itemPlural[item.type]}/${item.id}/move`;
  const body = moveBody(item.type, to);
  if (item.type === 'document') return api.request('POST', path, { body, schema: DocumentMeta });
  if (item.type === 'task') return api.request('POST', path, { body, schema: Task });
  return api.request('POST', path, { body, schema: CalendarEvent });
}

/** Where an item was before a move (its Undo). */
export const placeOf = (i: ItemRef): MoveDestination =>
  i.home === 'inbox' ? { home: 'inbox' } : { folderId: i.folderId };

export type LinkTarget = { type: 'project' | 'area'; id: string; title: string };

export type ItemAction =
  | { kind: 'archive' }
  /** Delete: to the Trash (`DELETE /api/<items>/:id`; Undo restores it). */
  | { kind: 'trash' }
  | { kind: 'move'; folderId: string | null; folderTitle: string }
  | { kind: 'link'; target: LinkTarget }
  /**
   * "Link & file" (PA-02 c4): links, and moves Inbox items to the Resources root (tasks and events to
   * Tasks and Calendar).
   */
  | { kind: 'linkFile'; target: LinkTarget };

/** The toast text of a finished action on `n` items (`one`: the item's title when n = 1). */
export function actionText(action: ItemAction, n: number, one: string): string {
  const what = n === 1 ? `“${one}”` : `${n} items`;
  if (action.kind === 'archive') return `Archived ${what}`;
  if (action.kind === 'trash') return `Moved ${what} to Trash`;
  if (action.kind === 'move') return `Moved ${what} to ${action.folderTitle}`;
  if (action.kind === 'linkFile') return `Linked and filed ${what} (${action.target.title})`;
  return `Linked ${what} to ${action.target.title}`;
}

/** The API error codes of a move or link, as the user reads them. */
export function storageErrorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : '';
  switch (code) {
    case 'cycle':
      return 'A folder can’t go inside itself or its subfolders';
    case 'folder_too_deep':
      return 'Folders can be at most 20 levels deep';
    case 'parent_trashed':
      return 'That folder is in the Trash';
    case 'archived':
      return 'That folder is archived and read only';
    case 'cross_space':
      return 'That folder belongs to another space';
    case 'already_linked':
      return 'It is already linked there';
    case 'forbidden':
      return 'Viewers can’t make changes in this space';
    case 'not_found':
      return 'It no longer exists';
    case 'conflict':
      return 'Changed by someone since — refresh';
    default:
      return 'Couldn’t update. Try again';
  }
}

interface Done {
  item: ItemRef;
  /** Links the action added (its Undo removes them). */
  linkIds: string[];
}

const batchError = (code: string) => new ApiError(409, code, { error: code }, null);

/** The API's limit of one `POST /api/links/batch`. */
export const LINK_BATCH_MAX = 100;

/**
 * `POST /api/links/batch` in chunks of at most 100 entries; the results in the input order (a chunk
 * that failed as a whole gives an error for each of its entries).
 */
export async function linkBatch(
  api: ApiClient,
  kind: 'add' | 'remove',
  entries: unknown[],
): Promise<LinkBatchResponse['results']> {
  const out: LinkBatchResponse['results'] = [];
  for (let i = 0; i < entries.length; i += LINK_BATCH_MAX) {
    const chunk = entries.slice(i, i + LINK_BATCH_MAX);
    try {
      const r = await api.request('POST', '/api/links/batch', {
        body: { [kind]: chunk },
        schema: LinkBatchResponse,
      });
      out.push(...chunk.map((_e, j) => r.results[j] ?? { error: 'internal_error' }));
    } catch (err) {
      const error = err instanceof ApiError ? err.code : 'internal_error';
      out.push(...chunk.map(() => ({ error })));
    }
  }
  return out;
}

/** Runs an action on every item: `done` the items it changed, `errors` the reasons of the others. */
async function runAll(
  api: ApiClient,
  items: ItemRef[],
  action: ItemAction,
): Promise<{ done: Done[]; errors: unknown[] }> {
  const done: Done[] = [];
  const errors: unknown[] = [];
  if (action.kind === 'archive' || action.kind === 'move' || action.kind === 'trash') {
    const rs = await Promise.allSettled(
      items.map((item) =>
        action.kind === 'trash'
          ? api.request('DELETE', `/api/${itemPlural[item.type]}/${item.id}`)
          : action.kind === 'archive'
            ? api.request('POST', `/api/${itemPlural[item.type]}/${item.id}/archive`, {
                body: { baseVersion: item.version },
              })
            : moveItem(api, item, { folderId: action.folderId }),
      ),
    );
    rs.forEach((r, i) => {
      if (r.status === 'fulfilled') done.push({ item: items[i]!, linkIds: [] });
      else errors.push(r.reason);
    });
    return { done, errors };
  }
  // Link to… only links (PA-02 c4: the items stay where they are); Link & file moves Inbox items to
  // the Resources root first (a task or an event: to Tasks or Calendar); then ONE batch adds every link
  const file = action.kind === 'linkFile';
  const moved = await Promise.allSettled(
    items.map((item) =>
      // an inbox entry is only linked: it stays in the Inbox (it cannot be filed)
      file && item.home === 'inbox' && item.type !== 'inbox'
        ? moveItem(api, item, { folderId: null })
        : Promise.resolve(null),
    ),
  );
  const ready: ItemRef[] = [];
  moved.forEach((r, i) => {
    if (r.status === 'fulfilled') ready.push(items[i]!);
    else errors.push(r.reason);
  });
  if (ready.length === 0) return { done, errors };
  const results = await linkBatch(
    api,
    'add',
    ready.map((item) => ({
      from: { type: action.target.type, id: action.target.id },
      to: { type: item.type, id: item.id },
    })),
  );
  const back: ItemRef[] = [];
  ready.forEach((item, i) => {
    const r = results[i];
    if (r && !('error' in r)) done.push({ item, linkIds: r.link ? [r.link.id] : [] });
    else {
      errors.push(batchError(r && 'error' in r ? r.error : 'internal_error'));
      back.push(item);
    }
  });
  // not linked: put the Inbox ones back where they were
  await Promise.allSettled(
    back
      .filter((i) => file && i.home === 'inbox' && i.type !== 'inbox')
      .map((i) => moveItem(api, i, { home: 'inbox' })),
  );
  return { done, errors };
}

/** Undo of `runAll`; resolves with the number of items that could not be reverted. */
async function undoAll(api: ApiClient, done: Done[], action: ItemAction): Promise<number> {
  if (action.kind === 'archive') {
    const rs = await Promise.allSettled(
      done.map(({ item }) =>
        api.request('POST', `/api/${itemPlural[item.type]}/${item.id}/unarchive`),
      ),
    );
    return rs.filter((r) => r.status === 'rejected').length;
  }
  if (action.kind === 'trash') {
    const rs = await Promise.allSettled(
      done.map(({ item }) =>
        api.request('POST', `/api/${itemPlural[item.type]}/${item.id}/restore`, { body: {} }),
      ),
    );
    return rs.filter((r) => r.status === 'rejected').length;
  }
  let failed = 0;
  let revert = done;
  const linkIds = done.flatMap((d) => d.linkIds);
  if (linkIds.length > 0) {
    const results = await linkBatch(api, 'remove', linkIds);
    const removed = new Set(linkIds.filter((_id, i) => results[i] && !('error' in results[i]!)));
    // an item whose link could not be removed stays where it is
    revert = done.filter((d) => d.linkIds.every((id) => removed.has(id)));
    failed += done.length - revert.length;
  }
  // Link to… moved nothing: removing the links is the whole Undo
  if (action.kind === 'link') return failed;
  // inbox entries were only linked (never filed): nothing to move back
  const rs = await Promise.allSettled(
    revert
      .filter((d) => d.item.type !== 'inbox')
      .map((d) => moveItem(api, d.item, placeOf(d.item))),
  );
  return failed + rs.filter((r) => r.status === 'rejected').length;
}

/**
 * "Open" of an action's toast (decision 3, PR 13): Move to… opens the folder; Link & file opens the
 * item(s) in their new place when all went to one place (`readyOpenPath`); the others move nothing
 * somewhere to open.
 */
function actionOpen(spaceId: string, action: ItemAction, done: Done[]): { open?: string } {
  if (action.kind === 'move') return { open: folderPagePath(spaceId, action.folderId) };
  if (action.kind !== 'linkFile') return {};
  const open = readyOpenPath(
    spaceId,
    done.map((d) => d.item),
  );
  return open ? { open } : {};
}

/**
 * Link to…, Move to… and Archive of one or many items (IN-02…IN-05): the rows leave the shown list at
 * once (`source`: the list's query key prefix), the requests run, then ONE toast with Undo reverts every
 * item that succeeded. Items that failed come back with an error toast naming the reason.
 */
export function useItemActions(spaceId: string, source: QueryKey) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { items: ItemRef[]; action: ItemAction }) => {
      return runAll(api, v.items, v.action);
    },
    onMutate: async (v) => {
      // Link to… keeps the rows (they only gain a chip)
      if (v.action.kind === 'link') return { rollback: () => {} };
      // Link & file keeps inbox entries in the Inbox (they are only linked)
      const leaving = v.items.filter((i) => !(v.action.kind === 'linkFile' && i.type === 'inbox'));
      const ids = new Set(leaving.map((i) => i.id));
      const rollback = await applyOptimistic(qc, [source], () =>
        updateListItems<{ id?: string }>(qc, source, (items) =>
          items.filter((x) => !(x.id && ids.has(x.id))),
        ),
      );
      return { rollback };
    },
    onSuccess: ({ done, errors }, v, ctx) => {
      if (done.length === 0) {
        ctx?.rollback();
        showToast(storageErrorText(errors[0]), { tone: 'error' });
        return;
      }
      const first = done[0]!.item;
      showToast(actionText(v.action, done.length, titleOf(first.title, first.type)), {
        ...actionOpen(spaceId, v.action, done),
        action: {
          label: 'Undo',
          onClick: () => {
            void undoAll(api, done, v.action).then((failed) => {
              if (failed > 0)
                showToast(`Couldn’t undo ${failed} ${failed === 1 ? 'item' : 'items'}. Try again`, {
                  tone: 'error',
                });
              void refreshStorage(qc, spaceId);
              void refreshItemLinks(
                qc,
                done.map((d) => d.item),
              );
            });
          },
        },
      });
      if (errors.length > 0)
        showToast(
          `${errors.length} ${errors.length === 1 ? 'item' : 'items'} not changed: ${storageErrorText(errors[0])}`,
          { tone: 'error' },
        );
    },
    onError: (_e, _v, ctx) => {
      ctx?.rollback();
      showUpdateFailed();
    },
    onSettled: (_r, _e, v) => {
      void refreshItemLinks(qc, v.items);
      return refreshStorage(qc, spaceId);
    },
  });
}

/** The link-list query key of an item (`GET /api/<items>/:id/links`, shared with the panels). */
export const itemLinksKey = (item: Pick<ItemRef, 'type' | 'id'>) =>
  [...entityKey(item.type, item.id), 'links'] as const;

/** Refetches the link chips of these items. */
export async function refreshItemLinks(qc: QueryClient, items: Pick<ItemRef, 'type' | 'id'>[]) {
  await Promise.all(items.map((i) => qc.invalidateQueries({ queryKey: itemLinksKey(i) })));
}

// ----------------------------------------------------------------------------------- folders

/** Create, rename, delete and move folders (RS-*); errors show the API's reason. */
export function useFolderActions(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = () => refreshStorage(qc, spaceId);
  const create = useMutation({
    mutationFn: (v: { parentId: string | null; title: string }) =>
      api.request('POST', '/api/folders', {
        body: { spaceId, title: v.title, ...(v.parentId ? { parentId: v.parentId } : {}) },
        schema: Folder,
      }),
    onError: (e) => showToast(storageErrorText(e), { tone: 'error' }),
    onSettled: refresh,
  });
  const rename = useMutation({
    mutationFn: (v: { id: string; title: string; baseVersion: number }) =>
      api.request('PATCH', `/api/folders/${v.id}`, {
        body: { baseVersion: v.baseVersion, title: v.title },
        schema: Folder,
      }),
    onError: (e) =>
      showToast(
        e instanceof ApiError && e.code === 'conflict'
          ? 'Someone renamed it meanwhile — your change was not applied'
          : storageErrorText(e),
        { tone: 'error' },
      ),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (v: { id: string; title: string }) => api.request('DELETE', `/api/folders/${v.id}`),
    onSuccess: (_r, v) =>
      showToast(`Moved “${v.title}” to Trash`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', `/api/folders/${v.id}/restore`, { body: {} })
              .catch(() => showUpdateFailed())
              .finally(() => void refresh());
          },
        },
      }),
    onError: (e) => showToast(storageErrorText(e), { tone: 'error' }),
    onSettled: refresh,
  });
  const move = useMutation({
    mutationFn: (v: {
      id: string;
      title: string;
      parentId: string | null;
      parentTitle: string;
      /** Where it was (its Undo). */
      fromParentId: string | null;
      fromPosition?: string;
    }) =>
      api.request('POST', `/api/folders/${v.id}/move`, {
        body: { parentId: v.parentId },
        schema: Folder,
      }),
    onSuccess: (_r, v) =>
      showToast(`Moved “${v.title}” to ${v.parentTitle}`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', `/api/folders/${v.id}/move`, {
                body: {
                  parentId: v.fromParentId,
                  ...(v.fromPosition ? { position: v.fromPosition } : {}),
                },
              })
              .catch((e: unknown) => showToast(storageErrorText(e), { tone: 'error' }))
              .finally(() => void refresh());
          },
        },
      }),
    onError: (e) => showToast(storageErrorText(e), { tone: 'error' }),
    onSettled: refresh,
  });
  return { create, rename, remove, move };
}

/** Dropping an item onto a folder (or the root): the move with Undo; errors name the reason. */
export function useDropItem(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { item: ItemRef; folderId: string | null; folderTitle: string }) =>
      moveItem(api, v.item, { folderId: v.folderId }),
    onSuccess: (_r, v) =>
      showToast(`Moved “${titleOf(v.item.title, v.item.type)}” to ${v.folderTitle}`, {
        open: folderPagePath(spaceId, v.folderId),
        action: {
          label: 'Undo',
          onClick: () => {
            moveItem(api, v.item, placeOf(v.item))
              .catch(() => showUpdateFailed())
              .finally(() => void refreshStorage(qc, spaceId));
          },
        },
      }),
    onError: (e) => showToast(storageErrorText(e), { tone: 'error' }),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

// ------------------------------------------------------------------------------------ archive

/** The place fields of an unarchive answer (`Unarchived<Kind>` in `@organizer/shared`). */
export interface UnarchiveResult {
  movedToInbox?: true;
  movedToRoot?: true;
}

/** The toast after an unarchive: where it went when its old place was gone (AR-*). */
export function unarchiveText(title: string, r: UnarchiveResult): string {
  if (r.movedToInbox) return `“${title}” restored to Inbox`;
  if (r.movedToRoot) return `“${title}” restored to Resources`;
  return `“${title}” unarchived`;
}

/** `POST /api/<kind>/:id/unarchive`. */
export function useUnarchive(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (e: Pick<ArchiveEntry, 'type' | 'id' | 'title'>) =>
      api.request<UnarchiveResult>('POST', `/api/${kindPlural[e.type]}/${e.id}/unarchive`),
    onSuccess: (r, e) => showToast(unarchiveText(titleOf(e.title, e.type), r)),
    onError: (err) =>
      showToast(
        err instanceof ApiError && err.status === 404
          ? 'It is no longer archived'
          : 'Couldn’t unarchive. Try again',
        { tone: 'error' },
      ),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

/**
 * Delete from the Archive (PA-20, decision 66): `DELETE /api/<kind>/:id` of an archived entry (ADR-021
 * allows trashing it; it stays archived, so a restore brings it back to the Archive). The toast's Undo
 * restores it (`POST …/restore`). Projects, areas and folders go at once like everywhere else (PA-13:
 * no confirmation yet, Undo instead).
 */
export function useTrashEntry(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = () => refreshStorage(qc, spaceId);
  return useMutation({
    mutationFn: (e: Pick<ArchiveEntry, 'type' | 'id' | 'title'>) =>
      api.request('DELETE', `/api/${kindPlural[e.type]}/${e.id}`),
    onSuccess: (_r, e) =>
      showToast(`Moved “${titleOf(e.title, e.type)}” to Trash`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', `/api/${kindPlural[e.type]}/${e.id}/restore`, { body: {} })
              .catch((err: unknown) =>
                err instanceof ApiError
                  ? showToast(storageErrorText(err), { tone: 'error' })
                  : showUpdateFailed(),
              )
              .finally(() => void refresh());
          },
        },
      }),
    onError: (err) => showToast(storageErrorText(err), { tone: 'error' }),
    onSettled: refresh,
  });
}

// -------------------------------------------------------------------------------------- trash

/** The 409 `parent_trashed` of a restore: the topmost trashed folder above the item, if known. */
export class ParentTrashed extends Error {
  constructor(readonly folderTitle: string | null) {
    super('parent_trashed');
  }
}

/** `POST /api/<kind>/:id/restore` (`toInbox`: items only, into the Inbox whatever the folder chain). */
export function useRestore(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      entry: Pick<TrashItem, 'type' | 'id' | 'title'>;
      toInbox?: boolean;
    }) => {
      try {
        await api.request('POST', `/api/${kindPlural[v.entry.type]}/${v.entry.id}/restore`, {
          body: v.toInbox ? { toInbox: true } : {},
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'parent_trashed') {
          const body = err.body as { folderTitle?: unknown } | null;
          throw new ParentTrashed(typeof body?.folderTitle === 'string' ? body.folderTitle : null);
        }
        throw err;
      }
    },
    onSuccess: (_r, v) =>
      showToast(
        v.toInbox
          ? `“${titleOf(v.entry.title, v.entry.type)}” restored to Inbox`
          : `“${titleOf(v.entry.title, v.entry.type)}” restored`,
      ),
    onError: (err) => {
      if (err instanceof ParentTrashed) return; // the screen asks what to do
      showToast(
        err instanceof ApiError && err.status === 404
          ? 'It is no longer in the trash'
          : 'Couldn’t restore. Try again',
        { tone: 'error' },
      );
    },
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

/** `DELETE /api/trash/<kind>/:id` (owner only, not undoable). */
export function useDeleteForever(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (e: Pick<TrashItem, 'type' | 'id' | 'title'>) =>
      api.request('DELETE', `/api/trash/${kindPlural[e.type]}/${e.id}`),
    onSuccess: (_r, e) => showToast(`“${titleOf(e.title, e.type)}” deleted forever`),
    onError: (err) =>
      showToast(
        err instanceof ApiError && err.code === 'not_in_trash'
          ? 'It is no longer in the trash'
          : err instanceof ApiError && err.status === 403
            ? 'Only owners can delete forever'
            : 'Couldn’t delete. Try again',
        { tone: 'error' },
      ),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

/** `POST /api/spaces/:id/trash/empty` (owner only). */
export function useEmptyTrash(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.request('POST', `/api/spaces/${spaceId}/trash/empty`, { schema: EmptyTrashResult }),
    onSuccess: (r) =>
      showToast(
        r.skipped.length > 0
          ? `Trash emptied — ${r.skipped.length} restored meanwhile ${r.skipped.length === 1 ? 'was' : 'were'} kept`
          : 'Trash emptied',
      ),
    onError: () => showToast('Couldn’t empty the trash. Try again', { tone: 'error' }),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

/** Whole days until `purgeAt` (never below 0). */
export function daysLeft(purgeAt: string, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(purgeAt) - now) / 86_400_000));
}

/**
 * Manual order on Resources (#31): reorders a folder (`POST /api/folders/:id/move`), an item
 * (`POST /api/<items>/:id/move`), or a link (`PATCH /api/links/:id`) by setting its fractional-index
 * `position`. Applied optimistically in the current folder's cached list; rolls back with a toast on error.
 */
export function useReorderResource(spaceId: string, folderId: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  const key = [...listKey(spaceId, 'resources'), folderId ?? 'root'] as const;
  return useMutation({
    mutationFn: async (
      v:
        | { kind: 'folder'; id: string; position: string }
        | { kind: 'item'; type: ItemRef['type']; id: string; position: string }
        | { kind: 'link'; linkId: string; position: string },
    ) => {
      if (v.kind === 'folder') {
        return api.request('POST', `/api/folders/${v.id}/move`, {
          body: { position: v.position },
          schema: Folder,
        });
      }
      if (v.kind === 'link') {
        return api.request('PATCH', `/api/links/${v.linkId}`, {
          body: { position: v.position },
        });
      }
      return api.request('POST', `/api/${itemPlural[v.type]}/${v.id}/move`, {
        body: { position: v.position },
      });
    },
    onMutate: (v) =>
      applyOptimistic(qc, [key], () =>
        updateListItems<ResourceEntry>(qc, key, (entries) => {
          const entryId = (e: ResourceEntry) => (e.entry === 'link' ? e.linkId : e.id);
          const targetId = v.kind === 'link' ? v.linkId : v.id;
          if (!entries.some((e) => entryId(e) === targetId)) return entries;
          const updated = entries.map((e) =>
            entryId(e) === targetId ? { ...e, position: v.position } : e,
          );
          const folders = updated
            .filter((e) => e.entry === 'folder')
            .sort((a, b) =>
              a.position !== b.position
                ? a.position < b.position
                  ? -1
                  : 1
                : a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0,
            );
          const rest = updated
            .filter((e) => e.entry !== 'folder')
            .sort((a, b) => {
              if (a.position !== b.position) return a.position < b.position ? -1 : 1;
              const ai = entryId(a);
              const bi = entryId(b);
              return ai < bi ? -1 : ai > bi ? 1 : 0;
            });
          return [...folders, ...rest];
        }),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export type { ResourceEntry, TypedItem };
