import { CompleteTaskResult, Task, TasksListResponse, type TaskListEntry } from '@organizer/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { todayLocal } from '../lib/dates.ts';
import { markPending, updateListItems } from '../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { pageLinksFilter, updateLinkedItems } from './task.ts';
import { listKey } from './keys.ts';
import { PAGE_LIMIT } from './para.ts';

// Tasks view (decision 5, TK-07) and the quick checkbox (decision 6, TK-01, TK-09, TK-10).

export type TaskSort = 'due' | 'title' | 'updated' | 'created';

export interface TaskFilters {
  sort: TaskSort;
  order: 'asc' | 'desc';
  overdue: boolean;
  today: boolean;
  mine: boolean;
  hideDone: boolean;
}

/** The day before a local date `YYYY-MM-DD`. */
export function dayBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const v = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) - 1));
  return v.toISOString().slice(0, 10);
}

/** The query string of a Tasks view request (quick filters → due bounds and assignee). */
export function tasksQuery(f: TaskFilters, cursor: string | null, today = todayLocal()): string {
  const q = new URLSearchParams();
  q.set('sort', f.sort);
  q.set('order', f.order);
  if (!f.hideDone) q.set('includeDone', 'true');
  // Overdue means open tasks only (a done task is not overdue); with Today too, the open tasks due
  // up to today
  if (f.overdue) q.set('status', 'todo,in_progress');
  if (f.overdue && f.today) q.set('dueBefore', today);
  else if (f.overdue) q.set('dueBefore', dayBefore(today));
  else if (f.today) {
    q.set('dueAfter', today);
    q.set('dueBefore', today);
  }
  if (f.mine) q.set('assignee', 'me');
  q.set('limit', String(PAGE_LIMIT));
  if (cursor) q.set('cursor', cursor);
  return q.toString();
}

export function useTasksList(spaceId: string, f: TaskFilters) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: [...listKey(spaceId, 'tasks'), f],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', `/api/spaces/${spaceId}/tasks?${tasksQuery(f, pageParam)}`, {
        schema: TasksListResponse,
      }),
    getNextPageParam: (last) => last.nextCursor,
  });
}

interface Flip {
  rollback: () => void;
  unmark: () => void;
}

export interface ToggleInput {
  task: Pick<
    TaskListEntry,
    'id' | 'title' | 'status' | 'done' | 'version' | 'repeatRule' | 'repeatMode'
  >;
  /** Mode `ask`: the chosen next due date (null: no date). */
  nextDueDate?: string | null;
}

const lists = (spaceId: string) => [
  listKey(spaceId, 'tasks'),
  listKey(spaceId, 'projects'),
  listKey(spaceId, 'areas'),
];

/** The fields of a project/area page's linked task the checkbox needs (fetched on demand). */
export type ToggleTask = ToggleInput['task'];

/**
 * The checkbox: applied at once (the row shows done / not done), rolled back with the toast on error.
 * A task that does not repeat: `PATCH { status }`; Undo patches the old status back. A routine:
 * `POST …/complete` (mode `ask` with the date chosen first); Undo `POST …/completions/:cid/undo`.
 * The Done toast offers Undo for 5 s.
 */
export function useToggleTask(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = () =>
    Promise.all([
      ...lists(spaceId).map((queryKey) => qc.invalidateQueries({ queryKey })),
      qc.invalidateQueries(pageLinksFilter(spaceId)),
    ]);
  // only `done` changes at once: the row keeps its status group until the refetch; the linked tasks
  // of project and area pages (no `done` there) show the status
  const setDone = (task: ToggleInput['task'], done: boolean) => {
    updateListItems<TaskListEntry>(qc, listKey(spaceId, 'tasks'), (items) =>
      items.map((i) => (i.id === task.id ? { ...i, done } : i)),
    );
    updateLinkedItems(qc, spaceId, (items) =>
      items.map((i) =>
        i.id === task.id
          ? { ...i, status: done ? 'done' : task.status === 'done' ? 'todo' : task.status }
          : i,
      ),
    );
  };
  const mutation = useMutation({
    mutationFn: async ({ task, nextDueDate }: ToggleInput & { flip: Flip }) => {
      const completing = !task.done;
      if (task.repeatRule && completing) {
        const r = await api.request('POST', `/api/tasks/${task.id}/complete`, {
          body: {
            baseVersion: task.version,
            completedOn: todayLocal(),
            ...(task.repeatMode === 'ask' && nextDueDate !== undefined ? { nextDueDate } : {}),
          },
          schema: CompleteTaskResult,
        });
        return { kind: 'routine' as const, result: r };
      }
      const t = await api.request('PATCH', `/api/tasks/${task.id}`, {
        body: { baseVersion: task.version, status: completing ? 'done' : 'todo' },
        schema: Task,
      });
      return { kind: 'plain' as const, task: t };
    },
    // `onMutate` only cancels running fetches (without reverting): the flip itself happened in
    // `mutate` below, in the click's own event
    onMutate: async (v: ToggleInput & { flip: Flip }) => {
      await qc.cancelQueries({ queryKey: listKey(spaceId, 'tasks') }, { revert: false });
      return v.flip;
    },
    onError: (_e, _v, ctx) => {
      ctx?.rollback();
      showUpdateFailed();
    },
    onSuccess: (r, { task }) => {
      if (task.done) return;
      const undo = async () => {
        try {
          if (r.kind === 'routine' && r.result.completion)
            await api.request(
              'POST',
              `/api/tasks/${task.id}/completions/${r.result.completion.id}/undo`,
              { body: { baseVersion: r.result.task.version }, schema: Task },
            );
          else {
            const version = r.kind === 'routine' ? r.result.task.version : r.task.version;
            await api.request('PATCH', `/api/tasks/${task.id}`, {
              body: { baseVersion: version, status: task.status === 'done' ? 'todo' : task.status },
              schema: Task,
            });
          }
        } catch {
          showUpdateFailed();
        }
        await refresh();
      };
      showToast('Task completed', { action: { label: 'Undo', onClick: () => void undo() } });
    },
    onSettled: async (_r, _e, _v, ctx) => {
      await refresh();
      ctx?.unmark();
    },
  });
  return {
    isPending: mutation.isPending,
    /**
     * Flips the row at once (a controlled checkbox must change in the same event; TanStack calls
     * `onMutate` asynchronously), then sends the change.
     */
    mutate: (input: ToggleInput) => {
      const unmark = markPending('task', input.task.id);
      const key = listKey(spaceId, 'tasks');
      const snapshot = [
        ...qc.getQueriesData({ queryKey: key }),
        ...qc.getQueriesData(pageLinksFilter(spaceId)),
      ];
      setDone(input.task, !input.task.done);
      const rollback = () => {
        for (const [k, data] of snapshot) qc.setQueryData(k, data);
      };
      mutation.mutate({ ...input, flip: { rollback, unmark } });
    },
  };
}
