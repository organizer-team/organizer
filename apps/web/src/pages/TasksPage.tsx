import { InInboxMarker } from '../components/item/InInboxMarker.tsx';
import { OverdueButton } from '../components/task/OverdueReschedule.tsx';
import { useOptionalSendTo, useSendToShortcut } from '../components/SendToProvider.tsx';
import { useHighlightItem } from '../lib/highlight.ts';
import type { SendableItem } from '../lib/send-to.ts';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import type { TaskListEntry, TaskStatus } from '@organizer/shared';
import { ArrowDownUp, MoreHorizontal } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { homeChipLabel } from '../api/storage.ts';
import { useMe } from '../api/hooks.ts';
import { itemsOf, useCounts, useMembers, useProjectsList } from '../api/para.ts';
import { useSetTaskStatus } from '../api/task.ts';
import { useTasksList, useToggleTask, type TaskFilters, type TaskSort } from '../api/tasks.ts';
import { Avatar } from '../components/Avatar.tsx';
import { LoadMore } from '../components/SortableList.tsx';
import { AskDateDialog, statusLabels } from '../components/task/AskDateDialog.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import { Button, pillClass, segmentedGroup, segmentedItem } from '../components/ui/button.tsx';
import {
  ActionMenu,
  ActionMenuItem,
  FilterMenu,
  SortMenu,
  type FilterOption,
} from '../components/ui/menus.tsx';
import { formatDate, formatDue, todayLocal } from '../lib/dates.ts';
import { useListPrefs, type SortOrder } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { FitChips } from '../components/ui/fit-chips.tsx';
import { rowControl, rowPadX, rowTap, rowTarget } from '../components/ui/row.tsx';
import { cn } from '../lib/utils.ts';
import { FilterBar, showResults } from '../components/ui/filter-sheet.tsx';
import { NewButton } from '../components/ui/new-button.tsx';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';
import { Checkbox } from '../components/ui/field.tsx';

// Tasks screen (decision 5, TK-07): status groups, sort, filters (Overdue / Today toggles and the
// Status, Assignee, Project dropdowns), the optimistic checkbox, the quick add row and the task card
// (an overlay sheet).

export { AskDateDialog, statusLabels };

/** The settings of one space's Tasks view (assignees and the project belong to that space). */
export const tasksPrefsKey = (spaceId: string) => `organizer.tasksList.${spaceId}`;
/** The old device-wide key: read once as the fallback of a space that has no setting yet. */
export const LEGACY_TASKS_PREFS_KEY = 'organizer.tasksList';
const specialAssignees = ['me', 'none', 'former'];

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
  view: 'compact' | 'descriptions';
  /** Status ▾ (empty: all). "Hide done" is To do + In progress. */
  statuses: TaskStatus[];
  /** Assignee ▾: user ids, `me`, `none`, `former` (empty: anyone). */
  assignees: string[];
  /** Project ▾ (null: any). */
  projectId: string | null;
}

const statusValues: TaskStatus[] = ['todo', 'in_progress', 'done'];

function parsePrefs(raw: unknown): TasksPrefs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const statuses = Array.isArray(r.statuses)
    ? statusValues.filter((s) => (r.statuses as unknown[]).includes(s))
    : // the old "Hide done" toggle
      r.hideDone === true
      ? (['todo', 'in_progress'] as TaskStatus[])
      : [];
  return {
    sort: sorts.includes(r.sort as TaskSort) ? (r.sort as TaskSort) : 'due',
    order: r.order === 'asc' || r.order === 'desc' ? r.order : 'asc',
    view: r.view === 'descriptions' ? 'descriptions' : 'compact',
    statuses: statuses.length === 3 ? [] : statuses,
    assignees: Array.isArray(r.assignees)
      ? (r.assignees as unknown[]).filter((v): v is string => typeof v === 'string').slice(0, 50)
      : [],
    projectId: typeof r.projectId === 'string' ? r.projectId : null,
  };
}

export function TasksPage() {
  const { spaceId = '' } = useParams();
  // keyed: another space reads its own settings
  return <TasksContent key={spaceId} spaceId={spaceId} />;
}

function readLegacyPrefs(spaceId: string): TasksPrefs | null {
  try {
    const own = localStorage.getItem(tasksPrefsKey(spaceId));
    if (own !== null) return null;
    const legacy = localStorage.getItem(LEGACY_TASKS_PREFS_KEY);
    return legacy === null ? null : parsePrefs(JSON.parse(legacy) as unknown);
  } catch {
    return null;
  }
}

