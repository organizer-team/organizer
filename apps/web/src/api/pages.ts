import {
  Area,
  CalendarEvent,
  DocumentMeta,
  Link,
  Project,
  Task,
  type AreaLinksResponse,
  type LinkedItem,
  type ProjectLinksResponse,
  type ResourceEntry,
} from '@organizer/shared';
import { useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { applyOptimistic } from '../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { nextHourRange } from '../lib/time.ts';
import { useApi } from './context.tsx';
import { entityKey, entityMutationKey, linksKey, listKey } from './keys.ts';
import type { ContainerKind } from './para.ts';

// Project page (decision 3) and area page (decision 2): the object, its links, quick add, link,
// complete / reopen, manual order of linked tasks.

const plural = { project: 'projects', area: 'areas' } as const;

export function useProject(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey('project', id),
    enabled: id !== '',
    queryFn: () => api.request('GET', `/api/projects/${id}`, { schema: Project }),
  });
}

export function useArea(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey('area', id),
    enabled: id !== '',
    queryFn: () => api.request('GET', `/api/areas/${id}`, { schema: Area }),
  });
}

function useRefresh(spaceId: string, kind: ContainerKind, id: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: entityKey(kind, id) }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'tasks') }),
    ]);
}

/** `POST /api/projects/:id/complete|reopen { baseVersion }`. */
export function useProjectStatus(spaceId: string, id: string) {
  const api = useApi();
  const refresh = useRefresh(spaceId, 'project', id);
  return useMutation({
    mutationKey: entityMutationKey('project', id),
    mutationFn: (v: { action: 'complete' | 'reopen'; baseVersion: number }) =>
      api.request('POST', `/api/projects/${id}/${v.action}`, {
        body: { baseVersion: v.baseVersion },
        schema: Project,
      }),
    onError: () => showUpdateFailed(),
    onSettled: refresh,
  });
}

export type QuickAddKind = 'task' | 'document' | 'event';

/**
 * Quick add on a project or area page: the new item is stored in Resources and linked to the page's
 * object (`linkTo`, b.6). Events are created from the event panel instead (Add event opens it with
 * the next full hour, one hour long); `event` here starts at the next full hour in the device zone.
 */
export function useQuickAdd(spaceId: string, owner: { type: ContainerKind; id: string }) {
  const api = useApi();
  const refresh = useRefresh(spaceId, owner.type, owner.id);
  return useMutation({
    mutationFn: async (v: {
      kind: QuickAddKind;
      title: string;
      today: string;
      timezone: string;
    }) => {
      const base = { spaceId, title: v.title, linkTo: [owner] };
      if (v.kind === 'task') return api.request('POST', '/api/tasks', { body: base, schema: Task });
      if (v.kind === 'document')
        return api.request('POST', '/api/documents', { body: base, schema: DocumentMeta });
      // the next full hour on the device clock, one hour long
      const range = nextHourRange(new Date(), v.timezone, v.today);
      return api.request('POST', '/api/events', {
        body: {
          ...base,
          timezone: v.timezone,
          startLocal: range.start,
          endLocal: range.end,
        },
        schema: CalendarEvent,
      });
    },
    onError: () => showUpdateFailed(),
    onSettled: refresh,
  });
}

/** `POST /api/links` project → area (from either page). */
export function useLinkProjectArea(spaceId: string, page: { type: ContainerKind; id: string }) {
  const api = useApi();
  const refresh = useRefresh(spaceId, page.type, page.id);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { projectId: string; areaId: string }) =>
      api.request('POST', '/api/links', {
        body: { from: { type: 'project', id: v.projectId }, to: { type: 'area', id: v.areaId } },
        schema: Link,
      }),
    onError: () => showUpdateFailed(),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: [...entityKey(page.type, page.id), 'links'] });
      await refresh();
    },
  });
}

/** Links an existing item (document, task, event) to the page's project or area (`POST /api/links`). */
export function useLinkItem(spaceId: string, page: { type: ContainerKind; id: string }) {
  const api = useApi();
  const refresh = useRefresh(spaceId, page.type, page.id);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { type: 'document' | 'task' | 'event'; id: string }) =>
      api.request('POST', '/api/links', {
        body: { from: { type: page.type, id: page.id }, to: { type: v.type, id: v.id } },
        schema: Link,
      }),
    onError: () => showUpdateFailed(),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: [...entityKey(page.type, page.id), 'links'] });
      await refresh();
    },
  });
}

type LinksData = ProjectLinksResponse | AreaLinksResponse;

/**
 * Unlinks any linked item (task, document, event, inbox) from a project or area page:
 * `DELETE /api/links/:id`, hidden at once; Undo links it again at its old position.
 */
