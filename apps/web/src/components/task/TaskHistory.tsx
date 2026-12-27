import { ApiError, RestoredTask, type RevisionSummary, type Task } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuthors } from '../../api/authors.ts';
import { useApi } from '../../api/context.tsx';
import { entityKey } from '../../api/keys.ts';
import { itemsOf } from '../../api/para.ts';
import { refreshTask, useTaskRevisions } from '../../api/task.ts';
import { formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import { showToast, showUpdateFailed } from '../../lib/toast.ts';
import { Button } from '../ui/button.tsx';

const fieldLabels: Record<string, string> = {
  title: 'Title',
  status: 'Status',
  dueDate: 'Due date',
  description: 'Description',
  assigneeId: 'Assignee',
  repeatRule: 'Repeat',
  repeatStart: 'Repeat',
  repeatMode: 'Repeat',
  repeatCount: 'Repeat',
  home: 'Place',
  folderId: 'Place',
  position: 'Order',
  deletedAt: 'Trash',
  archivedAt: 'Archive',
};

/** What a task revision did, in a few words. */
export function describeTaskRevision(r: RevisionSummary): string {
  if (r.kind === 'restore') return 'Restored';
  const fields = [...new Set(r.changedFields.map((f) => fieldLabels[f] ?? f))];
  return fields.length > 0 ? fields.join(', ') : 'Created';
}

/** "Thu 3 Dec, 14:05" (day before month, as everywhere in the app). */
const stamp = (at: string) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `${formatWeekdayDate(todayLocal(d))}, ${time}`;
};

/**
 * The task's revision history (TaskDetail.dc.html "History"): newest first, 100 per page with
 * "Load more"; each row its time, authors and the changed fields. Editors and owners restore an
 * older version (`POST /api/tasks/:id/revisions/:version/restore`, a new version).
 */
export function TaskHistory({
  task,
  canRestore,
  onBack,
}: {
  task: Task;
  canRestore: boolean;
  onBack: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const revisions = useTaskRevisions(task.id, true);
  const author = useAuthors(task.spaceId);
  const [restoring, setRestoring] = useState<number | null>(null);
  const items = itemsOf(revisions.data);

  const restore = (version: number) => {
    setRestoring(version);
    api
      .request('POST', `/api/tasks/${task.id}/revisions/${version}/restore`, {
        body: { baseVersion: task.version },
        schema: RestoredTask,
      })
      .then((t) => {
        qc.setQueryData(entityKey('task', task.id), t);
        showToast(t.movedToInbox ? 'Version restored into the Inbox' : 'Version restored');
        onBack();
      })
      .catch((e: unknown) => {
        const code = e instanceof ApiError ? e.code : '';
        if (code === 'conflict')
          showToast('This task changed meanwhile. Check the latest version and try again.', {
            tone: 'error',
          });
        else if (code === 'use_complete')
          showToast('Use Complete for a repeating task; this version cannot be restored over it.', {
            tone: 'error',
          });
        else showUpdateFailed();
      })
      .finally(() => {
        setRestoring(null);
        void refreshTask(qc, task.spaceId, task.id);
      });
  };

  return (
    <section aria-label="Task history" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-heading">History</h2>
        <Button variant="outline" size="sm" onClick={onBack}>
          Back to task
        </Button>
      </div>
      {revisions.isPending ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : revisions.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm">Couldn’t load the history</p>
          <Button variant="outline" size="sm" onClick={() => void revisions.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <ol className="flex flex-col divide-y divide-border">
          {items.map((r, i) => (
            <li key={r.version} className="flex items-center gap-2 py-2 text-sm">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span className="font-medium">{stamp(r.createdAt)}</span>
                  {i === 0 && <span className="text-xs text-muted">Current</span>}
                </span>
                <span className="text-xs text-muted">
                  {describeTaskRevision(r)}
                  {r.authorIds.length > 0 &&
                    ` · ${r.authorIds.map((id) => author(id).name).join(', ')}`}
                </span>
              </span>
              {canRestore && i > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={restoring !== null}
                  aria-label={`Restore the version of ${stamp(r.createdAt)}`}
                  onClick={() => restore(r.version)}
                >
                  Restore
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
      {revisions.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={revisions.isFetchingNextPage}
          onClick={() => void revisions.fetchNextPage()}
        >
          {revisions.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </section>
  );
}
