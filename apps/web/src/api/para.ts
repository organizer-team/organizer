import {
  ApiError,
  Area,
  AreaLinksResponse,
  AreasPage,
  ArchiveAreaResult,
  ArchivePreview,
  ArchiveProjectResult,
  LinkBatchResponse,
  CountsResponse,
  MembersResponse,
  Project,
  ProjectLinksResponse,
  ProjectsPage,
  type AreaListEntry,
  type LinkedItemsAction,
  type ProjectListEntry,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { deviceTimeZone } from '../lib/dates.ts';
import { applyOptimistic, removeFromLists, updateListItems, type Page } from '../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey, entityMutationKey, linksKey, listKey } from './keys.ts';

// Projects and areas (PA-17, PA-18, decisions 1, 2, 4, 6): lists, create/edit, move, archive, delete.

export type ContainerKind = 'project' | 'area';
const plural = { project: 'projects', area: 'areas' } as const;
const label = { project: 'Project', area: 'Area' } as const;

export type ProjectSort = 'manual' | 'deadline' | 'title' | 'updated' | 'created';
export type AreaSort = 'manual' | 'title' | 'updated' | 'created';
export const PAGE_LIMIT = 100;

export interface ListParams {
  status?: 'active' | 'completed';
  sort: string;
  order: 'asc' | 'desc';
}

function listPath(spaceId: string, kind: ContainerKind, p: ListParams, cursor: string | null) {
  const q = new URLSearchParams();
  if (p.status) q.set('status', p.status);
  q.set('sort', p.sort);
  q.set('order', p.order);
  q.set('include', 'openTasks');
  q.set('tz', deviceTimeZone());
  q.set('limit', String(PAGE_LIMIT));
  if (cursor) q.set('cursor', cursor);
  return `/api/spaces/${spaceId}/${plural[kind]}?${q.toString()}`;
}

/** A Projects list (Active with sort/order, or Completed), cursor pages of 100. */
export function useProjectsList(spaceId: string, params: ListParams, enabled = true) {
  const api = useApi();
  return useInfiniteQuery({
    enabled,
    queryKey: [...listKey(spaceId, 'projects'), params],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', listPath(spaceId, 'project', params, pageParam), {
        schema: ProjectsPage,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** The Areas list, cursor pages of 100. */
export function useAreasList(spaceId: string, params: ListParams, enabled = true) {
  const api = useApi();
  return useInfiniteQuery({
    enabled,
    queryKey: [...listKey(spaceId, 'areas'), params],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', listPath(spaceId, 'area', params, pageParam), { schema: AreasPage }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** All loaded items of a cursor list. */
export function itemsOf<T>(data: InfiniteData<Page<T>> | undefined): T[] {
  return data?.pages.flatMap((p) => p.items) ?? [];
}

/** `GET /api/spaces/:id/counts`: the sidebar's counts (Inbox, active projects and areas, open tasks). */
export function useCounts(spaceId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    enabled: enabled && spaceId !== '',
    queryKey: listKey(spaceId, 'counts'),
    // `tz` adds the Tasks chip counts (tasksOverdue, tasksToday) to the same request
    queryFn: () =>
      api.request(
        'GET',
        `/api/spaces/${spaceId}/counts?tz=${encodeURIComponent(deviceTimeZone())}`,
        { schema: CountsResponse },
      ),
  });
}

/** The current members (names for the conflict toast). */
export function useMembers(spaceId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    enabled,
    queryKey: listKey(spaceId, 'members'),
    queryFn: () =>
      api.request('GET', `/api/spaces/${spaceId}/members`, { schema: MembersResponse }),
    select: (r) => r.members,
  });
}

export interface ContainerFields {
  title: string;
  description: string;
  deadline?: string | null;
  areaIds?: string[];
}

/** `POST /api/projects|areas`; the lists are refetched. */
export function useCreateContainer(spaceId: string, kind: ContainerKind) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (f: ContainerFields) =>
      kind === 'project'
        ? api.request('POST', '/api/projects', {
            body: {
              spaceId,
              title: f.title,
              description: f.description,
              deadline: f.deadline ?? null,
              ...(f.areaIds && f.areaIds.length > 0 ? { areaIds: f.areaIds } : {}),
            },
            schema: Project,
          })
        : api.request('POST', '/api/areas', {
            body: { spaceId, title: f.title, description: f.description },
            schema: Area,
          }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
        qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
      ]),
  });
}

/** `GET /api/projects/:id/links` (the linked areas with their link ids, for the edit dialog). */
export function useProjectLinks(spaceId: string, projectId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: linksKey('project', projectId ?? '', spaceId),
    enabled: projectId !== null,
    queryFn: () =>
      api.request('GET', `/api/projects/${projectId}/links`, { schema: ProjectLinksResponse }),
  });
}

