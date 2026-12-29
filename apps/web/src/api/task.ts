import {
  ApiError,
  ItemLinksResponse,
  Link,
  ResolveResult,
  RevisionsPage,
  Task,
  type AreaLinksResponse,
  type LinkedItem,
  type ProjectLinksResponse,
  type TaskListEntry,
  type TaskStatus,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { applyOptimistic, markPending, updateListItems } from '../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey, linksKey, listKey } from './keys.ts';
import type { ContainerKind } from './para.ts';

// The task card (plan section 5, step 4): the task, its links, create (quick add, global Add), row
// status, unlink from a project or area page.

export type Owner = { type: ContainerKind; id: string };

/** The id of the empty panel opened by the global Add → Task (no task exists yet). */
export const NEW_TASK = 'new';

/** A task title: required, at most 200 characters. */
export const TITLE_MAX = 200;

/** `GET /api/tasks/:id`. */
export function useTask(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey('task', id),
    enabled: id !== '' && id !== NEW_TASK,
    queryFn: () => api.request('GET', `/api/tasks/${id}`, { schema: Task }),
  });
}

export const taskLinksKey = (id: string) => [...entityKey('task', id), 'links'] as const;

/** `GET /api/tasks/:id/links`: the task's home and its project and area chips. */
export function useTaskLinks(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: taskLinksKey(id),
    enabled: enabled && id !== '' && id !== NEW_TASK,
    queryFn: () => api.request('GET', `/api/tasks/${id}/links`, { schema: ItemLinksResponse }),
  });
}

function resolveQuery(api: ReturnType<typeof useApi>, id: string, enabled: boolean) {
  return {
    queryKey: ['resolve', id],
    enabled,
    queryFn: async () => {
      const r = await api.request('POST', '/api/items/resolve', {
        body: { ids: [id] },
        schema: ResolveResult,
      });
      return r.items[0] ?? { id, status: 'purged' as const };
    },
  };
}

/** Why a task cannot be shown (ON-05): `POST /api/items/resolve` after a 404. */
export function useResolveItem(id: string, enabled: boolean) {
  const api = useApi();
  return useQuery({ ...resolveQuery(api, id, enabled), select: (e) => e.status });
}

/** The space of an item that cannot be shown (known for `ok`, `archived`, `trashed`), else null. */
export function useResolvedSpace(id: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    ...resolveQuery(api, id, enabled),
    select: (e) => ('spaceId' in e ? e.spaceId : null),
  });
}

export const isNotFound = (err: unknown) =>
  err instanceof ApiError && (err.status === 404 || err.status === 400);

/** Every query showing a task: the lists, the project and area pages, the task itself. */
export async function refreshTask(qc: QueryClient, spaceId: string, id: string): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'tasks') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'counts') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'agenda') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'calendar') }),
    qc.invalidateQueries({
      predicate: (q) =>
        (q.queryKey[0] === 'project' || q.queryKey[0] === 'area') &&
        q.queryKey[2] === 'links' &&
        q.queryKey[3] === spaceId,
    }),
    qc.invalidateQueries({ queryKey: entityKey('task', id) }),
  ]);
}

type LinksData = ProjectLinksResponse | AreaLinksResponse;

/** Rewrites the linked items of every cached project/area page of the space. */
export function updateLinkedItems(
  qc: QueryClient,
  spaceId: string,
  update: (items: LinkedItem[], owner: Owner) => LinkedItem[],
) {
  for (const q of qc.getQueryCache().findAll({
    predicate: (q) =>
      (q.queryKey[0] === 'project' || q.queryKey[0] === 'area') &&
      q.queryKey[2] === 'links' &&
      q.queryKey[3] === spaceId,
  })) {
    const owner = { type: q.queryKey[0] as ContainerKind, id: q.queryKey[1] as string };
    qc.setQueryData<LinksData>(q.queryKey, (old) =>
      old ? { ...old, items: update(old.items, owner) } : old,
    );
  }
}

/** The project/area page link lists of a space (`linksKey`). */
export const pageLinksFilter = (spaceId: string) => ({
  predicate: (q: { queryKey: readonly unknown[] }) =>
    (q.queryKey[0] === 'project' || q.queryKey[0] === 'area') &&
    q.queryKey[2] === 'links' &&
    q.queryKey[3] === spaceId,
});

