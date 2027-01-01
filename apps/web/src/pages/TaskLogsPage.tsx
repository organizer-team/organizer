import type { TaskLogEntry } from '@organizer/shared';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTask } from '../api/task.ts';
import {
  useCloseTaskPeriod,
  useCompleteTask,
  useCreateTaskLogTime,
  useDeleteTaskLog,
  useStartTaskTimer,
  useStopTaskTimer,
  useTaskLog,
  useUndoTaskLog,
  useUpdateTaskLog,
} from '../api/time-logs.ts';
import { AskDateDialog, statusLabels } from '../components/task/AskDateDialog.tsx';
import { TimeLogDialog, type TimeLogSubmitValues } from '../components/task/TimeLogDialog.tsx';
import { useInTopBar } from '../components/TopBarSlot.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatDateFull, formatTime24, todayLocal, useDateTimeFormat } from '../lib/dates.ts';
import { useDocumentTitle } from '../lib/document-title.ts';
import { formatRange, nb } from '../lib/format.ts';
import { useCanEdit } from '../lib/role.ts';
import { formatDuration } from '../lib/time-log-calc.ts';
import { TopBarTitle } from './PageHeader.tsx';

function formatLogRange(startedAt: string, endedAt: string | null): string {
  const s = new Date(startedAt);
  if (Number.isNaN(s.getTime())) return endedAt ? `${startedAt} – ${endedAt}` : startedAt;
  const sDate = formatDateFull(todayLocal(s));
  const sTime = formatTime24(s);
  if (!endedAt) return `${sDate} · ${sTime} – running`;
  const e = new Date(endedAt);
  if (Number.isNaN(e.getTime())) return `${startedAt} – ${endedAt}`;
  const eDate = formatDateFull(todayLocal(e));
  const eTime = formatTime24(e);
  if (sDate === eDate) {
    return `${sDate} · ${formatRange(sTime, eTime)}`;
  }
  return formatRange(nb(`${sDate} ${sTime}`), nb(`${eDate} ${eTime}`));
}

