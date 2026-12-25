import type { TaskListEntry, TaskStatus } from '@organizer/shared';
import { ArrowDownUp, Repeat } from 'lucide-react';
import { Fragment, useId, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { itemsOf } from '../api/para.ts';
import { useTasksList, useToggleTask, type TaskFilters, type TaskSort } from '../api/tasks.ts';
import { Avatar } from '../components/Avatar.tsx';
import { LoadMore } from '../components/SortableList.tsx';
import { Button } from '../components/ui/button.tsx';
import { Modal } from '../components/ui/dialog.tsx';
import { formatDate, todayLocal } from '../lib/dates.ts';
import { useListPrefs, type SortOrder } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { cn } from '../lib/utils.ts';
import { PageTitle } from './PageHeader.tsx';

// Tasks screen (decision 5, TK-07): status groups, sort, quick filters, the optimistic checkbox.

export const TASKS_PREFS_KEY = 'organizer.tasksList';

const sorts: TaskSort[] = ['due', 'title', 'updated', 'created'];
const sortLabels: Record<TaskSort, string> = {
  due: 'Due date',
  title: 'Title',
  updated: 'Recently updated',
  created: 'Date created',
};
const directionLabels: Record<TaskSort, Record<SortOrder, string>> = {
  due: { asc: 'Soonest', desc: 'Latest' },
  title: { asc: 'A–Z', desc: 'Z–A' },
  updated: { desc: 'Newest', asc: 'Oldest' },
  created: { desc: 'Newest', asc: 'Oldest' },
};
const defaultOrder: Record<TaskSort, SortOrder> = {
  due: 'asc',
  title: 'asc',
  updated: 'desc',
  created: 'desc',
};
export const statusLabels: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

interface TasksPrefs {
  sort: TaskSort;
  order: SortOrder;
  hideDone: boolean;
  view: 'compact' | 'descriptions';
}

function parsePrefs(raw: unknown): TasksPrefs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    sort: sorts.includes(r.sort as TaskSort) ? (r.sort as TaskSort) : 'due',
    order: r.order === 'asc' || r.order === 'desc' ? r.order : 'asc',
    hideDone: r.hideDone === true,
    view: r.view === 'descriptions' ? 'descriptions' : 'compact',
  };
}

