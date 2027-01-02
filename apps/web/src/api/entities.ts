import type {
  CreateEntityBody,
  EntityVersionBody,
  MoveEntityBody,
  PatchEntityBody,
  QueryParams,
  RegistryEntity,
  ResolveItemsBody,
  RestoreRevisionBody,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useApi } from './context.tsx';
import {
  activityKey,
  agendaKey,
  archiveKey,
  calendarRangeKey,
  entitiesKey,
  entityKey,
  entityMutationKey,
  entityRevisionContentKey,
  entityRevisionsKey,
  searchKey,
  taskInstancesKey,
  trashKey,
} from './keys.ts';

function invalidateEntityLists(qc: QueryClient, spaceId: string) {
  void qc.invalidateQueries({ queryKey: entitiesKey(spaceId) });
  void qc.invalidateQueries({ queryKey: archiveKey(spaceId) });
  void qc.invalidateQueries({ queryKey: trashKey(spaceId) });
  void qc.invalidateQueries({ queryKey: agendaKey(spaceId) });
  void qc.invalidateQueries({ queryKey: calendarRangeKey(spaceId) });
  void qc.invalidateQueries({ queryKey: taskInstancesKey(spaceId) });
  void qc.invalidateQueries({ queryKey: activityKey(spaceId) });
  void qc.invalidateQueries({ queryKey: searchKey() });
}

/** `GET /api/spaces/:spaceId/entities` (cursor-paginated). */
export function useEntities(
  spaceId: string,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: entitiesKey(spaceId, query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listEntities(spaceId, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `GET /api/entities/:id`. */
export function useEntity(id: string | undefined, options?: { enabled?: boolean }) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey(id ?? ''),
    queryFn: () => api.getEntity(id!),
    enabled: (options?.enabled ?? true) && Boolean(id),
  });
}

/** `POST /api/spaces/:spaceId/entities`. */
export function useCreateEntity(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateEntityBody) => api.createEntity(spaceId, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `PATCH /api/entities/:id`. */
export function useUpdateEntity(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: (body: PatchEntityBody) => api.patchEntity(id, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `POST /api/entities/:id/move`. */
export function useMoveEntity(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: (body: MoveEntityBody) => api.moveEntity(id, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `POST /api/entities/:id/archive`. */
export function useArchiveEntity(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: (body: EntityVersionBody) => api.archiveEntity(id, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `POST /api/entities/:id/unarchive`. */
export function useUnarchiveEntity(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: (body: EntityVersionBody) => api.unarchiveEntity(id, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `POST /api/entities/:id/delete` (soft delete to Trash). */
export function useDeleteEntity(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: (body: EntityVersionBody) => api.deleteEntity(id, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `POST /api/entities/:id/restore` (restore from Trash). */
export function useRestoreEntity(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: (body: EntityVersionBody) => api.restoreEntity(id, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `DELETE /api/entities/:id/delete-forever`. */
export function useDeleteEntityForever(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteEntityForever(id),
    onSuccess: (_void, id) => {
      qc.removeQueries({ queryKey: entityKey(id) });
      invalidateEntityLists(qc, spaceId);
    },
  });
}

/** `GET /api/entities/:id/revisions` (cursor-paginated). */
export function useEntityRevisions(
  id: string | undefined,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: entityRevisionsKey(id ?? '', query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listEntityRevisions(id!, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: (options?.enabled ?? true) && Boolean(id),
  });
}

/** `GET /api/entities/:id/revisions/:version/content`. */
export function useEntityRevisionContent(
  id: string | undefined,
  version: number | undefined,
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useQuery({
    queryKey: entityRevisionContentKey(id ?? '', version ?? 0),
    queryFn: () => api.getEntityRevisionContent(id!, version!),
    enabled: (options?.enabled ?? true) && Boolean(id) && version !== undefined,
  });
}

/** `POST /api/entities/:id/revisions/:version/restore`. */
export function useRestoreEntityRevision(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(id),
    mutationFn: ({ version, body }: { version: number; body: RestoreRevisionBody }) =>
      api.restoreEntityRevision(id, version, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      invalidateEntityLists(qc, entity.spaceId);
    },
  });
}

/** `GET /api/spaces/:spaceId/archive` (cursor-paginated). */
export function useArchive(
  spaceId: string,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: archiveKey(spaceId, query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listArchive(spaceId, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `GET /api/spaces/:spaceId/trash` (cursor-paginated). */
export function useTrash(
  spaceId: string,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: trashKey(spaceId, query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listTrash(spaceId, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `POST /api/spaces/:spaceId/trash/empty`. */
export function useEmptyTrash(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.emptyTrash(spaceId),
    onSuccess: () => {
      invalidateEntityLists(qc, spaceId);
    },
  });
}

/** `GET /api/search` (cursor-paginated). */
export function useSearch(query: QueryParams, options?: { enabled?: boolean }) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: searchKey(query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.search(pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: (options?.enabled ?? true) && Boolean(query.q),
  });
}

/** `POST /api/items/resolve`. */
export function useResolveItems() {
  const api = useApi();
  return useMutation({
    mutationFn: (body: ResolveItemsBody) => api.resolveItems(body),
  });
}
