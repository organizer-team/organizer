import type { TaskListEntry, TaskStatus } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { ArrowDownUp, MoreHorizontal, Repeat } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { itemsOf } from '../api/para.ts';
import { useSetTaskStatus } from '../api/task.ts';
import { useTasksList, useToggleTask, type TaskFilters, type TaskSort } from '../api/tasks.ts';
import { Avatar } from '../components/Avatar.tsx';
import { LoadMore } from '../components/SortableList.tsx';
import { AskDateDialog, statusLabels } from '../components/task/AskDateDialog.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import { Button, pillClass, segmentedGroup, segmentedItem } from '../components/ui/button.tsx';
import { formatDate, todayLocal } from '../lib/dates.ts';
import { useListPrefs, type SortOrder } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { cn } from '../lib/utils.ts';
import { PageHeader } from './PageHeader.tsx';

// Tasks screen (decision 5, TK-07): status groups, sort, quick filters, the optimistic checkbox, the
// quick add row and the task panel beside the list.

export { AskDateDialog, statusLabels };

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
  const navigate = useNavigate();
  const base = `/s/${spaceId}/tasks`;
  const link = usePanelLink(base);

  const onCheck = (task: TaskListEntry) => {
    if (task.repeatRule && !task.done && task.repeatMode === 'ask') setAsking(task);
    else toggle.mutate({ task });
  };

  const chip = (label: string, key: keyof typeof quick) => (
    <button
      type="button"
      className={pillClass(quick[key])}
      aria-pressed={quick[key]}
      onClick={() => setQuick((q) => ({ ...q, [key]: !q[key] }))}
    >
      {label}
    </button>
  );

  return (
    <PanelLayout base={base}>
      <PageHeader title="Tasks" />
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">Sort</span>
          <select
            aria-label="Sort"
            value={prefs.sort}
            onChange={(e) => {
              const sort = e.target.value as TaskSort;
              setPrefs({ sort, order: defaultOrder[sort] });
            }}
            className="h-9 rounded-lg border border-border-strong bg-surface-raised px-3 text-sm text-ink"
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
        <div role="group" aria-label="Quick filters" className="flex flex-wrap gap-2">
          {chip('Overdue', 'overdue')}
          {chip('Today', 'today')}
          {chip('Assigned to me', 'mine')}
          <button
            type="button"
            className={pillClass(prefs.hideDone)}
            aria-pressed={prefs.hideDone}
            onClick={() => setPrefs({ hideDone: !prefs.hideDone })}
          >
            Hide done
          </button>
        </div>
        <div role="group" aria-label="View" className={cn('ml-auto', segmentedGroup)}>
          <button
            type="button"
            className={segmentedItem(prefs.view === 'compact')}
            aria-pressed={prefs.view === 'compact'}
            onClick={() => setPrefs({ view: 'compact' })}
          >
            Compact
          </button>
          <button
            type="button"
            className={segmentedItem(prefs.view === 'descriptions')}
            aria-pressed={prefs.view === 'descriptions'}
            onClick={() => setPrefs({ view: 'descriptions' })}
          >
            With descriptions
          </button>
        </div>
      </div>

      {canEdit && (
        <div className="mt-4">
          <QuickAddTask
            spaceId={spaceId}
            defaults={quick.today ? { dueDate: todayLocal() } : {}}
            onOpen={(t) => {
              const l = link(t.id);
              void navigate(l.to, { state: l.state, replace: l.replace });
            }}
          />
        </div>
      )}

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
          <p className="rounded-xl border border-border-card bg-surface-raised px-6 py-12 text-center text-muted">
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
    </PanelLayout>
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
  const link = usePanelLink(`/s/${spaceId}/tasks`);
  const setStatus = useSetTaskStatus(spaceId);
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
            <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">
              {statusLabels[g.status]} <span className="font-normal">{g.rows.length}</span>
            </h2>
            <ul
              aria-label={statusLabels[g.status]}
              className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
            >
              {g.rows.map((t) => (
                <TaskRow
                  key={t.id}
                  spaceId={spaceId}
                  task={t}
                  canEdit={canEdit}
                  descriptions={descriptions}
                  onCheck={onCheck}
                  link={link(t.id)}
                  menu={
                    canEdit ? (
                      <TaskRowMenu
                        title={t.title}
                        status={t.status}
                        onStatus={(status) =>
                          setStatus.mutate({ id: t.id, version: t.version, status })
                        }
                      />
                    ) : null
                  }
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
  link,
  menu,
}: {
  spaceId: string;
  task: TaskListEntry;
  canEdit: boolean;
  descriptions: boolean;
  onCheck: (t: TaskListEntry) => void;
  link: ReturnType<ReturnType<typeof usePanelLink>>;
  menu: ReactNode;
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
    <li className="flex min-h-[52px] items-start gap-3 px-4 py-2.5">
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
            to={link.to}
            state={link.state}
            replace={link.replace}
            data-task-link={task.id}
            className={cn(
              'min-w-0 truncate text-[15px] hover:underline',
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
                className="shrink-0 rounded-md bg-plum-soft px-2 py-0.5 text-xs text-on-plum-soft hover:underline"
              >
                {l.title}
              </Link>
            ))
          ) : (
            <span className="shrink-0 rounded-md bg-plum-soft px-2 py-0.5 text-xs text-on-plum-soft">
              {place}
            </span>
          )}
        </div>
        {descriptions && task.description !== '' && (
          <p className="line-clamp-2 text-[13px] whitespace-pre-line text-muted">
            {task.description}
          </p>
        )}
      </div>
      {task.dueDate && (
        <span
          className={cn(
            'shrink-0 text-[13px]',
            overdue ? 'font-semibold text-danger' : 'text-muted',
          )}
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
      {menu}
    </li>
  );
}

/**
 * A task row's menu: the statuses other than the current one (Done is the checkbox, so a done task
 * offers To do and In progress), and on project and area pages "Remove from project/area".
 */
export function TaskRowMenu({
  title,
  status,
  onStatus,
  onRemove,
  removeLabel,
}: {
  title: string;
  status: TaskStatus;
  onStatus: (s: TaskStatus) => void;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  const item =
    'cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface';
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Actions for ${title}`}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          className="z-50 min-w-44 rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg"
        >
          {status !== 'todo' && (
            <Menu.Item className={item} onSelect={() => onStatus('todo')}>
              Mark as To do
            </Menu.Item>
          )}
          {status !== 'in_progress' && (
            <Menu.Item className={item} onSelect={() => onStatus('in_progress')}>
              Mark as In progress
            </Menu.Item>
          )}
          {onRemove && (
            <Menu.Item className={item} onSelect={onRemove}>
              {removeLabel}
            </Menu.Item>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