export function useUnlinkItem(spaceId: string, owner: { type: ContainerKind; id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const key = linksKey(owner.type, owner.id, spaceId);
  const refresh = useRefresh(spaceId, owner.type, owner.id);
  const noun = owner.type === 'project' ? 'project' : 'area';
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
      showToast(`Removed from ${noun}`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', '/api/links', {
                body: {
                  from: owner,
                  to: { type: item.type, id: item.id },
                  position: item.position,
                },
                schema: Link,
              })
              .catch(() => showUpdateFailed())
              .finally(() => {
                void qc.invalidateQueries({ queryKey: key });
                void qc.invalidateQueries({
                  queryKey: [...entityKey(item.type, item.id), 'links'],
                });
                void refresh();
              });
          },
        },
      });
    },
    onSettled: (_r, _e, item) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: key }),
        qc.invalidateQueries({ queryKey: [...entityKey(item.type, item.id), 'links'] }),
        refresh(),
      ]),
  });
}

/**
 * Unlinks a project–area link from either page: `DELETE /api/links/:id`, hidden at once;
 * Undo restores the link.
 */
export function useUnlinkProjectArea(spaceId: string, page: { type: ContainerKind; id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const key = linksKey(page.type, page.id, spaceId);
  const refresh = useRefresh(spaceId, page.type, page.id);
  const noun = page.type === 'project' ? 'project' : 'area';
  return useMutation({
    mutationFn: (v: { linkId: string; projectId: string; areaId: string }) =>
      api.request('DELETE', `/api/links/${v.linkId}`),
    onMutate: (v) =>
      applyOptimistic(qc, [key], () =>
        qc.setQueryData<LinksData>(key, (old) => {
          if (!old) return old;
          if ('areas' in old) {
            return { ...old, areas: old.areas.filter((a) => a.linkId !== v.linkId) };
          }
          return { ...old, projects: old.projects.filter((p) => p.linkId !== v.linkId) };
        }),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSuccess: (_r, v) => {
      showToast(`Removed from ${noun}`, {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('POST', '/api/links', {
                body: {
                  from: { type: 'project', id: v.projectId },
                  to: { type: 'area', id: v.areaId },
                },
                schema: Link,
              })
              .catch(() => showUpdateFailed())
              .finally(() => {
                void qc.invalidateQueries({ queryKey: key });
                void refresh();
              });
          },
        },
      });
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: key }), refresh()]),
  });
}

/**
 * Unlinks a linked document row on the Resources page: `DELETE /api/links/:id`, hidden at once;
 * Undo restores the folder link.
 */
export function useUnlinkResource(spaceId: string, folderId: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  const key = [...listKey(spaceId, 'resources'), folderId ?? 'root'] as const;
  return useMutation({
    mutationFn: (entry: Extract<ResourceEntry, { entry: 'link' }>) =>
      api.request('DELETE', `/api/links/${entry.linkId}`),
    onMutate: (entry) =>
      applyOptimistic(qc, [key], () =>
        qc.setQueryData<InfiniteData<{ items: ResourceEntry[]; nextCursor: string | null }>>(
          key,
          (old) =>
            old
              ? {
                  ...old,
                  pages: old.pages.map((p) => ({
                    ...p,
                    items: p.items.filter(
                      (i) => !(i.entry === 'link' && i.linkId === entry.linkId),
                    ),
                  })),
                }
              : old,
        ),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSuccess: (_r, entry) => {
      showToast('Unlinked', {
        action: folderId
          ? {
              label: 'Undo',
              onClick: () => {
                api
                  .request('POST', '/api/links', {
                    body: {
                      from: { type: 'folder', id: folderId },
                      to: { type: entry.item.type, id: entry.item.id },
                      position: entry.position,
                    },
                    schema: Link,
                  })
                  .catch(() => showUpdateFailed())
                  .finally(() => void qc.invalidateQueries({ queryKey: key }));
              },
            }
          : undefined,
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}

/**
 * Manual order of linked tasks: `PATCH /api/links/:id { position }` (last write wins), applied at
 * once; an error rolls back with the toast.
 */
export function useReorderLink(spaceId: string, owner: { type: ContainerKind; id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const key = linksKey(owner.type, owner.id, spaceId);
  return useMutation({
    mutationFn: (v: { linkId: string; position: string }) =>
      api.request('PATCH', `/api/links/${v.linkId}`, {
        body: { position: v.position },
        schema: Link,
      }),
    onMutate: (v) =>
      applyOptimistic(qc, [key], () =>
        qc.setQueryData<LinksData>(key, (old) =>
          old
            ? {
                ...old,
                items: old.items
                  .map((i) => (i.linkId === v.linkId ? { ...i, position: v.position } : i))
                  .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0)),
              }
            : old,
        ),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export { plural as containerPlural };