export function TasksPage() {
  const { spaceId = '' } = useParams();
  const [prefs, setPrefs] = useListPrefs(TASKS_PREFS_KEY, parsePrefs);
  const [quick, setQuick] = useState({ overdue: false, today: false, mine: false });
  const filters: TaskFilters = {
    ...quick,
    sort: prefs.sort,
    order: prefs.order,
    hideDone: prefs.hideDone,
  };
  const list = useTasksList(spaceId, filters);
  const canEdit = useCanEdit(spaceId);
  const toggle = useToggleTask(spaceId);
  const [asking, setAsking] = useState<TaskListEntry | null>(null);
  const items = itemsOf<TaskListEntry>(list.data);
  const dir = directionLabels[prefs.sort];

  const onCheck = (task: TaskListEntry) => {
    if (task.repeatRule && !task.done && task.repeatMode === 'ask') setAsking(task);
    else toggle.mutate({ task });
  };

  const chip = (label: string, key: keyof typeof quick) => (
    <Button
      variant={quick[key] ? 'secondary' : 'ghost'}
      size="sm"
      aria-pressed={quick[key]}
      onClick={() => setQuick((q) => ({ ...q, [key]: !q[key] }))}
    >
      {label}
    </Button>
  );

  return (
    <>
      <PageTitle>Tasks</PageTitle>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">Sort</span>
          <select
            aria-label="Sort"
            value={prefs.sort}
            onChange={(e) => {
              const sort = e.target.value as TaskSort;
              setPrefs({ sort, order: defaultOrder[sort] });
            }}
            className="rounded-md border border-border-strong bg-surface px-2 py-1 text-sm text-ink"
          >
            {sorts.map((s) => (
              <option key={s} value={s}>
                {sortLabels[s]}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Direction: ${dir[prefs.order]}`}
          onClick={() => setPrefs({ order: prefs.order === 'asc' ? 'desc' : 'asc' })}
        >
          <ArrowDownUp aria-hidden="true" />
          {dir[prefs.order]}
        </Button>
        <div role="group" aria-label="Quick filters" className="flex flex-wrap gap-1">
          {chip('Overdue', 'overdue')}
          {chip('Today', 'today')}
          {chip('Assigned to me', 'mine')}
          <Button
            variant={prefs.hideDone ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={prefs.hideDone}
            onClick={() => setPrefs({ hideDone: !prefs.hideDone })}
          >
            Hide done
          </Button>
        </div>
        <div role="group" aria-label="View" className="ml-auto flex gap-1">
          <Button
            variant={prefs.view === 'compact' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={prefs.view === 'compact'}
            onClick={() => setPrefs({ view: 'compact' })}
          >
            Compact
          </Button>
          <Button
            variant={prefs.view === 'descriptions' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={prefs.view === 'descriptions'}
            onClick={() => setPrefs({ view: 'descriptions' })}
          >
            With descriptions
          </Button>
        </div>
      </div>

      <section aria-label="Tasks" className="mt-4">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the tasks.</p>
            <Button variant="outline" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface-raised px-6 py-12 text-center text-muted">
            No tasks here.
          </p>
        ) : (
          <TaskGroups
            spaceId={spaceId}
            items={items}
            canEdit={canEdit}
            descriptions={prefs.view === 'descriptions'}
            onCheck={onCheck}
          />
        )}
        <LoadMore
          hasMore={list.hasNextPage}
          loading={list.isFetchingNextPage}
          onLoad={() => void list.fetchNextPage()}
        />
      </section>
      <AskDateDialog
        task={asking}
        onClose={() => setAsking(null)}
        onConfirm={(nextDueDate) => {
          if (asking) toggle.mutate({ task: asking, nextDueDate });
          setAsking(null);
        }}
      />
    </>
  );
}

/** Rows with a group header wherever the status changes (the server sorts by status first). */
export function TaskGroups({
  spaceId,
  items,
  canEdit,
  descriptions,
  onCheck,
}: {
  spaceId: string;
  items: TaskListEntry[];
  canEdit: boolean;
  descriptions: boolean;
  onCheck: (t: TaskListEntry) => void;
}) {
  // Group by the status the server sorted by: an optimistic check changes only `done`, so the row
  // stays in place until the refetch.
  const groups: { status: TaskStatus; rows: TaskListEntry[] }[] = [];
  for (const t of items) {
    const last = groups.at(-1);
    if (last && last.status === t.status) last.rows.push(t);
    else groups.push({ status: t.status, rows: [t] });
  }
  return (
    <div className="flex flex-col gap-6">
      {groups.map((g, i) => (
        <Fragment key={`${g.status}-${i}`}>
          <div>
            <h2 className="mb-2 text-sm font-semibold text-heading">
              {statusLabels[g.status]}{' '}
              <span className="font-normal text-muted">{g.rows.length}</span>
            </h2>
            <ul
              aria-label={statusLabels[g.status]}
              className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface-raised"
            >
              {g.rows.map((t) => (
                <TaskRow
                  key={t.id}
                  spaceId={spaceId}
                  task={t}
                  canEdit={canEdit}
                  descriptions={descriptions}
                  onCheck={onCheck}
                />
              ))}
            </ul>
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function TaskRow({
  spaceId,
  task,
  canEdit,
  descriptions,
  onCheck,
}: {
  spaceId: string;
  task: TaskListEntry;
  canEdit: boolean;
  descriptions: boolean;
  onCheck: (t: TaskListEntry) => void;
}) {
  // The query cache notifies a tick later; the checkbox flips in the click's own event and follows
  // the cached row again as soon as that changes (the optimistic flip, a refetch or a rollback).
  const [local, setLocal] = useState<{ row: TaskListEntry; done: boolean } | null>(null);
  if (local !== null && local.row !== task) setLocal(null);
  const checked = local !== null && local.row === task ? local.done : task.done;
  const overdue = !task.done && task.dueDate !== null && task.dueDate < todayLocal();
  const place =
    task.homePath.length > 0
      ? task.homePath.map((f) => f.title).join(' / ')
      : task.home === 'inbox'
        ? 'Inbox'
        : 'Resources';
  return (
    <li className="flex min-h-11 items-start gap-3 px-3 py-2">
      {canEdit ? (
        <input
          type="checkbox"
          className="mt-1 size-4"
          checked={checked}
          aria-label={`Done: ${task.title}`}
          onChange={() => {
            if (!task.repeatRule || task.done || task.repeatMode !== 'ask')
              setLocal({ row: task, done: !task.done });
            onCheck(task);
          }}
        />
      ) : (
        <span className="sr-only">{task.done ? 'Done' : 'Not done'}</span>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2">
          <Link
            to={`/s/${spaceId}/tasks/${task.id}`}
            className={cn(
              'min-w-0 truncate text-sm hover:underline',
              task.done && 'text-muted line-through',
            )}
          >
            {task.title}
          </Link>
          {task.repeatRule && (
            <Repeat aria-label="Repeats" className="size-3 shrink-0 text-muted" />
          )}
          {task.links.length > 0 ? (
            task.links.map((l) => (
              <Link
                key={l.id}
                to={`/s/${spaceId}/${l.kind === 'project' ? 'projects' : 'areas'}/${l.id}`}
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-ink hover:border-border-strong"
              >
                {l.title}
              </Link>
            ))
          ) : (
            <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-xs text-muted">
              {place}
            </span>
          )}
        </div>
        {descriptions && task.description !== '' && (
          <p className="line-clamp-2 text-xs whitespace-pre-line text-muted">{task.description}</p>
        )}
      </div>
      {task.dueDate && (
        <span
          className={cn('shrink-0 text-xs', overdue ? 'font-medium text-danger' : 'text-muted')}
        >
          {overdue ? 'Overdue · ' : ''}
          {formatDate(task.dueDate)}
        </span>
      )}
      {task.assignee && (
        <span title={task.assignee.name}>
          <Avatar name={task.assignee.name} url={task.assignee.avatarUrl} />
        </span>
      )}
    </li>
  );
}

/** Routine mode "Ask me": choose the next due date before completing (TK-10). */
export function AskDateDialog({
  task,
  onClose,
  onConfirm,
}: {
  task: Pick<TaskListEntry, 'id' | 'title'> | null;
  onClose: () => void;
  onConfirm: (nextDueDate: string | null) => void;
}) {
  const id = useId();
  const [date, setDate] = useState('');
  const close = () => {
    setDate('');
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onConfirm(date === '' ? null : date);
    setDate('');
  };
  return (
    <Modal
      open={task !== null}
      onOpenChange={(o) => !o && close()}
      title="Next due date"
      description={`When is “${task?.title ?? ''}” due next? Leave empty for no date.`}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <label htmlFor={id} className="text-sm font-medium">
          Next due date
        </label>
        <input
          id={id}
          type="date"
          value={date}
          min={todayLocal()}
          onChange={(e) => setDate(e.target.value)}
          className="rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-ink"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit">Complete</Button>
        </div>
      </form>
    </Modal>
  );
}
