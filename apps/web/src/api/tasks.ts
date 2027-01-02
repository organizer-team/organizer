import type {
  CompleteTaskInstanceBody,
  CreateTaskStatusBody,
  CreateTaskTimeLogBody,
  PatchTaskInstanceBody,
  PatchTaskStatusBody,
  PatchTaskTimeLogBody,
  QueryParams,
  TaskInstance,
  UndoTaskInstanceBody,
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
  calendarRangeKey,
  entityKey,
  entityTaskExecutionLogsKey,
  entityTaskInstancesKey,
  taskExecutionLogsKey,
  taskInstancesKey,
  taskStatusesKey,
  taskTimeLogsKey,
} from './keys.ts';

function invalidateTaskInstanceQueries(qc: QueryClient, instance: TaskInstance) {
  void qc.invalidateQueries({ queryKey: taskInstancesKey(instance.spaceId) });
  void qc.invalidateQueries({ queryKey: entityTaskInstancesKey(instance.entityId) });
  void qc.invalidateQueries({ queryKey: taskExecutionLogsKey(instance.spaceId) });
  void qc.invalidateQueries({ queryKey: entityTaskExecutionLogsKey(instance.entityId) });
  void qc.invalidateQueries({ queryKey: entityKey(instance.entityId) });
  void qc.invalidateQueries({ queryKey: agendaKey(instance.spaceId) });
  void qc.invalidateQueries({ queryKey: calendarRangeKey(instance.spaceId) });
  void qc.invalidateQueries({ queryKey: activityKey(instance.spaceId) });
}

// ── Task Statuses ────────────────────────────────────────────────────────────

/** `GET /api/spaces/:spaceId/task-statuses`. */
export function useTaskStatuses(spaceId: string, options?: { enabled?: boolean }) {
  const api = useApi();
  return useQuery({
    queryKey: taskStatusesKey(spaceId),
    queryFn: () => api.listTaskStatuses(spaceId),
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `POST /api/spaces/:spaceId/task-statuses`. */
export function useCreateTaskStatus(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskStatusBody) => api.createTaskStatus(spaceId, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskStatusesKey(spaceId) });
    },
  });
}

/** `PATCH /api/task-statuses/:id`. */
export function useUpdateTaskStatus(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatchTaskStatusBody }) =>
      api.patchTaskStatus(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskStatusesKey(spaceId) });
      void qc.invalidateQueries({ queryKey: taskInstancesKey(spaceId) });
      void qc.invalidateQueries({ queryKey: agendaKey(spaceId) });
    },
  });
}

/** `DELETE /api/task-statuses/:id`. */
export function useDeleteTaskStatus(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteTaskStatus(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskStatusesKey(spaceId) });
      void qc.invalidateQueries({ queryKey: taskInstancesKey(spaceId) });
    },
  });
}

// ── Task Instances ───────────────────────────────────────────────────────────

/** `GET /api/spaces/:spaceId/task-instances` (cursor-paginated). */
export function useSpaceTaskInstances(
  spaceId: string,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: taskInstancesKey(spaceId, query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listSpaceTaskInstances(spaceId, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `GET /api/entities/:id/instances` (cursor-paginated). */
export function useEntityTaskInstances(
  entityId: string | undefined,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: entityTaskInstancesKey(entityId ?? '', query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listEntityTaskInstances(entityId!, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: (options?.enabled ?? true) && Boolean(entityId),
  });
}

/** `PATCH /api/task-instances/:instanceId`. */
export function useUpdateTaskInstance() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ instanceId, body }: { instanceId: string; body: PatchTaskInstanceBody }) =>
      api.patchTaskInstance(instanceId, body),
    onSuccess: (instance) => {
      invalidateTaskInstanceQueries(qc, instance);
    },
  });
}

/** `POST /api/task-instances/:instanceId/complete`. */
export function useCompleteTaskInstance() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ instanceId, body }: { instanceId: string; body: CompleteTaskInstanceBody }) =>
      api.completeTaskInstance(instanceId, body),
    onSuccess: (instance) => {
      invalidateTaskInstanceQueries(qc, instance);
    },
  });
}

/** `POST /api/task-instances/:instanceId/undo`. */
export function useUndoTaskInstance() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ instanceId, body }: { instanceId: string; body: UndoTaskInstanceBody }) =>
      api.undoTaskInstance(instanceId, body),
    onSuccess: (instance) => {
      invalidateTaskInstanceQueries(qc, instance);
    },
  });
}

// ── Task Execution Logs ──────────────────────────────────────────────────────

/** `GET /api/spaces/:spaceId/task-logs` (cursor-paginated). */
export function useSpaceTaskExecutionLogs(
  spaceId: string,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: taskExecutionLogsKey(spaceId, query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listSpaceTaskLogs(spaceId, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `GET /api/entities/:id/execution-logs` (cursor-paginated). */
export function useEntityTaskExecutionLogs(
  entityId: string | undefined,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: entityTaskExecutionLogsKey(entityId ?? '', query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listEntityExecutionLogs(entityId!, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: (options?.enabled ?? true) && Boolean(entityId),
  });
}

// ── Task Time Logs ───────────────────────────────────────────────────────────

/** `GET /api/entities/:id/time-logs` (cursor-paginated). */
export function useEntityTaskTimeLogs(
  entityId: string | undefined,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: taskTimeLogsKey(entityId ?? '', query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listEntityTimeLogs(entityId!, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: (options?.enabled ?? true) && Boolean(entityId),
  });
}

/** `POST /api/entities/:id/time-logs`. */
export function useCreateTaskTimeLog(entityId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskTimeLogBody) => api.createEntityTimeLog(entityId, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(entityId) });
    },
  });
}

/** `PATCH /api/time-logs/:logId`. */
export function useUpdateTaskTimeLog(entityId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ logId, body }: { logId: string; body: PatchTaskTimeLogBody }) =>
      api.patchTimeLog(logId, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(entityId) });
    },
  });
}

/** `DELETE /api/time-logs/:logId`. */
export function useDeleteTaskTimeLog(entityId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (logId: string) => api.deleteTimeLog(logId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(entityId) });
    },
  });
}