/** `GET /api/areas/:id/links`. */
export function useAreaLinks(spaceId: string, areaId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: linksKey('area', areaId ?? '', spaceId),
    enabled: areaId !== null,
    queryFn: () => api.request('GET', `/api/areas/${areaId}/links`, { schema: AreaLinksResponse }),
  });
}

/** A 409 `conflict` answer of a PATCH: the current object and the fields changed on both sides. */
export interface Conflict<T> {
  current: T;
  conflictingFields: string[];
}

export function conflictOf<T>(
  err: unknown,
  schema: { parse: (v: unknown) => T },
): Conflict<T> | null {
  if (!(err instanceof ApiError) || err.status !== 409 || err.code !== 'conflict') return null;
  const body = err.body as { current?: unknown; conflictingFields?: unknown } | null;
  try {
    return {
      current: schema.parse(body?.current),
      conflictingFields: Array.isArray(body?.conflictingFields)
        ? (body.conflictingFields as string[])
        : [],
    };
  } catch {
    return null;
  }
}

/**
 * The fields were saved (`saved`: the new object, null when only links were sent) but some area link
 * changes failed; the dialog takes the new version and reports the links separately.
 */
export class LinkUpdateError extends Error {
  readonly saved: Project | Area | null;
  constructor(saved: Project | Area | null) {
    super('link_failed');
    this.name = 'LinkUpdateError';
    this.saved = saved;
  }
}

export interface UpdateInput {
  baseVersion: number;
  /** Only the changed fields (others merge on the server). */
  changes: Partial<Pick<ContainerFields, 'title' | 'description' | 'deadline'>>;
  /** Projects: link adds and removes (link ids) of areas. */
  addAreaIds?: string[];
  removeLinkIds?: string[];
}

/**
 * Edit: `PATCH /api/projects|areas/:id` with `baseVersion` (only when a field changed), then the area
 * links through `POST /api/links/batch`. A 409 conflict is thrown to the dialog (see `conflictOf`).
 */
export function useUpdateContainer(spaceId: string, kind: ContainerKind, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const schema = kind === 'project' ? Project : Area;
  const store = (result: Project | Area) => {
    qc.setQueryData(entityKey(kind, id), result);
    updateListItems<ProjectListEntry | AreaListEntry>(qc, listKey(spaceId, plural[kind]), (items) =>
      items.map((i) => (i.id === id ? { ...i, ...result } : i)),
    );
  };
  return useMutation({
    mutationKey: entityMutationKey(kind, id),
    mutationFn: async (input: UpdateInput) => {
      let result: Project | Area | null = null;
      if (Object.keys(input.changes).length > 0)
        result = await api.request('PATCH', `/api/${plural[kind]}/${id}`, {
          body: { baseVersion: input.baseVersion, ...input.changes },
          schema,
        });
      const add = (input.addAreaIds ?? []).map((areaId) => ({
        from: { type: 'project' as const, id },
        to: { type: 'area' as const, id: areaId },
      }));
      const remove = input.removeLinkIds ?? [];
      if (add.length > 0 || remove.length > 0) {
        let failed = false;
        try {
          const r = await api.request('POST', '/api/links/batch', {
            body: { add, remove },
            schema: LinkBatchResponse,
          });
          failed = r.results.some((x) => 'error' in x);
        } catch {
          failed = true;
        }
        if (failed) {
          if (result) store(result);
          throw new LinkUpdateError(result);
        }
      }
      return result;
    },
    onSuccess: (result) => {
      if (result) store(result);
    },
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
        qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
        qc.invalidateQueries({ queryKey: entityKey(kind, id) }),
      ]),
  });
}

/** Update project ↔ area links for a project or area via `POST /api/links/batch`. */
export function useUpdateContainerLinks(spaceId: string, kind: ContainerKind, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { addIds: string[]; removeLinkIds: string[] }) => {
      const add = input.addIds.map((targetId) =>
        kind === 'project'
          ? { from: { type: 'project' as const, id }, to: { type: 'area' as const, id: targetId } }
          : { from: { type: 'project' as const, id: targetId }, to: { type: 'area' as const, id } },
      );
      const remove = input.removeLinkIds;
      if (add.length === 0 && remove.length === 0) return;
      const r = await api.request('POST', '/api/links/batch', {
        body: { add, remove },
        schema: LinkBatchResponse,
      });
      if (r.results.some((x) => 'error' in x)) throw new LinkUpdateError(null);
    },
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
        qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
        qc.invalidateQueries({ queryKey: linksKey(kind, id, spaceId) }),
      ]),
  });
}

