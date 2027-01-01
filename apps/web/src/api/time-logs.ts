import {
  EventTimeLogResponse,
  TaskTimeLog,
  TaskTimeLogsResponse,
  TasksListResponse,
  type CreateTaskTimeLogBody,
  type LinkEventTimeLogBody,
  type UpdateTaskTimeLogBody,
} from '@organizer/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { taskCompletionsKey } from './completions.ts';
import { entityKey, listKey } from './keys.ts';

export const taskTimeLogsKey = (taskId: string) =>
  [...entityKey('task', taskId), 'time-logs'] as const;

export const eventTimeLogKey = (eventId: string) =>
  [...entityKey('event', eventId), 'time-log'] as const;

/** `GET /api/tasks/:taskId/time-logs`. */
export function useTaskTimeLogs(taskId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: taskTimeLogsKey(taskId),
    enabled: enabled && taskId !== '' && taskId !== 'new',
    queryFn: () =>
      api.request('GET', `/api/tasks/${taskId}/time-logs`, { schema: TaskTimeLogsResponse }),
  });
}

/** `POST /api/tasks/:taskId/time-logs`. */
export function useCreateTaskTimeLog(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskTimeLogBody) =>
      api.request('POST', `/api/tasks/${taskId}/time-logs`, { body, schema: TaskTimeLog }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(taskId) });
      void qc.invalidateQueries({ queryKey: taskCompletionsKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `PATCH /api/time-logs/:logId`. */
export function useUpdateTaskTimeLog(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ logId, body }: { logId: string; body: UpdateTaskTimeLogBody }) =>
      api.request('PATCH', `/api/time-logs/${logId}`, { body, schema: TaskTimeLog }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(taskId) });
      void qc.invalidateQueries({ queryKey: taskCompletionsKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `DELETE /api/time-logs/:logId`. */
export function useDeleteTaskTimeLog(_spaceId: string, taskId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (logId: string) => api.request('DELETE', `/api/time-logs/${logId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(taskId) });
      void qc.invalidateQueries({ queryKey: taskCompletionsKey(taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `GET /api/events/:eventId/time-log`. */
export function useEventTimeLog(eventId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: eventTimeLogKey(eventId),
    enabled: enabled && eventId !== '' && eventId !== 'new',
    queryFn: () =>
      api.request('GET', `/api/events/${eventId}/time-log`, { schema: EventTimeLogResponse }),
  });
}

/** `POST /api/events/:eventId/time-log`. */
export function useLinkEventTimeLog(_spaceId: string, eventId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LinkEventTimeLogBody) =>
      api.request('POST', `/api/events/${eventId}/time-log`, { body, schema: TaskTimeLog }),
    onSuccess: (log) => {
      void qc.invalidateQueries({ queryKey: eventTimeLogKey(eventId) });
      void qc.invalidateQueries({ queryKey: taskTimeLogsKey(log.taskId) });
    },
    onError: () => showUpdateFailed(),
  });
}

/** `DELETE /api/events/:eventId/time-log`. */
export function useUnlinkEventTimeLog(_spaceId: string, eventId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (taskId?: string) =>
      api.request('DELETE', `/api/events/${eventId}/time-log`).then(() => taskId),
    onSuccess: (taskId) => {
      void qc.invalidateQueries({ queryKey: eventTimeLogKey(eventId) });
      if (taskId) void qc.invalidateQueries({ queryKey: taskTimeLogsKey(taskId) });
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