const linkPrefixes = (spaceId: string) => [
  listKey(spaceId, 'tasks'),
  ['project'],
  ['area'],
  ['task'],
];

export interface CreateTaskInput {
  title: string;
  /** Project/area page: stored in Resources and linked (`linkTo`). */
  linkTo?: Owner[];
  /** `inbox`: the Inbox capture (ADR-037); absent: Tasks. */
  home?: 'inbox';
  /** Tasks with the Today filter: due today. */
  dueDate?: string;
}

let tempCounter = 0;

/**
 * `POST /api/tasks`, inserted at once (optimistic) at the top of the cached Tasks lists and, with
 * `linkTo`, of those pages' linked tasks; an error rolls back with the toast.
 */
export function useCreateTask(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: CreateTaskInput) =>
      api.request('POST', '/api/tasks', {
        body: {
          spaceId,
          title: v.title,
          ...(v.home ? { home: v.home } : {}),
          ...(v.linkTo && v.linkTo.length > 0 ? { linkTo: v.linkTo } : {}),
          ...(v.dueDate ? { dueDate: v.dueDate } : {}),
        },
        schema: Task,
      }),
    onMutate: (v) => {
      tempCounter += 1;
      const tempId = `00000000-0000-4000-8000-${String(tempCounter).padStart(12, '9')}`;
      const now = new Date().toISOString();
      const temp: TaskListEntry = {
        id: tempId,
        title: v.title,
        description: '',
        links: [],
        status: 'todo',
        done: false,
        completedAt: null,
        dueDate: v.dueDate ?? null,
        home: v.home ?? 'tasks',
        folderId: null,
        homePath: [],
        assignee: null,
        repeatRule: null,
        repeatMode: 'by_schedule',
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      return applyOptimistic(qc, linkPrefixes(spaceId), () => {
        updateListItems<TaskListEntry>(qc, listKey(spaceId, 'tasks'), (items) => [temp, ...items]);
        for (const owner of v.linkTo ?? [])
          qc.setQueryData<LinksData>(linksKey(owner.type, owner.id, spaceId), (old) =>
            old
              ? {
                  ...old,
                  items: [
                    ...old.items,
                    {
                      linkId: tempId,
                      position: '~',
                      id: tempId,
                      title: v.title,
                      type: 'task',
                      status: 'todo',
                      version: 1,
                    },
                  ],
                }
              : old,
          );
      });
    },
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSuccess: (task) => qc.setQueryData(entityKey('task', task.id), task),
    onSettled: (task) => refreshTask(qc, spaceId, task?.id ?? ''),
  });
}

/**
 * Status from a row menu (To do / In progress; Done is the checkbox): `PATCH { baseVersion, status }`,
 * shown at once in the lists and pages, rolled back with the toast.
 */
export function useSetTaskStatus(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; version: number; status: TaskStatus }) =>
      api.request('PATCH', `/api/tasks/${v.id}`, {
        body: { baseVersion: v.version, status: v.status },
        schema: Task,
      }),
    onMutate: async (v) => {
      const unmark = markPending('task', v.id);
      const rollback = await applyOptimistic(qc, linkPrefixes(spaceId), () => {
        updateListItems<TaskListEntry>(qc, listKey(spaceId, 'tasks'), (items) =>
          items.map((i) =>
            i.id === v.id ? { ...i, status: v.status, done: v.status === 'done' } : i,
          ),
        );
        updateLinkedItems(qc, spaceId, (items) =>
          items.map((i) => (i.id === v.id ? { ...i, status: v.status } : i)),
        );
      });
      return { rollback, unmark };
    },
    onError: (_e, _v, ctx) => {
      ctx?.rollback();
      showUpdateFailed();
    },
    onSuccess: (task) => qc.setQueryData(entityKey('task', task.id), task),
    onSettled: async (_t, _e, v, ctx) => {
      await refreshTask(qc, spaceId, v.id);
      ctx?.unmark();
    },
  });
}

const ownerNoun = { project: 'project', area: 'area' } as const;

/**
 * "Remove from project/area" on a page: `DELETE /api/links/:id`, hidden at once; Undo links it again
 * at its old position (`POST /api/links`; the DELETE answer has no log id for the link-log undo).
 */
