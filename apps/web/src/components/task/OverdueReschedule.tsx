import { Task, TasksListResponse } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../api/context.tsx';
import { entityKey } from '../../api/keys.ts';
import { conflictOf } from '../../api/para.ts';
import { refreshTask } from '../../api/task.ts';
import { dayBefore, useBatchTasks } from '../../api/tasks.ts';
import { formatDue, formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import { plain } from '../../lib/format.ts';
import { markPending } from '../../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../../lib/toast.ts';
import { cn } from '../../lib/utils.ts';
import { useUserName } from '../ContainerDialogs.tsx';
import { Button } from '../ui/button.tsx';
import { DateChoices, Popover, useWeekStart } from '../ui/date-picker.tsx';

// Overdue reschedule (2026-12-30, TK note): the red "overdue" marker of a task (task panel, Agenda
// Overdue, Tasks rows) is a button that opens the task date choices (Today, Tomorrow, Next week, the
// calendar, No date); a choice saves at once (PATCH `dueDate` with `baseVersion`; a routine keeps
// its rule and start) with a toast "Moved to Tomorrow · Undo".

/** The toast text of a due date change: "Moved to Today", "Moved to Thu 31 Dec", "Due date removed". */
export function movedMessage(next: string | null): string {
  if (next === null) return 'Due date removed';
  const due = formatDue(next);
  return `Moved to ${due === 'Today' || due === 'Tomorrow' ? due : formatWeekdayDate(next)}`;
}

/** The accessible name of the overdue button: "Overdue since Tue 29 Dec, reschedule". */
export const overdueLabel = (dueDate: string) =>
  plain(`Overdue since ${formatWeekdayDate(dueDate)}, reschedule`);

/** Shows the "Moved to …" toast; its Undo runs `undo`. */
export function showMovedToast(next: string | null, undo: () => void): void {
  showToast(movedMessage(next), { action: { label: 'Undo', onClick: undo } });
}

export interface ReschedulableTask {
  id: string;
  version: number;
  dueDate: string | null;
}

/**
 * Moves a task's due date (outside the task panel, which uses its own saver): PATCH `dueDate` with
 * the task's `baseVersion`; a conflict refetches and says so; the Undo PATCHes the previous date
 * with the version the move produced. Every view of the task refetches.
 */
export function useRescheduleTask(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const nameOf = useUserName(spaceId);
  const patch = async (id: string, baseVersion: number, dueDate: string | null) => {
    const unmark = markPending('task', id);
    try {
      const t = await api.request('PATCH', `/api/tasks/${id}`, {
        body: { baseVersion, dueDate },
        schema: Task,
      });
      qc.setQueryData(entityKey('task', id), t);
      return t;
    } catch (e) {
      const c = conflictOf(e, Task);
      if (c) {
        qc.setQueryData(entityKey('task', id), c.current);
        showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
          tone: 'error',
        });
      } else showUpdateFailed();
      return null;
    } finally {
      unmark();
      void refreshTask(qc, spaceId, id);
    }
  };
  return async (task: ReschedulableTask, next: string | null): Promise<void> => {
    if (next === task.dueDate) return;
    const t = await patch(task.id, task.version, next);
    if (!t) return;
    showMovedToast(next, () => void patch(task.id, t.version, task.dueDate));
  };
}

/**
 * The "overdue" button of a list row (Agenda Overdue, Tasks): one tap opens the date choices in a
 * popover; a choice saves at once. `children` is its visible text.
 */
export function OverdueButton({
  spaceId,
  task,
  children,
  className,
}: {
  spaceId: string;
  task: ReschedulableTask & { dueDate: string };
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const weekStart = useWeekStart();
  const reschedule = useRescheduleTask(spaceId);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) anchor.current?.focus();
  };
  // a press outside the button and its popover closes it
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (anchor.current?.contains(t) || t.closest('[data-date-popover]')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
  return (
    <>
      <Button
        variant={null}
        size="inline"
        ref={anchor}
        type="button"
        data-overdue-button=""
        aria-label={overdueLabel(task.dueDate)}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'rounded-sm text-[13px] font-semibold text-danger underline-offset-2 hover:underline',
          className,
        )}
      >
        {children}
      </Button>
      {open && (
        <Popover anchor={anchor} label="Reschedule" onLeave={close}>
          {/* Escape anywhere in it closes it (the grid handles its own) */}
          <div
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              close(true);
            }}
          >
            <DateChoices
              value={task.dueDate}
              weekStart={weekStart}
              clearable
              label="Choose a due date"
              onClose={() => close(true)}
              onPick={(iso) => {
                close(true);
                void reschedule(task, iso === '' ? null : iso);
              }}
            />
          </div>
        </Popover>
      )}
    </>
  );
}

/**
 * Bulk-reschedule trigger attached to the Overdue counter: opens `DateChoices` in a popover,
 * fetches all open overdue tasks in the space, and updates their due date via `useBatchTasks`.
 */
export function BulkOverdueReschedule({
  spaceId,
  count,
  className,
}: {
  spaceId: string;
  count: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const weekStart = useWeekStart();
  const api = useApi();
  const batch = useBatchTasks(spaceId);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) anchor.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (anchor.current?.contains(t) || t.closest('[data-date-popover]')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  if (count <= 0) return null;

  const rescheduleAll = async (dueDate: string | null) => {
    setBusy(true);
    try {
      const before = dayBefore(todayLocal());
      const targets: { id: string; version: number }[] = [];
      let cursor: string | null = null;
      do {
        const q = new URLSearchParams({
          status: 'todo,in_progress',
          dueBefore: before,
          limit: '100',
        });
        if (cursor) q.set('cursor', cursor);
        const page = await api.request('GET', `/api/spaces/${spaceId}/tasks?${q.toString()}`, {
          schema: TasksListResponse,
        });
        for (const t of page.items) targets.push({ id: t.id, version: t.version });
        cursor = page.nextCursor;
      } while (cursor);
      if (targets.length === 0) return;
      const res = await batch.mutateAsync({ tasks: targets, action: { kind: 'dueDate', dueDate } });
      if (res.failed.length > 0) {
        showUpdateFailed();
      } else {
        const noun = res.succeeded === 1 ? 'task' : 'tasks';
        showToast(`Rescheduled ${res.succeeded} overdue ${noun}`);
      }
    } catch {
      showUpdateFailed();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        ref={anchor}
        type="button"
        disabled={busy}
        aria-label={`Reschedule ${count} overdue ${count === 1 ? 'task' : 'tasks'}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={cn('gap-1 text-danger', className)}
      >
        <CalendarClock aria-hidden="true" className="size-3.5" />
        Reschedule
      </Button>
      {open && (
        <Popover anchor={anchor} label="Reschedule overdue tasks" onLeave={close}>
          <div
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              close(true);
            }}
          >
            <DateChoices
              value=""
              weekStart={weekStart}
              clearable
              label="Choose a new due date for overdue tasks"
              onClose={() => close(true)}
              onPick={(iso) => {
                close(true);
                void rescheduleAll(iso === '' ? null : iso);
              }}
            />
          </div>
        </Popover>
      )}
    </>
  );
}
