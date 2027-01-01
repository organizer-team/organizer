import {
  ApiError,
  Task,
  TaskActionLogResponse,
  TaskLogListResponse,
  type ActivityUndo,
  type TaskLogEntry,
} from '@organizer/shared';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey } from './keys.ts';
import { refreshTask } from './task.ts';

/** `GET /api/tasks/:id/log?kinds=completion&limit=1`: under the task's log key. */
export const taskCompletionsKey = (id: string) =>
  [...entityKey('task', id), 'log', 'completion'] as const;

export const CANT_UNDO = 'Can’t undo: the task changed after this completion. Use History.';

type Api = ReturnType<typeof useApi>;

export const taskQuery = (api: Api, id: string) => ({
  queryKey: entityKey('task', id),
  queryFn: () => api.request('GET', `/api/tasks/${id}`, { schema: Task }),
});

export const lastCompletionQuery = (api: Api, id: string) => ({
  queryKey: taskCompletionsKey(id),
  queryFn: () =>
    api.request('GET', `/api/tasks/${id}/log?kinds=completion&limit=1`, {
      schema: TaskLogListResponse,
    }),
});

/** The latest completion of a task (null: none yet). */
export function useLastCompletion(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    ...lastCompletionQuery(api, id),
    enabled: enabled && id !== '',
    select: (p): TaskLogEntry | null => p.entries[0] ?? null,
  });
}

/** `GET /api/tasks/:id/log?kinds=completion&limit=50`: completion history of a task (newest first). */
export function useTaskCompletions(id: string, enabled = true, limit = 50) {
  const api = useApi();
  return useQuery({
    queryKey: [...taskCompletionsKey(id), 'list', limit] as const,
    enabled: enabled && id !== '' && id !== 'new',
    queryFn: () =>
      api.request('GET', `/api/tasks/${id}/log?kinds=completion&limit=${limit}`, {
        schema: TaskLogListResponse,
      }),
  });
}

/**
 * Undoable: `entry` is not voided, and for period_closed (or when taskVersion is recorded) the task
 * is still at the version it produced.
 */
export function isUndoable(
  task: Pick<Task, 'version'>,
  latest: TaskLogEntry | null | undefined,
  entryId?: string,
): boolean {
  if (!latest || latest.voidedAt !== null) return false;
  if (entryId !== undefined && latest.id !== entryId) return false;
  if (latest.taskVersion !== null) return latest.taskVersion === task.version;
  return true;
}

/** Whether an error is the undo's 409 (not the latest, or the task moved on). */
const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409;

/**
 * `POST /api/task-log/:entryId/undo { baseVersion? }`: the answer goes into the task's cache,
 * toast "Undone"; a 409 shows `CANT_UNDO`, any other failure "update failed"; then the task, its
 * journal, Agenda and the lists are refreshed. Resolves to the restored task, or null.
 */
export async function undoCompletionWith(
  api: Api,
  qc: QueryClient,
  spaceId: string,
  taskId: string,
  entryId: string,
  baseVersion?: number,
): Promise<Task | null> {
  try {
    const res = await api.request('POST', `/api/task-log/${entryId}/undo`, {
      body: baseVersion !== undefined ? { baseVersion } : {},
      schema: TaskActionLogResponse,
    });
    qc.setQueryData(entityKey('task', taskId), res.task);
    showToast('Completion undone');
    return res.task;
  } catch (e) {
    if (isConflict(e)) showToast(CANT_UNDO, { tone: 'error' });
    else showUpdateFailed();
    return null;
  } finally {
    await qc.invalidateQueries({ queryKey: [...entityKey('task', taskId), 'log'] });
    await refreshTask(qc, spaceId, taskId);
  }
}

/** `undoCompletion(taskId, entryId, baseVersion)` of one space (see `undoCompletionWith`). */
export function useUndoCompletion(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return (taskId: string, entryId: string, baseVersion?: number) =>
    undoCompletionWith(api, qc, spaceId, taskId, entryId, baseVersion);
}

/**
 * The Undo of a completion row of Activity (ADR-028): the server says how. A routine completion uses
 * `undoCompletionWith` (`POST /api/task-log/:id/undo`); a one-off completion sends
 * `PATCH /api/tasks/:id { baseVersion, status }` with the status before it.
 */
export async function undoActivityCompletion(
  api: Api,
  qc: QueryClient,
  spaceId: string,
  undo: ActivityUndo,
): Promise<Task | null> {
  try {
    if (undo.kind === 'routine')
      return await undoCompletionWith(
        api,
        qc,
        spaceId,
        undo.taskId,
        undo.completionId,
        undo.baseVersion,
      );
    try {
      const current = await api.request('GET', `/api/tasks/${undo.taskId}`, { schema: Task });
      if (current.version !== undo.baseVersion) {
        showToast(CANT_UNDO, { tone: 'error' });
        return null;
      }
      const t = await api.request('PATCH', `/api/tasks/${undo.taskId}`, {
        body: { baseVersion: undo.baseVersion, status: undo.status },
        schema: Task,
      });
      qc.setQueryData(entityKey('task', undo.taskId), t);
      showToast('Completion undone');
      return t;
    } catch (e) {
      if (isConflict(e)) showToast(CANT_UNDO, { tone: 'error' });
      else showUpdateFailed();
      return null;
    } finally {
      await refreshTask(qc, spaceId, undo.taskId);
    }
  } finally {
    await qc.invalidateQueries({ queryKey: ['activity'] });
  }
}

/** `undo(entry.undo, entry.spaceId)` (see `undoActivityCompletion`). */
export function useUndoActivityCompletion() {
  const api = useApi();
  const qc = useQueryClient();
  return (undo: ActivityUndo, spaceId: string) => undoActivityCompletion(api, qc, spaceId, undo);
}