function TasksContent({ spaceId }: { spaceId: string }) {
  const [legacy] = useState(() => readLegacyPrefs(spaceId));
  const [prefs, setPrefs] = useListPrefs(tasksPrefsKey(spaceId), (raw) =>
    raw === null && legacy ? legacy : parsePrefs(raw),
  );
  const [quick, setQuick] = useState({ overdue: false, today: false });
  const narrow = useNarrow();
  const me = useMe();
  const members = useMembers(spaceId);
  const counts = useCounts(spaceId);
  const projects = useProjectsList(spaceId, { status: 'active', sort: 'title', order: 'asc' });
  const projectList = itemsOf(projects.data);
  // a stored project that is no longer active in this space: the filter is dropped
  const projectGone =
    prefs.projectId !== null &&
    projects.isSuccess &&
    !projects.hasNextPage &&
    !projectList.some((p) => p.id === prefs.projectId);
  useEffect(() => {
    if (projectGone) setPrefs({ projectId: null });
  }, [projectGone, setPrefs]);
  // stored assignee ids that are not current members of this space are dropped
  const memberIds = members.isSuccess ? new Set(members.data.map((m) => m.userId)) : null;
  const assignees = memberIds
    ? prefs.assignees.filter((a) => specialAssignees.includes(a) || memberIds.has(a))
    : prefs.assignees;
  const assigneesGone = assignees.length !== prefs.assignees.length;
  useEffect(() => {
    if (assigneesGone) setPrefs({ assignees });
  });
  const filters: TaskFilters = {
    ...quick,
    sort: prefs.sort,
    order: prefs.order,
    statuses: prefs.statuses,
    assignees,
    projectId: projectGone ? null : prefs.projectId,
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
  const filtered =
    quick.overdue ||
    quick.today ||
    prefs.statuses.length > 0 ||
    assignees.length > 0 ||
    filters.projectId !== null;
  const clearFilters = () => {
    setQuick({ overdue: false, today: false });
    setPrefs({ statuses: [], assignees: [], projectId: null });
  };
  const openCount = items.filter((t) => t.status !== 'done').length;

  const myId = me.data?.id;
  const mine = assignees.length === 1 && assignees[0] === 'me';
  const assigneeOptions: FilterOption[] = [
    { value: 'me', label: 'Me' },
    { value: 'none', label: 'Unassigned' },
    ...(members.data ?? [])
      .filter((m) => m.userId !== myId)
      .map((m) => ({ value: m.userId, label: m.name })),
    { value: 'former', label: 'Former members' },
  ];

  const onCheck = (task: TaskListEntry) => {
    if (task.repeatRule && !task.done && task.repeatMode === 'ask') setAsking(task);
    else toggle.mutate({ task });
  };

  const chip = (label: string, key: keyof typeof quick, count: number | undefined) => (
    <Button
      variant={null}
      size={null}
      type="button"
      className={pillClass(quick[key])}
      aria-pressed={quick[key]}
      onClick={() => setQuick((q) => ({ ...q, [key]: !q[key] }))}
    >
      {label}
      {count !== undefined && ` · ${count}`}
    </Button>
  );

  return (
    <PanelLayout base={base}>
      <Page width="wide">
        <PageHeader
          title="Tasks"
          actions={
            <NewButton
              label="New task"
              canEdit={canEdit}
              onClick={() => void navigate(`${base}/new`, { state: { panel: true } })}
            />
          }
        />
        {narrow ? (
          <FilterBar
            sections={[
              {
                kind: 'choice',
                id: 'sort',
                label: 'Sort by',
                options: sorts.map((v) => ({ value: v, label: sortLabels[v] })),
                value: prefs.sort,
                onChange: (v) => {
                  const sort = v as TaskSort;
                  setPrefs({ sort, order: defaultOrder[sort] });
                },
              },
              {
                kind: 'choice',
                id: 'order',
                label: 'Order',
                options: (['asc', 'desc'] as const).map((o) => ({ value: o, label: dir[o] })),
                value: prefs.order,
                onChange: (v) => setPrefs({ order: v as SortOrder }),
              },
              {
                kind: 'choice',
                id: 'view',
                label: 'View',
                options: [
                  { value: 'compact', label: 'Compact' },
                  { value: 'descriptions', label: 'With descriptions' },
                ],
                value: prefs.view,
                onChange: (v) => setPrefs({ view: v as TasksPrefs['view'] }),
              },
              {
                kind: 'toggles',
                id: 'quick',
                label: 'Quick filters',
                items: [
                  {
                    id: 'overdue',
                    label: 'Overdue',
                    on: quick.overdue,
                    count: counts.data?.tasksOverdue,
                    onChange: (on) => setQuick((q) => ({ ...q, overdue: on })),
                  },
                  {
                    id: 'today',
                    label: 'Today',
                    on: quick.today,
                    count: counts.data?.tasksToday,
                    onChange: (on) => setQuick((q) => ({ ...q, today: on })),
                  },
                  {
                    id: 'mine',
                    label: 'Assigned to me',
                    on: mine,
                    onChange: (on) => setPrefs({ assignees: on ? ['me'] : [] }),
                  },
                ],
              },
              {
                kind: 'multi',
                id: 'status',
                label: 'Status',
                options: statusValues.map((v) => ({ value: v, label: statusLabels[v] })),
                selected: prefs.statuses,
                onChange: (v) =>
                  setPrefs({
                    statuses: v.length === 3 ? [] : statusValues.filter((x) => v.includes(x)),
                  }),
              },
              {
                kind: 'multi',
                id: 'assignee',
                label: 'Assignee',
                options: assigneeOptions,
                selected: assignees,
                onChange: (a) => setPrefs({ assignees: a }),
                // "Assigned to me" is its own chip
                ...(mine ? { chips: [] } : {}),
              },
              {
                kind: 'multi',
                id: 'project',
                label: 'Project',
                options: projectList.map((p) => ({ value: p.id, label: p.title })),
                selected: filters.projectId ? [filters.projectId] : [],
                // one project at a time: the newest pick wins
                onChange: (v) => setPrefs({ projectId: v.at(-1) ?? null }),
                empty: projects.isPending ? 'Loading…' : 'No active projects.',
              },
            ]}
            onReset={clearFilters}
            resultLabel={showResults(
              list.isSuccess ? items.length : undefined,
              ['task', 'tasks'],
              !list.hasNextPage,
            )}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <SortMenu
                sorts={sorts}
                labels={sortLabels}
                value={prefs.sort}
                onSort={(sort) => setPrefs({ sort, order: defaultOrder[sort] })}
                direction={{
                  value: prefs.order,
                  labels: dir,
                  onChange: (order) => setPrefs({ order }),
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Direction: ${dir[prefs.order]}`}
                onClick={() => setPrefs({ order: prefs.order === 'asc' ? 'desc' : 'asc' })}
              >
                <ArrowDownUp aria-hidden="true" />
                {dir[prefs.order]}
              </Button>
              <div role="group" aria-label="View" className={cn('ml-auto', segmentedGroup)}>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className={segmentedItem(prefs.view === 'compact')}
                  aria-pressed={prefs.view === 'compact'}
                  onClick={() => setPrefs({ view: 'compact' })}
                >
                  Compact
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className={segmentedItem(prefs.view === 'descriptions')}
                  aria-pressed={prefs.view === 'descriptions'}
                  onClick={() => setPrefs({ view: 'descriptions' })}
                >
                  With descriptions
                </Button>
              </div>
            </div>
            <div
              role="group"
              aria-label="Filters"
              className="mt-3 flex flex-wrap items-center gap-2"
            >
              {chip('Overdue', 'overdue', counts.data?.tasksOverdue)}
              {chip('Today', 'today', counts.data?.tasksToday)}
              <Button
                variant={null}
                size={null}
                type="button"
                className={pillClass(mine)}
                aria-pressed={mine}
                onClick={() => setPrefs({ assignees: mine ? [] : ['me'] })}
              >
                Assigned to me
              </Button>
              <span aria-hidden="true" className="mx-1 h-[22px] w-px bg-border" />
              <FilterMenu
                name="Status"
                multiple
                options={statusValues.map((v) => ({ value: v, label: statusLabels[v] }))}
                selected={prefs.statuses}
                onChange={(v) =>
                  setPrefs({
                    statuses: v.length === 3 ? [] : statusValues.filter((s) => v.includes(s)),
                  })
                }
              />
              <FilterMenu
                name="Assignee"
                multiple
                options={assigneeOptions}
                selected={assignees}
                onChange={(assignees) => setPrefs({ assignees })}
              />
              <FilterMenu
                name="Project"
                options={projectList.map((p) => ({ value: p.id, label: p.title }))}
                selected={filters.projectId ? [filters.projectId] : []}
                onChange={(v) => setPrefs({ projectId: v[0] ?? null })}
                empty={projects.isPending ? 'Loading…' : 'No active projects.'}
              />
              {filtered && (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  Clear
                </Button>
              )}
            </div>
          </>
        )}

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
              <Button variant="secondary" onClick={() => void list.refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              {openCount === 0 && (
                <div
                  role="status"
                  className="mb-6 flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-10 text-center text-muted"
                >
                  <p>No open tasks</p>
                  {filtered && (
                    <Button variant="secondary" size="sm" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  )}
                </div>
              )}
              {items.length > 0 && (
                <TaskGroups
                  spaceId={spaceId}
                  items={items}
                  canEdit={canEdit}
                  descriptions={prefs.view === 'descriptions'}
                  onCheck={onCheck}
                />
              )}
            </>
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
      </Page>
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
  const itemMenu = useItemMenu(spaceId);
  const sendTo = useOptionalSendTo();
  const [activeId, setActiveId] = useState<string | null>(null);
  const sendableTask = (t: TaskListEntry): SendableItem => ({
    type: 'task',
    id: t.id,
    title: t.title,
    version: t.version,
    home: t.home,
    folderId: t.folderId,
    date: t.dueDate,
  });
  useSendToShortcut({
    canEdit,
    getItems: () => {
      const hit = items.find((t) => t.id === activeId);
      return hit ? [sendableTask(hit)] : [];
    },
  });
  const groups: { status: TaskStatus; rows: TaskListEntry[] }[] = [];
  for (const t of items) {
    const last = groups.at(-1);
    if (last && last.status === t.status) last.rows.push(t);
    else groups.push({ status: t.status, rows: [t] });
  }
  return (
    <div className="flex flex-col gap-6">
      {itemMenu.dialog}
      {groups.map((g, i) => (
        <Fragment key={`${g.status}-${i}`}>
          <div>
            <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">
              {statusLabels[g.status]} <span className="font-normal">{g.rows.length}</span>
            </h2>
            <ul
              aria-label={statusLabels[g.status]}
              className="@container/list flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
            >
              {g.rows.map((t) => (
                <TaskRow
                  key={t.id}
                  spaceId={spaceId}
                  task={t}
                  canEdit={canEdit}
                  descriptions={descriptions}
                  onCheck={onCheck}
                  onActivate={() => setActiveId(t.id)}
                  onDragStart={(e) => sendTo?.startDrag([sendableTask(t)], e)}
                  onDragEnd={() => sendTo?.endDrag()}
                  link={link(t.id)}
                  menu={
                    canEdit ? (
                      <TaskRowMenu
                        title={t.title}
                        status={t.status}
                        onStatus={(status) =>
                          setStatus.mutate({ id: t.id, version: t.version, status })
                        }
                        extra={itemMenu.items(
                          {
                            type: 'task',
                            id: t.id,
                            title: t.title,
                            version: t.version,
                            home: t.home,
                            folderId: t.folderId,
                          },
                          // Change type is for filed items; an unsent one changes in the Inbox
                          { canEdit, dueDate: t.dueDate, changeType: t.home !== 'inbox' },
                        )}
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
  onActivate,
  onDragStart,
  onDragEnd,
  link,
  menu,
}: {
  spaceId: string;
  task: TaskListEntry;
  canEdit: boolean;
  descriptions: boolean;
  onCheck: (t: TaskListEntry) => void;
  onActivate?: () => void;
  onDragStart?: (e: React.DragEvent<HTMLLIElement>) => void;
  onDragEnd?: () => void;
  link: ReturnType<ReturnType<typeof usePanelLink>>;
  menu: ReactNode;
}) {
  // The query cache notifies a tick later; the checkbox flips in the click's own event and follows
  // the cached row again as soon as that changes (the optimistic flip, a refetch or a rollback).
  const [local, setLocal] = useState<{ row: TaskListEntry; done: boolean } | null>(null);
  if (local !== null && local.row !== task) setLocal(null);
  const checked = local !== null && local.row === task ? local.done : task.done;
  const overdue = !task.done && task.dueDate !== null && task.dueDate < todayLocal();
  // One line while the list is at least 42 rem wide (2026-12-29): padding 32 + checkbox 16 +
  // title 16 rem + In Inbox marker ~75 + "+N" ~38 + due date ~130 + avatar 24 + ⋯ 36 + 6 gaps of
  // 12 ≈ 679 px at most, 604 px without the marker; the chips (after the title) take what is
  // left: whole chips, then "+N". Narrower: two lines (container query `list`).
  // the home chip only when the task is not in Tasks itself (2026-12-29)
  const place =
    task.homePath.length > 0
      ? task.homePath.map((f) => f.title).join(' / ')
      : homeChipLabel(task.home, 'tasks');
  const check = canEdit ? (
    // two lines: a 44 px hit area around the checkbox (the label toggles it)
    <label
      data-check-area=""
      className={cn(
        'flex shrink-0',
        rowControl,
        '@max-[42rem]/list:-m-[14px] @max-[42rem]/list:p-[14px]',
      )}
    >
      <Checkbox
        className="size-4 shrink-0"
        checked={checked}
        aria-label={`Done: ${task.title}`}
        onChange={() => {
          if (!task.repeatRule || task.done || task.repeatMode !== 'ask')
            setLocal({ row: task, done: !task.done });
          onCheck(task);
        }}
      />
    </label>
  ) : (
    <span className="sr-only">{task.done ? 'Done' : 'Not done'}</span>
  );
  const title = (
    <Link
      to={link.to}
      state={link.state}
      replace={link.replace}
      data-task-link={task.id}
      className={cn(
        'min-w-0 text-[15px] hover:underline',
        'line-clamp-2 w-fit max-w-full @min-[42rem]/list:line-clamp-1 @min-[42rem]/list:break-all',
        rowTarget,
        task.done && 'text-muted line-through',
      )}
    >
      {task.title}
    </Link>
  );
  const marker = task.home === 'inbox' && (
    <span className={cn(rowControl, '@min-[42rem]/list:[grid-area:mark]')}>
      <InInboxMarker spaceId={spaceId} id={task.id} title={task.title} />
    </span>
  );
  const description = descriptions && task.description !== '' && (
    // `contain: inline-size`: a long description never widens the title's column (the chips keep
    // their room); it takes the column's width, truncated (two lines, one on one-line rows)
    <p
      data-part="description"
      className="line-clamp-2 min-w-0 text-[13px] whitespace-pre-line text-muted [contain:inline-size] @min-[42rem]/list:line-clamp-1"
    >
      {task.description}
    </p>
  );
  const chips = (
    task.links.length > 0
      ? task.links.map((l) => ({
          key: l.id,
          title: l.title,
          to: `/s/${spaceId}/${l.kind === 'project' ? 'projects' : 'areas'}/${l.id}`,
        }))
      : // an unsent task: the "In Inbox" marker names its place
        task.home === 'inbox'
        ? []
        : place !== null
          ? [{ key: 'home', title: place, to: null as string | null }]
          : task.repeatRule
            ? [{ key: 'routine', title: '', to: null as string | null }]
            : []
  ).map((c, i) => {
    const text =
      c.title === '' ? 'Routine' : `${task.repeatRule && i === 0 ? 'Routine · ' : ''}${c.title}`;
    const cls = cn('whitespace-nowrap', taskChipClass);
    return {
      key: c.key,
      text,
      node: c.to ? (
        <Link to={c.to} className={cn(cls, rowControl, 'hover:underline')}>
          {text}
        </Link>
      ) : (
        <span className={cls}>{text}</span>
      ),
    };
  });
  const due =
    task.done && task.completedAt ? (
      <span className="shrink-0 text-[13px] text-muted @min-[42rem]/list:[grid-area:due]">
        <span className="sr-only">Done </span>
        {formatDate(todayLocal(new Date(task.completedAt)))}
      </span>
    ) : (
      !task.done &&
      task.dueDate && (
        <span
          className={cn(
            'shrink-0 text-[13px] @min-[42rem]/list:[grid-area:due]',
            overdue ? 'font-semibold text-danger' : 'text-muted',
          )}
        >
          {overdue && canEdit ? (
            // one tap reschedules (2026-12-30); the button's visible text is part of its name
            <>
              <OverdueButton
                spaceId={spaceId}
                task={{ id: task.id, version: task.version, dueDate: task.dueDate }}
                className={rowControl}
              >
                Overdue
              </OverdueButton>
              {` · ${formatDate(task.dueDate)}`}
            </>
          ) : overdue ? (
            `Overdue · ${formatDate(task.dueDate)}`
          ) : (
            formatDue(task.dueDate)
          )}
        </span>
      )
    );
  const avatar = task.assignee && (
    // above the row link, so its name tooltip shows
    <span
      title={task.assignee.name}
      className={cn(rowControl, '@min-[42rem]/list:[grid-area:avatar]')}
    >
      <Avatar name={task.assignee.name} url={task.assignee.avatarUrl} />
    </span>
  );
  const menuBox = menu && <div className={cn(rowControl, '[grid-area:menu]')}>{menu}</div>;
  // one line: as many whole chips as fit before the due date, then "+N" (FitChips)
  const chipBox = chips.length > 0 && (
    <FitChips
      chips={chips}
      className="@min-[42rem]/list:justify-end @min-[42rem]/list:[grid-area:chips]"
      listClassName="flex-wrap gap-1.5 @min-[42rem]/list:flex-nowrap @min-[42rem]/list:justify-end @min-[42rem]/list:[contain:inline-size]"
      moreClassName={taskChipClass}
    />
  );
  const { active: highlighted, bindRef: highlightRef } = useHighlightItem(task.id);
  // two lines: checkbox, title (2 lines), ⋯; under the title the due date, the markers and links.
  // One line: the meta's parts are the row's own cells (display: contents)
  return (
    <li
      ref={highlightRef}
      draggable={canEdit}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onFocusCapture={onActivate}
      onMouseEnter={onActivate}
      data-highlighted={highlighted || undefined}
      data-row={task.id}
      className={cn(
        'py-2',
        rowPadX,
        rowTap,
        highlighted && 'bg-plum-soft transition-colors',
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 [grid-template-areas:'check_main_menu'_'._meta_meta']",
        "@min-[42rem]/list:min-h-[52px] @min-[42rem]/list:grid-cols-[auto_minmax(16rem,max-content)_auto_1fr_auto_auto_auto] @min-[42rem]/list:items-center @min-[42rem]/list:[grid-template-areas:'check_main_mark_chips_due_avatar_menu']",
      )}
    >
      <span className="flex min-h-6 items-center [grid-area:check]">{check}</span>
      <div
        data-part="main"
        className="flex min-w-0 flex-col gap-1 [grid-area:main] @min-[42rem]/list:gap-0"
      >
        {title}
        {description}
      </div>
      {(due || chipBox || marker || avatar) && (
        <div
          data-part="meta"
          className="mt-1 flex flex-wrap items-center gap-1.5 [grid-area:meta] @min-[42rem]/list:contents"
        >
          {due}
          {marker}
          {chipBox}
          {avatar}
        </div>
      )}
      {menuBox}
    </li>
  );
}

const taskChipClass = 'rounded-md bg-plum-soft px-2 py-0.5 text-xs text-on-plum-soft';

/**
 * A task row's menu: Change type › and Create project / area from this… (`extra`, PR 13), the
 * statuses other than the current one (Done is the checkbox, so a done task offers To do and In
 * progress), and on project and area pages "Remove from project/area".
 */
export function TaskRowMenu({
  title,
  status,
  onStatus,
  onRemove,
  removeLabel,
  extra,
}: {
  title: string;
  status: TaskStatus;
  onStatus: (s: TaskStatus) => void;
  onRemove?: () => void;
  removeLabel?: string;
  extra?: ReactNode;
}) {
  return (
    <ActionMenu
      label={`Actions for ${title}`}
      className="min-w-44"
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Actions for ${title}`}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      }
    >
      {extra}
      {status !== 'todo' && (
        <ActionMenuItem onSelect={() => onStatus('todo')}>Mark as To do</ActionMenuItem>
      )}
      {status !== 'in_progress' && (
        <ActionMenuItem onSelect={() => onStatus('in_progress')}>
          Mark as In progress
        </ActionMenuItem>
      )}
      {onRemove && <ActionMenuItem onSelect={onRemove}>{removeLabel}</ActionMenuItem>}
    </ActionMenu>
  );
}
