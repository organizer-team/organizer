import {
  TaskActionLogResponse,
  TaskLogEntryResponse,
  TaskLogListResponse,
  TasksListResponse,
  type CloseTaskPeriodBody,
  type CompleteTaskBody,
  type CreateTaskLogTimeBody,
  type LogEventTimeBody,
  type StopTaskTimerBody,
  type TaskLogKind,
  type UndoTaskLogBody,
  type UpdateTaskLogBody,
} from '@organizer/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey, listKey } from './keys.ts';
import { refreshTask } from './task.ts';

export const taskLogKey = (taskId: string) => [...entityKey('task', taskId), 'log'] as const;

export const taskTimeLogsKey = taskLogKey;

export const eventTimeLogKey = (eventId: string) =>
  [...entityKey('event', eventId), 'time-log'] as const;

/** `GET /api/tasks/:taskId/log?kinds=&cursor=`. */
export function useTaskLog(
  taskId: string,
  options?: { kinds?: TaskLogKind[]; cursor?: string; enabled?: boolean },
) {
  const api = useApi();
  const kinds = options?.kinds;
  const cursor = options?.cursor;
  const enabled = options?.enabled ?? true;
  const params = new URLSearchParams();
  if (kinds && kinds.length > 0) params.set('kinds', kinds.join(','));
  if (cursor) params.set('cursor', cursor);
  const qs = params.toString();
  return useQuery({
    queryKey: [...taskLogKey(taskId), qs] as const,
    enabled: enabled && taskId !== '' && taskId !== 'new',
    queryFn: () =>
      api.request('GET', `/api/tasks/${taskId}/log${qs ? `?${qs}` : ''}`, {
        schema: TaskLogListResponse,
      }),
  });
}

/** Alias for `useTaskLog(taskId, { kinds: ['time'], enabled })` or full log. */
export function useTaskTimeLogs(taskId: string, enabled = true) {
  return useTaskLog(taskId, { enabled });
}

/** `POST /api/tasks/:taskId/log/time`. */
export function useCreateTaskLogTime(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskLogTimeBody) =>
      api.request('POST', `/api/tasks/${taskId}/log/time`, { body, schema: TaskLogEntryResponse }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

export const useCreateTaskTimeLog = useCreateTaskLogTime;

/** `POST /api/tasks/:taskId/timer/start`. */
export function useStartTaskTimer(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.request('POST', `/api/tasks/${taskId}/timer/start`, { schema: TaskLogEntryResponse }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `POST /api/task-log/:entryId/stop`. */
export function useStopTaskTimer(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ entryId, body }: { entryId: string; body?: StopTaskTimerBody }) =>
      api.request('POST', `/api/task-log/${entryId}/stop`, {
        body: body ?? {},
        schema: TaskLogEntryResponse,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `PATCH /api/task-log/:entryId`. */
export function useUpdateTaskLog(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ logId, body }: { logId: string; body: UpdateTaskLogBody }) =>
      api.request('PATCH', `/api/task-log/${logId}`, { body, schema: TaskLogEntryResponse }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

export const useUpdateTaskTimeLog = useUpdateTaskLog;

/** `DELETE /api/task-log/:entryId`. */
export function useDeleteTaskLog(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (logId: string) => api.request('DELETE', `/api/task-log/${logId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

export const useDeleteTaskTimeLog = useDeleteTaskLog;

/** `POST /api/tasks/:taskId/complete`. */
export function useCompleteTask(spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CompleteTaskBody) =>
      api.request('POST', `/api/tasks/${taskId}/complete`, { body, schema: TaskActionLogResponse }),
    onSuccess: (res) => {
      qc.setQueryData(entityKey('task', taskId), res.task);
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
      void refreshTask(qc, spaceId, taskId);
    },
    onError: () => showUpdateFailed(),
  });
}

/** `POST /api/tasks/:taskId/close-period`. */
export function useCloseTaskPeriod(spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CloseTaskPeriodBody) =>
      api.request('POST', `/api/tasks/${taskId}/close-period`, {
        body,
        schema: TaskActionLogResponse,
      }),
    onSuccess: (res) => {
      qc.setQueryData(entityKey('task', taskId), res.task);
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
      void refreshTask(qc, spaceId, taskId);
    },
    onError: () => showUpdateFailed(),
  });
}

/** `POST /api/task-log/:entryId/undo`. */
export function useUndoTaskLog(spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ entryId, body }: { entryId: string; body?: UndoTaskLogBody }) =>
      api.request('POST', `/api/task-log/${entryId}/undo`, {
        body: body ?? {},
        schema: TaskActionLogResponse,
      }),
    onSuccess: (res) => {
      qc.setQueryData(entityKey('task', taskId), res.task);
      void qc.invalidateQueries({ queryKey: taskLogKey(taskId) });
      void refreshTask(qc, spaceId, taskId);
    },
    onError: () => showUpdateFailed(),
  });
}

/** `POST /api/events/:eventId/log-time`. */
export function useLogEventTime(_spaceId: string, eventId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LogEventTimeBody) =>
      api.request('POST', `/api/events/${eventId}/log-time`, {
        body,
        schema: TaskLogEntryResponse,
      }),
    onSuccess: ({ entry }) => {
      void qc.invalidateQueries({ queryKey: eventTimeLogKey(eventId) });
      void qc.invalidateQueries({ queryKey: taskLogKey(entry.taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `GET /api/spaces/:spaceId/tasks?limit=100` for selecting a task to link to an event. */
export function useSpaceTasks(spaceId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...listKey(spaceId, 'tasks'), 'time-log-picker'] as const,
    enabled: enabled && spaceId !== '',
    queryFn: () =>
      api.request('GET', `/api/spaces/${spaceId}/tasks?limit=100`, {
        schema: TasksListResponse,
      }),
  });
}