function formatInstant(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${formatDateFull(todayLocal(d))} · ${formatTime24(d)}`;
}

export function TaskLogsPage() {
  useDocumentTitle('Task journal');
  useDateTimeFormat();
  const { spaceId = '', taskId = '' } = useParams();
  const taskQ = useTask(taskId);
  const logQ = useTaskLog(taskId);
  const canEdit = useCanEdit(spaceId);
  const inTopBar = useInTopBar();
  const createTime = useCreateTaskLogTime(spaceId, taskId);
  const updateEntry = useUpdateTaskLog(spaceId, taskId);
  const deleteEntry = useDeleteTaskLog(spaceId, taskId);
  const startTimer = useStartTaskTimer(spaceId, taskId);
  const stopTimer = useStopTaskTimer(spaceId, taskId);
  const completeTask = useCompleteTask(spaceId, taskId);
  const closePeriod = useCloseTaskPeriod(spaceId, taskId);
  const undoEntry = useUndoTaskLog(spaceId, taskId);

  const [dialogState, setDialogState] = useState<
    | { open: false }
    | { open: true; mode: 'create' }
    | { open: true; mode: 'edit'; entry: TaskLogEntry }
  >({ open: false });
  const [askingClose, setAskingClose] = useState(false);

  const task = taskQ.data;
  const taskTitle = task?.title ?? 'Task';
  const entries = logQ.data?.entries ?? [];
  const stats = logQ.data?.stats ?? {
    completions: 0,
    lastCompletedAt: null,
    totalSeconds: 0,
    unlinkedSeconds: 0,
  };
  const runningTimer = entries.find((e) => e.kind === 'time' && e.endedAt === null) ?? null;

  const handleSave = async (values: TimeLogSubmitValues) => {
    if (!dialogState.open) return;
    if (dialogState.mode === 'create') {
      await createTime.mutateAsync({
        startedAt: values.startedAt,
        endedAt: values.endedAt,
        note: values.note,
      });
    } else {
      await updateEntry.mutateAsync({
        logId: dialogState.entry.id,
        body: {
          startedAt: values.startedAt,
          endedAt: values.endedAt,
          note: values.note,
        },
      });
    }
    setDialogState({ open: false });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6">
      <TopBarTitle>Task journal · {taskTitle}</TopBarTitle>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            to={`/s/${spaceId}/tasks/${taskId}`}
            className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            Back to task
          </Link>
          {inTopBar ? (
            <h1 className="sr-only">Task journal · {taskTitle}</h1>
          ) : (
            <h1 className="truncate font-heading text-2xl font-semibold text-heading">
              Task journal · {taskTitle}
            </h1>
          )}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Clock aria-hidden="true" className="size-4" />
              <span>Total logged:</span>
              <strong className="font-semibold text-ink">
                {formatDuration(stats.totalSeconds)}
              </strong>
            </span>
            {stats.unlinkedSeconds > 0 && (
              <span>Unlinked: {formatDuration(stats.unlinkedSeconds)}</span>
            )}
            <span>
              Completions: <strong className="font-semibold text-ink">{stats.completions}</strong>
            </span>
          </p>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            {runningTimer ? (
              <Button
                variant="danger"
                disabled={stopTimer.isPending}
                onClick={() => stopTimer.mutate({ entryId: runningTimer.id })}
              >
                <Square aria-hidden="true" />
                Stop timer
              </Button>
            ) : (
              <Button
                variant="secondary"
                disabled={startTimer.isPending}
                onClick={() => startTimer.mutate()}
              >
                <Play aria-hidden="true" />
                Start timer
              </Button>
            )}
            {task?.repeatRule && (
              <>
                <Button
                  variant="secondary"
                  disabled={completeTask.isPending}
                  onClick={() => completeTask.mutate({ baseVersion: task.version })}
                >
                  <CheckCircle2 aria-hidden="true" />
                  Complete
                </Button>
                <Button
                  variant="secondary"
                  disabled={closePeriod.isPending}
                  onClick={() => {
                    if (task.repeatMode === 'ask') setAskingClose(true);
                    else closePeriod.mutate({ baseVersion: task.version });
                  }}
                >
                  Close period
                </Button>
              </>
            )}
            <Button onClick={() => setDialogState({ open: true, mode: 'create' })}>
              <Plus aria-hidden="true" />
              Add time
            </Button>
          </div>
        )}
      </div>

      {logQ.isLoading ? (
        <p className="text-sm text-muted">Loading journal…</p>
      ) : logQ.isError ? (
        <p role="alert" className="text-sm text-danger">
          Could not load task journal.
        </p>
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-border-card bg-surface-raised p-8 text-center">
          <p className="text-sm text-muted">No journal entries recorded for this task yet.</p>
        </div>
      ) : (
        <ul aria-label="Task journal" className="flex flex-col gap-3">
          {entries.map((entry) => {
            const voided = entry.voidedAt !== null;
            return (
              <li
                key={entry.id}
                className="flex flex-col gap-2 rounded-xl border border-border-card bg-surface-raised p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  {entry.kind === 'time' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {entry.durationSeconds !== null
                          ? formatDuration(entry.durationSeconds)
                          : 'Running'}
                      </span>
                      {entry.startedAt && (
                        <span className="text-xs text-muted">
                          {formatLogRange(entry.startedAt, entry.endedAt)}
                        </span>
                      )}
                      {entry.eventId && (
                        <Link
                          to={`/s/${spaceId}/calendar/events/${entry.eventId}`}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-xs text-primary hover:border-border-strong"
                        >
                          <Calendar aria-hidden="true" className="size-3" />
                          Calendar event
                        </Link>
                      )}
                    </div>
                  )}

                  {entry.kind === 'status' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink">
                        Status: {entry.fromStatus ? statusLabels[entry.fromStatus] : '—'} →{' '}
                        {entry.toStatus ? statusLabels[entry.toStatus] : '—'}
                      </span>
                      <span className="text-xs text-muted">{formatInstant(entry.occurredAt)}</span>
                    </div>
                  )}

                  {entry.kind === 'completion' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={
                          voided
                            ? 'text-sm font-semibold text-muted line-through'
                            : 'text-sm font-semibold text-ink'
                        }
                      >
                        Completed{entry.dueDate ? ` (due ${entry.dueDate})` : ''}
                      </span>
                      <span className="text-xs text-muted">{formatInstant(entry.occurredAt)}</span>
                      {voided && <span className="text-xs text-muted">(voided)</span>}
                    </div>
                  )}

                  {entry.kind === 'period_closed' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={
                          voided
                            ? 'text-sm font-semibold text-muted line-through'
                            : 'text-sm font-semibold text-ink'
                        }
                      >
                        Period closed ({entry.dueDate ?? '—'} → {entry.nextDueDate ?? 'ended'})
                      </span>
                      <span className="text-xs text-muted">{formatInstant(entry.occurredAt)}</span>
                      {voided && <span className="text-xs text-muted">(undone)</span>}
                    </div>
                  )}

                  {entry.note && <p className="text-sm text-ink">{entry.note}</p>}
                </div>

                {canEdit && (
                  <div className="flex shrink-0 items-center gap-1">
                    {entry.kind === 'time' && entry.endedAt !== null && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Edit time entry"
                        onClick={() => setDialogState({ open: true, mode: 'edit', entry })}
                      >
                        <Pencil aria-hidden="true" />
                        Edit
                      </Button>
                    )}
                    {entry.kind === 'time' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Delete time entry"
                        disabled={deleteEntry.isPending}
                        onClick={() => deleteEntry.mutate(entry.id)}
                      >
                        <Trash2 aria-hidden="true" />
                        Delete
                      </Button>
                    )}
                    {(entry.kind === 'completion' || entry.kind === 'period_closed') && !voided && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Undo"
                        disabled={undoEntry.isPending}
                        onClick={() =>
                          undoEntry.mutate({
                            entryId: entry.id,
                            body:
                              entry.kind === 'period_closed' && task
                                ? { baseVersion: task.version }
                                : undefined,
                          })
                        }
                      >
                        <RotateCcw aria-hidden="true" />
                        Undo
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <TimeLogDialog
        open={dialogState.open}
        mode={dialogState.open ? dialogState.mode : 'create'}
        initial={
          dialogState.open && dialogState.mode === 'edit'
            ? {
                startedAt: dialogState.entry.startedAt ?? undefined,
                endedAt: dialogState.entry.endedAt ?? undefined,
                durationSeconds: dialogState.entry.durationSeconds ?? undefined,
                note: dialogState.entry.note,
              }
            : undefined
        }
        busy={createTime.isPending || updateEntry.isPending}
        onSave={handleSave}
        onClose={() => setDialogState({ open: false })}
      />

      <AskDateDialog
        task={askingClose && task ? task : null}
        onClose={() => setAskingClose(false)}
        onConfirm={(nextDue) => {
          setAskingClose(false);
          if (task) {
            closePeriod.mutate({
              baseVersion: task.version,
              ...(nextDue !== undefined ? { nextDue } : {}),
            });
          }
        }}
      />
    </div>
  );
}
