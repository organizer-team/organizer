import {
  CompleteTaskResult,
  Task,
  TasksListResponse,
  type AgendaResponse,
  type TaskListEntry,
  type TaskStatus,
} from '@organizer/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { todayLocal } from '../lib/dates.ts';
import { applyOptimistic, markPending, updateListItems } from '../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { useUndoCompletion } from './completions.ts';
import { pageLinksFilter, updateLinkedItems } from './task.ts';
import { entityKey, listKey } from './keys.ts';
import { PAGE_LIMIT } from './para.ts';

// Tasks view (decision 5, TK-07) and the quick checkbox (decision 6, TK-01, TK-09, TK-10).

export type TaskSort = 'due' | 'title' | 'updated' | 'created' | 'manual';

export interface TaskFilters {
  sort: TaskSort;
  order: 'asc' | 'desc';
  overdue: boolean;
  today: boolean;
  tomorrow: boolean;
  /** Status ▾: the statuses shown; empty = all (done included). */
  statuses: TaskStatus[];
  /** Assignee ▾: user ids, `me`, `none`, `former`; empty = anyone. */
  assignees: string[];
  /** Project ▾: tasks linked to that project; null = any. */
  projectId: string | null;
  /** Area ▾: tasks linked to that area; null = any. */
  areaId: string | null;
}

const OPEN: TaskStatus[] = ['todo', 'in_progress'];
const STATUS_ORDER: TaskStatus[] = ['todo', 'in_progress', 'done'];

/** The day before a local date `YYYY-MM-DD`. */
export function dayBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const v = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) - 1));
  return v.toISOString().slice(0, 10);
}

/** The day after a local date `YYYY-MM-DD`. */
export function dayAfter(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const v = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1));
  return v.toISOString().slice(0, 10);
}

/** The query string of a Tasks view request (filters → status, due bounds, assignee, project/area). */
export function tasksQuery(f: TaskFilters, cursor: string | null, today = todayLocal()): string {
  const q = new URLSearchParams();
  q.set('sort', f.sort);
  q.set('order', f.order);
  const all = f.statuses.length === 0 || STATUS_ORDER.every((s) => f.statuses.includes(s));
  let statuses = all ? STATUS_ORDER : STATUS_ORDER.filter((s) => f.statuses.includes(s));
  // Overdue means open tasks only (a done task is not overdue); with Today/Tomorrow too, open tasks
  // in the chosen range. Status "Done" alone with Overdue keeps the status filter as chosen.
  if (f.overdue && statuses.some((s) => OPEN.includes(s)))
    statuses = statuses.filter((s) => OPEN.includes(s));
  if (statuses.length === 3) q.set('includeDone', 'true');
  else q.set('status', statuses.join(','));
  const tomorrow = dayAfter(today);
  if (f.overdue && f.tomorrow) q.set('dueBefore', tomorrow);
  else if (f.overdue && f.today) q.set('dueBefore', today);
  else if (f.overdue) q.set('dueBefore', dayBefore(today));
  else if (f.today && f.tomorrow) {
    q.set('dueAfter', today);
    q.set('dueBefore', tomorrow);
  } else if (f.today) {
    q.set('dueAfter', today);
    q.set('dueBefore', today);
  } else if (f.tomorrow) {
    q.set('dueAfter', tomorrow);
    q.set('dueBefore', tomorrow);
  }
  if (f.assignees.length > 0) q.set('assignee', f.assignees.join(','));
  if (f.projectId) q.set('projectId', f.projectId);
  else if (f.areaId) q.set('areaId', f.areaId);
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

/** Count of open tasks due tomorrow, invalidated alongside `counts`. */
export function useTomorrowTasksCount(spaceId: string, enabled = true) {
  const api = useApi();
  const tomorrow = dayAfter(todayLocal());
  return useQuery({
    enabled: enabled && spaceId !== '',
    queryKey: [...listKey(spaceId, 'counts'), 'tomorrow', tomorrow],
    queryFn: async () => {
      const q = new URLSearchParams({
        status: 'todo,in_progress',
        dueAfter: tomorrow,
        dueBefore: tomorrow,
        limit: String(PAGE_LIMIT),
      });
      const res = await api.request('GET', `/api/spaces/${spaceId}/tasks?${q.toString()}`, {
        schema: TasksListResponse,
      });
      return res.items.length;
    },
  });
}

export type TaskBatchAction =
  | { kind: 'status'; status: TaskStatus }
  | { kind: 'dueDate'; dueDate: string | null }
  | { kind: 'delete' };

/** Batch operations on selected tasks (status, due date, delete). */
export function useBatchTasks(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      tasks,
      action,
    }: {
      tasks: Pick<TaskListEntry, 'id' | 'version'>[];
      action: TaskBatchAction;
    }) => {
      const failed: string[] = [];
      for (const task of tasks) {
        try {
          if (action.kind === 'status') {
            await api.request('PATCH', `/api/tasks/${task.id}`, {
              body: { baseVersion: task.version, status: action.status },
              schema: Task,
            });
          } else if (action.kind === 'dueDate') {
            await api.request('PATCH', `/api/tasks/${task.id}`, {
              body: { baseVersion: task.version, dueDate: action.dueDate },
              schema: Task,
            });
          } else {
            await api.request('DELETE', `/api/tasks/${task.id}`);
          }
        } catch {
          failed.push(task.id);
        }
      }
      return { failed, succeeded: tasks.length - failed.length };
    },
    onSettled: async () => {
      await Promise.all([
        ...lists(spaceId).map((queryKey) => qc.invalidateQueries({ queryKey })),
        qc.invalidateQueries(pageLinksFilter(spaceId)),
      ]);
    },
  });
}

