import type { TaskTimeLog } from '@organizer/shared';
import { useDocumentTitle } from '../lib/document-title.ts';
import { ArrowLeft, Calendar, Clock, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTask } from '../api/task.ts';
import {
  useCreateTaskTimeLog,
  useDeleteTaskTimeLog,
  useTaskTimeLogs,
  useUpdateTaskTimeLog,
} from '../api/time-logs.ts';
import { TimeLogDialog, type TimeLogSubmitValues } from '../components/task/TimeLogDialog.tsx';
import { useInTopBar } from '../components/TopBarSlot.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatDateFull, formatTime24, todayLocal, useDateTimeFormat } from '../lib/dates.ts';
import { formatRange, nb } from '../lib/format.ts';
import { useCanEdit } from '../lib/role.ts';
import { formatDuration } from '../lib/time-log-calc.ts';
import { TopBarTitle } from './PageHeader.tsx';

function formatLogRange(startedAt: string, endedAt: string): string {
  const s = new Date(startedAt);
  const e = new Date(endedAt);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return `${startedAt} – ${endedAt}`;
  const sDate = formatDateFull(todayLocal(s));
  const eDate = formatDateFull(todayLocal(e));
  const sTime = formatTime24(s);
  const eTime = formatTime24(e);
  if (sDate === eDate) {
    return `${sDate} · ${formatRange(sTime, eTime)}`;
  }
  return formatRange(nb(`${sDate} ${sTime}`), nb(`${eDate} ${eTime}`));
}

export function TaskLogsPage() {
  useDocumentTitle('Task logs');
  useDateTimeFormat();
  const { spaceId = '', taskId = '' } = useParams();
  const taskQ = useTask(taskId);
  const logsQ = useTaskTimeLogs(taskId);
  const canEdit = useCanEdit(spaceId);
  const inTopBar = useInTopBar();
  const createLog = useCreateTaskTimeLog(spaceId, taskId);
  const updateLog = useUpdateTaskTimeLog(spaceId, taskId);
  const deleteLog = useDeleteTaskTimeLog(spaceId, taskId);

  const [dialogState, setDialogState] = useState<
    | { open: false }
    | { open: true; mode: 'create' }
    | { open: true; mode: 'edit'; log: TaskTimeLog }
  >({ open: false });

  const taskTitle = taskQ.data?.title ?? 'Task';
  const logs = logsQ.data?.logs ?? [];
  const totalSeconds = logsQ.data?.totalDurationSeconds ?? 0;

  const handleSave = async (values: TimeLogSubmitValues) => {
    if (!dialogState.open) return;
    if (dialogState.mode === 'create') {
      await createLog.mutateAsync({
        startedAt: values.startedAt,
        endedAt: values.endedAt,
        durationSeconds: values.durationSeconds,
        note: values.note,
      });
    } else {
      await updateLog.mutateAsync({
        logId: dialogState.log.id,
        body: {
          startedAt: values.startedAt,
          endedAt: values.endedAt,
          durationSeconds: values.durationSeconds,
          note: values.note,
        },
      });
    }
    setDialogState({ open: false });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6">
      <TopBarTitle>Time logs · {taskTitle}</TopBarTitle>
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
            <h1 className="sr-only">Time logs · {taskTitle}</h1>
          ) : (
            <h1 className="truncate font-heading text-2xl font-semibold text-heading">
              Time logs · {taskTitle}
            </h1>
          )}
          <p className="flex items-center gap-1.5 text-sm text-muted">
            <Clock aria-hidden="true" className="size-4" />
            <span>Total logged:</span>
            <strong className="font-semibold text-ink">{formatDuration(totalSeconds)}</strong>
          </p>
        </div>

        {canEdit && (
          <Button onClick={() => setDialogState({ open: true, mode: 'create' })}>
            <Plus aria-hidden="true" />
            Add log
          </Button>
        )}
      </div>

      {logsQ.isLoading ? (
        <p className="text-sm text-muted">Loading time logs…</p>
      ) : logsQ.isError ? (
        <p role="alert" className="text-sm text-danger">
          Could not load time logs.
        </p>
      ) : logs.length === 0 ? (
        <div className="rounded-xl border border-border-card bg-surface-raised p-8 text-center">
          <p className="text-sm text-muted">No time logs recorded for this task yet.</p>
        </div>
      ) : (
        <ul aria-label="Time logs" className="flex flex-col gap-3">
          {logs.map((log) => (
            <li
              key={log.id}
              className="flex flex-col gap-2 rounded-xl border border-border-card bg-surface-raised p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-ink">
                    {formatDuration(log.durationSeconds)}
                  </span>
                  <span className="text-xs text-muted">
                    {formatLogRange(log.startedAt, log.endedAt)}
                  </span>
                  {log.eventId && (
                    <Link
                      to={`/s/${spaceId}/calendar/events/${log.eventId}`}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-xs text-primary hover:border-border-strong"
                    >
                      <Calendar aria-hidden="true" className="size-3" />
                      {log.eventTitle ?? 'Calendar event'}
                    </Link>
                  )}
                </div>
                {log.note && <p className="text-sm text-ink">{log.note}</p>}
              </div>

              {canEdit && (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Edit time log"
                    onClick={() => setDialogState({ open: true, mode: 'edit', log })}
                  >
                    <Pencil aria-hidden="true" />
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Delete time log"
                    disabled={deleteLog.isPending}
                    onClick={() => deleteLog.mutate(log.id)}
                  >
                    <Trash2 aria-hidden="true" />
                    Delete
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <TimeLogDialog
        open={dialogState.open}
        mode={dialogState.open ? dialogState.mode : 'create'}
        initial={
          dialogState.open && dialogState.mode === 'edit'
            ? {
                startedAt: dialogState.log.startedAt,
                endedAt: dialogState.log.endedAt,
                durationSeconds: dialogState.log.durationSeconds,
                note: dialogState.log.note,
              }
            : undefined
        }
        busy={createLog.isPending || updateLog.isPending}
        onSave={handleSave}
        onClose={() => setDialogState({ open: false })}
      />
    </div>
  );
}