/**
 * Manual order: `POST /api/projects|areas/:id/move { position }`, applied at once (`reorder` gives the
 * new order of the cached Active lists); an error rolls back and shows the toast.
 */
export function useMoveContainer(spaceId: string, kind: ContainerKind) {
  const api = useApi();
  const qc = useQueryClient();
  const prefix = listKey(spaceId, plural[kind]);
  return useMutation({
    mutationFn: (v: { id: string; position: string; column?: 0 | 1 }) =>
      api.request('POST', `/api/${plural[kind]}/${v.id}/move`, {
        body:
          v.column === undefined
            ? { position: v.position }
            : { position: v.position, column: v.column },
        schema: kind === 'project' ? Project : Area,
      }),
    onMutate: (v) =>
      applyOptimistic(qc, [prefix], () =>
        qc
          .getQueriesData({ queryKey: prefix })
          .filter(([key]) => {
            const p = key[3] as ListParams | undefined;
            return p?.sort === 'manual' && p.status !== 'completed';
          })
          .forEach(([key]) =>
            // the manual order is (column, position, id), 0011
            updateListItems<{ id: string; position: string; column: number }>(qc, key, (items) => {
              if (!items.some((i) => i.id === v.id)) return items;
              const sortKey = (i: { id: string; position: string; column: number }) =>
                [i.column, i.position, i.id] as const;
              return items
                .map((i) =>
                  i.id === v.id ? { ...i, position: v.position, column: v.column ?? i.column } : i,
                )
                .sort((x, y) => {
                  const [a, b] = [sortKey(x), sortKey(y)];
                  if (a[0] !== b[0]) return a[0] - b[0];
                  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
                  return a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
                });
            }),
          ),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: prefix }),
  });
}

/** `GET /api/projects|areas/:id/archive-preview`. */
export function useArchivePreview(kind: ContainerKind, id: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...entityKey(kind, id ?? ''), 'archive-preview'],
    enabled: id !== null,
    staleTime: 0,
    queryFn: () =>
      api.request('GET', `/api/${plural[kind]}/${id}/archive-preview`, { schema: ArchivePreview }),
  });
}

function useRemoveFlow(spaceId: string, kind: ContainerKind) {
  const qc = useQueryClient();
  const prefixes = [listKey(spaceId, 'projects'), listKey(spaceId, 'areas')];
  return {
    hide: (id: string) =>
      applyOptimistic(qc, prefixes, () => removeFromLists(qc, listKey(spaceId, plural[kind]), id)),
    refresh: () => Promise.all(prefixes.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  };
}

/**
 * Archive (`POST …/archive { baseVersion, linkedItems }`): hidden from the list at once; the toast has
 * "Undo" (`POST …/unarchive`) for 5 s; an error rolls back.
 */
export function useArchiveContainer(spaceId: string, kind: ContainerKind) {
  const api = useApi();
  const flow = useRemoveFlow(spaceId, kind);
  return useMutation({
    mutationFn: (v: { id: string; baseVersion: number; linkedItems: LinkedItemsAction }) =>
      api.request('POST', `/api/${plural[kind]}/${v.id}/archive`, {
        body: { baseVersion: v.baseVersion, linkedItems: v.linkedItems },
        schema: kind === 'project' ? ArchiveProjectResult : ArchiveAreaResult,
      }),
    onMutate: (v) => flow.hide(v.id),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSuccess: (_r, v) => {
      showToast(`${label[kind]} archived`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', `/api/${plural[kind]}/${v.id}/unarchive`, {
                schema: kind === 'project' ? Project : Area,
              })
              .catch(() => showUpdateFailed())
              .finally(() => void flow.refresh());
          },
        },
      });
    },
    onSettled: () => flow.refresh(),
  });
}

/** Delete (`DELETE`, to the Trash): hidden at once; "Undo" (`POST …/restore`) for 5 s. */
export function useDeleteContainer(spaceId: string, kind: ContainerKind) {
  const api = useApi();
  const flow = useRemoveFlow(spaceId, kind);
  return useMutation({
    mutationFn: (id: string) => api.request('DELETE', `/api/${plural[kind]}/${id}`),
    onMutate: (id) => flow.hide(id),
    onError: (_e, _id, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSuccess: (_r, id) => {
      showToast(`${label[kind]} moved to Trash`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', `/api/${plural[kind]}/${id}/restore`, {
                body: {},
                schema: kind === 'project' ? Project : Area,
              })
              .catch(() => showUpdateFailed())
              .finally(() => void flow.refresh());
          },
        },
      });
    },
    onSettled: () => flow.refresh(),
  });
}