/** An optimistic flip of a task's checkbox: undo it, and end its pending mark. */
export interface Flip {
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
  listKey(spaceId, 'counts'),
  listKey(spaceId, 'agenda'),
  listKey(spaceId, 'calendar'),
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
  const undoCompletion = useUndoCompletion(spaceId);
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
    const status = done ? 'done' : task.status === 'done' ? 'todo' : task.status;
    updateLinkedItems(qc, spaceId, (items) =>
      items.map((i) => (i.id === task.id ? { ...i, status } : i)),
    );
    qc.setQueriesData<AgendaResponse>({ queryKey: listKey(spaceId, 'agenda') }, (old) => {
      if (!old || !Array.isArray(old.today)) return old;
      const flip = <T extends { kind: string; id: string }>(items: T[]): T[] =>
        items.map((i) => (i.kind === 'task' && i.id === task.id ? { ...i, done, status } : i));
      return {
        ...old,
        overdue: flip(old.overdue),
        today: flip(old.today),
        tomorrow: flip(old.tomorrow),
      };
    });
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
      await qc.cancelQueries({ queryKey: listKey(spaceId, 'agenda') }, { revert: false });
      return v.flip;
    },
    onError: (_e, _v, ctx) => {
      ctx?.rollback();
      showUpdateFailed();
    },
    onSuccess: (r, { task }) => {
      // the task's own cache (read before the change by the quick check, kept 30 s) gets the answer,
      // so the completion's undo compares against the version the change produced
      qc.setQueryData(entityKey('task', task.id), r.kind === 'routine' ? r.result.task : r.task);
      if (task.done) return;
      const undo = async () => {
        if (r.kind === 'routine' && r.result.completion) {
          // one place handles the 409 and the refresh
          await undoCompletion(task.id, r.result.completion.id, r.result.task.version);
          return;
        }
        try {
          const version = r.kind === 'routine' ? r.result.task.version : r.task.version;
          await api.request('PATCH', `/api/tasks/${task.id}`, {
            body: { baseVersion: version, status: task.status === 'done' ? 'todo' : task.status },
            schema: Task,
          });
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
  /** Flips the row at once in every cached list, page and Agenda; returns how to undo it. */
  const flip = (task: ToggleInput['task'], done: boolean): Flip => {
    const unmark = markPending('task', task.id);
    const snapshot = [
      ...qc.getQueriesData({ queryKey: listKey(spaceId, 'tasks') }),
      ...qc.getQueriesData(pageLinksFilter(spaceId)),
      ...qc.getQueriesData({ queryKey: listKey(spaceId, 'agenda') }),
    ];
    setDone(task, done);
    return {
      rollback: () => {
        for (const [k, data] of snapshot) qc.setQueryData(k, data);
      },
      unmark,
    };
  };
  return {
    isPending: mutation.isPending,
    /**
     * Flips the row at once (a controlled checkbox must change in the same event; TanStack calls
     * `onMutate` asynchronously), then sends the change.
     */
    mutate: (input: ToggleInput) =>
      mutation.mutate({ ...input, flip: flip(input.task, !input.task.done) }),
    flip,
    /** Sends a change whose flip was already shown (`flip`). */
    send: (input: ToggleInput, f: Flip) => mutation.mutate({ ...input, flip: f }),
  };
}

/** The fields of a row whose checkbox ticks before the task's repeat fields are known. */
export interface CheckItem {
  id: string;
  title: string;
  status: TaskListEntry['status'];
  done: boolean;
  /** Absent (an older list entry): the task is read first and ticked after that. */
  version?: number;
}

/**
 * The checkbox of a row without the task's repeat fields (project and area pages, the Agenda): the
 * row ticks at once (optimistic) while the task is read in the background (cached for 30 s) for the
 * routine rules; then a routine completes, "Ask me" asks for the date first (Cancel rolls back), a
 * plain task toggles. A failed read or change rolls back with the toast.
 */
export function useQuickCheck(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const toggle = useToggleTask(spaceId);
  const [asking, setAsking] = useState<{ task: ToggleTask; flip: Flip } | null>(null);
  const read = (id: string) =>
    qc.fetchQuery({
      queryKey: entityKey('task', id),
      queryFn: () => api.request('GET', `/api/tasks/${id}`, { schema: Task }),
      staleTime: 30_000,
      retry: false,
    });
  const decide = (t: ToggleTask, f: Flip) => {
    if (t.repeatRule && !t.done && t.repeatMode === 'ask') setAsking({ task: t, flip: f });
    else toggle.send({ task: t }, f);
  };
  const check = async (item: CheckItem): Promise<void> => {
    if (item.version === undefined) {
      // no version to send: read the task first, then tick
      let task: Task;
      try {
        task = await read(item.id);
      } catch {
        showUpdateFailed();
        return;
      }
      const t: ToggleTask = { ...task, done: item.done, status: item.status };
      decide(t, toggle.flip(t, !t.done));
      return;
    }
    const version = item.version;
    const f = toggle.flip(
      { ...item, version, repeatRule: null, repeatMode: 'by_schedule' },
      !item.done,
    );
    let task: Task;
    try {
      task = await read(item.id);
    } catch {
      f.rollback();
      f.unmark();
      showUpdateFailed();
      return;
    }
    decide({ ...task, done: item.done, status: item.status, version }, f);
  };
  return {
    check,
    /** The routine waiting for its next date ("Ask me"), or null. */
    asking: asking?.task ?? null,
    confirm: (nextDueDate: string | null | undefined) => {
      if (asking) toggle.send({ task: asking.task, nextDueDate }, asking.flip);
      setAsking(null);
    },
    cancel: () => {
      asking?.flip.rollback();
      asking?.flip.unmark();
      setAsking(null);
    },
  };
}

/**
 * Manual order on Tasks: `POST /api/tasks/:id/move { position }`, applied optimistically in cached
 * `manual`-sorted task lists; an error rolls back and shows the toast.
 */
export function useReorderTask(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const prefix = listKey(spaceId, 'tasks');
  return useMutation({
    mutationFn: (v: { id: string; position: string }) =>
      api.request('POST', `/api/tasks/${v.id}/move`, {
        body: { position: v.position },
        schema: Task,
      }),
    onMutate: (v) =>
      applyOptimistic(qc, [prefix], () =>
        qc.getQueriesData({ queryKey: prefix }).forEach(([key]) => {
          const filter = Array.isArray(key)
            ? (key[key.length - 1] as TaskFilters | undefined)
            : undefined;
          const desc = filter?.order === 'desc';
          updateListItems<TaskListEntry>(qc, key, (items) => {
            if (!items.some((i) => i.id === v.id)) return items;
            return items
              .map((i) => (i.id === v.id ? { ...i, position: v.position } : i))
              .sort((a, b) => {
                const pa = a.position ?? '';
                const pb = b.position ?? '';
                if (pa !== pb) return (pa < pb ? -1 : 1) * (desc ? -1 : 1);
                return (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) * (desc ? -1 : 1);
              });
          });
        }),
      ),
    onError: (_e, _v, rollback) => {
      rollback?.();
      showUpdateFailed();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: prefix }),
  });
}