export function useUnlinkTask(spaceId: string, owner: Owner) {
  const api = useApi();
  const qc = useQueryClient();
  const key = linksKey(owner.type, owner.id, spaceId);
  return useMutation({
    mutationFn: (item: LinkedItem) => api.request('DELETE', `/api/links/${item.linkId}`),
    onMutate: (item) =>
      applyOptimistic(qc, [key], () =>
        qc.setQueryData<LinksData>(key, (old) =>
          old ? { ...old, items: old.items.filter((i) => i.linkId !== item.linkId) } : old,
        ),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSuccess: (_r, item) => {
      showToast(`Removed from ${ownerNoun[owner.type]}`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', '/api/links', {
                body: {
                  from: owner,
                  to: { type: 'task', id: item.id },
                  position: item.position,
                },
                schema: Link,
              })
              .catch(() => showUpdateFailed())
              .finally(() => void refreshTask(qc, spaceId, item.id));
          },
        },
      });
    },
    onSettled: (_r, _e, item) => refreshTask(qc, spaceId, item.id),
  });
}

/**
 * The link editor: link (`POST /api/links`) or unlink (`DELETE /api/links/:id`) one project or area,
 * applied at once to the item's chips and rolled back with the toast.
 */
export function useToggleItemLink(
  spaceId: string,
  kind: 'task' | 'event' | 'document' | 'inbox',
  itemId: string,
) {
  const api = useApi();
  const qc = useQueryClient();
  const key = [...entityKey(kind, itemId), 'links'] as const;
  return useMutation({
    mutationFn: async (v: { owner: Owner; title: string; linkId: string | null }) => {
      if (v.linkId) {
        await api.request('DELETE', `/api/links/${v.linkId}`);
        return null;
      }
      return api.request('POST', '/api/links', {
        body: { from: v.owner, to: { type: kind, id: itemId } },
        schema: Link,
      });
    },
    onMutate: (v) =>
      applyOptimistic(qc, [key], () =>
        qc.setQueryData<ItemLinksResponse>(key, (old) => {
          if (!old) return old;
          const list = v.owner.type === 'project' ? 'projects' : 'areas';
          if (v.linkId) return { ...old, [list]: old[list].filter((l) => l.linkId !== v.linkId) };
          const entry = {
            linkId: `pending-${v.owner.id}`,
            position: '~',
            id: v.owner.id,
            title: v.title,
            archived: false,
            ...(v.owner.type === 'project'
              ? { type: 'project' as const, status: 'active' as const }
              : { type: 'area' as const }),
          };
          return { ...old, [list]: [...old[list], entry] };
        }),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: key }),
        kind === 'task'
          ? refreshTask(qc, spaceId, itemId)
          : Promise.all([
              qc.invalidateQueries(pageLinksFilter(spaceId)),
              ...(kind === 'event'
                ? [qc.invalidateQueries({ queryKey: listKey(spaceId, 'agenda') })]
                : []),
            ]),
      ]),
  });
}

/** The task panel's link editor (`useToggleItemLink` for a task). */
export function useToggleTaskLink(spaceId: string, taskId: string) {
  return useToggleItemLink(spaceId, 'task', taskId);
}

export const taskRevisionsKey = (id: string) => [...entityKey('task', id), 'revisions'] as const;

/**
 * One page of `GET /api/tasks/:id/revisions` with only the revisions of this kind (capture-classify.md
 * 7: an item's list has every kind it had; other kinds are not shown, previewed or restored here yet,
 * PR 13). A page left empty by the filter is followed by the next one, so the list never stops early;
 * a short page keeps its `nextCursor` ("Load more").
 */
async function ownKindPage(
  get: (cursor: string | null) => Promise<RevisionsPage>,
  cursor: string | null,
): Promise<RevisionsPage> {
  for (;;) {
    const page = await get(cursor);
    const items = page.items.filter((r) => r.entityKind === 'task');
    if (items.length > 0 || page.nextCursor === null) return { items, nextCursor: page.nextCursor };
    cursor = page.nextCursor;
  }
}

/** `GET /api/tasks/:id/revisions`, newest first, 100 per page ("Load more"). */
export function useTaskRevisions(id: string, enabled: boolean) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: taskRevisionsKey(id),
    enabled: enabled && id !== '' && id !== NEW_TASK,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      ownKindPage(
        (c) =>
          api.request(
            'GET',
            `/api/tasks/${id}/revisions${c ? `?cursor=${encodeURIComponent(c)}` : ''}`,
            { schema: RevisionsPage },
          ),
        pageParam,
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}
