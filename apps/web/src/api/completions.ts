import { ApiError, Task, TaskCompletionsPage, type TaskCompletionEntry } from '@organizer/shared';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey } from './keys.ts';
import { refreshTask } from './task.ts';

// Undo of a routine completion (para-model e.4): only the latest completion, and only while the task
// is still at the version it produced. One helper for the "Task completed" toast, the Agenda row and
// the task panel.

/** `GET /api/tasks/:id/completions?limit=1`: under the task's key, so every task refresh covers it. */
export const taskCompletionsKey = (id: string) =>
  [...entityKey('task', id), 'completions'] as const;

export const CANT_UNDO = 'Can’t undo: the task changed after this completion. Use History.';

type Api = ReturnType<typeof useApi>;

export const taskQuery = (api: Api, id: string) => ({
  queryKey: entityKey('task', id),
  queryFn: () => api.request('GET', `/api/tasks/${id}`, { schema: Task }),
});

export const lastCompletionQuery = (api: Api, id: string) => ({
  queryKey: taskCompletionsKey(id),
  queryFn: () =>
    api.request('GET', `/api/tasks/${id}/completions?limit=1`, { schema: TaskCompletionsPage }),
});

/** The latest completion of a task (null: none yet). */
export function useLastCompletion(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    ...lastCompletionQuery(api, id),
    enabled: enabled && id !== '',
    select: (p): TaskCompletionEntry | null => p.items[0] ?? null,
  });
}

/**
 * Undoable: `completion` is the task's latest one and the task is still at the version it produced
 * (the rule the server enforces). `completionId` given: the latest must be that completion.
 */
export function isUndoable(
  task: Pick<Task, 'version'>,
  latest: TaskCompletionEntry | null | undefined,
  completionId?: string,
): boolean {
  if (!latest) return false;
  if (completionId !== undefined && latest.id !== completionId) return false;
  return latest.taskVersion === task.version;
}

/** Whether an error is the undo's 409 (not the latest, or the task moved on). */
const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409;

/**
 * `POST /api/tasks/:id/completions/:cid/undo { baseVersion }`: the answer goes into the task's cache
 * (the panel shows the restored status and due date at once), toast "Completion undone"; a 409 shows
 * `CANT_UNDO`, any other failure "update failed"; then the task, its completions, Agenda and the lists
 * are refreshed. Resolves to the restored task, or null.
 */
export async function undoCompletionWith(
  api: Api,
  qc: QueryClient,
  spaceId: string,
  taskId: string,
  completionId: string,
  baseVersion: number,
): Promise<Task | null> {
  try {
    const t = await api.request('POST', `/api/tasks/${taskId}/completions/${completionId}/undo`, {
      body: { baseVersion },
      schema: Task,
    });
    qc.setQueryData(entityKey('task', taskId), t);
    showToast('Completion undone');
    return t;
  } catch (e) {
    if (isConflict(e)) showToast(CANT_UNDO, { tone: 'error' });
    else showUpdateFailed();
    return null;
  } finally {
    await refreshTask(qc, spaceId, taskId);
  }
}

/** `undoCompletion(taskId, completionId, baseVersion)` of one space (see `undoCompletionWith`). */
export function useUndoCompletion(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return (taskId: string, completionId: string, baseVersion: number) =>
    undoCompletionWith(api, qc, spaceId, taskId, completionId, baseVersion);
}
