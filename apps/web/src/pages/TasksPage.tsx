import { generateKeyBetween } from 'fractional-indexing';
import { InInboxMarker } from '../components/item/InInboxMarker.tsx';
import {
  GROUP_DIMENSIONS,
  GroupPanelContent,
  GroupPopover,
  groupSummary,
  type TaskGroupDimension,
} from '../components/task/GroupPanel.tsx';
import { BulkOverdueReschedule, OverdueButton } from '../components/task/OverdueReschedule.tsx';
import { useOptionalSendTo, useSendToShortcut } from '../components/SendToProvider.tsx';
import { useHighlightItem } from '../lib/highlight.ts';
import type { SendableItem } from '../lib/send-to.ts';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import { Task, type TaskListEntry, type TaskStatus } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownUp,
  Calendar,
  ChevronDown,
  ListChecks,
  MoreHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { homeChipLabel } from '../api/storage.ts';
import { useApi } from '../api/context.tsx';
import { useMe } from '../api/hooks.ts';
import { itemsOf, useAreasList, useCounts, useMembers, useProjectsList } from '../api/para.ts';
import { refreshTask, useSetTaskStatus } from '../api/task.ts';
import {
  dayAfter,
  useBatchTasks,
  useReorderTask,
  useTasksList,
  useToggleTask,
  useTomorrowTasksCount,
  type TaskBatchAction,
  type TaskFilters,
  type TaskSort,
} from '../api/tasks.ts';
import { Avatar } from '../components/Avatar.tsx';
import { LoadMore, SortableList } from '../components/SortableList.tsx';
import { AskDateDialog, statusLabels } from '../components/task/AskDateDialog.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import {
  Button,
  HeaderAction,
  pillClass,
  segmentedGroup,
  segmentedItem,
} from '../components/ui/button.tsx';
import {
  ActionMenu,
  ActionMenuItem,
  FilterMenu,
  SortMenu,
  type FilterOption,
} from '../components/ui/menus.tsx';
import { formatDate, formatDue, todayLocal, useDateTimeFormat } from '../lib/dates.ts';
import { useListPrefs, type SortOrder } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { FitChips } from '../components/ui/fit-chips.tsx';
import { rowControl, rowPadX, rowTap, rowTarget } from '../components/ui/row.tsx';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { cn } from '../lib/utils.ts';
import { FilterBar, showResults } from '../components/ui/filter-sheet.tsx';
import { NewButton } from '../components/ui/new-button.tsx';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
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

const sorts: TaskSort[] = ['due', 'manual', 'title', 'updated', 'created'];
const sortLabels: Record<TaskSort, string> = {
  due: 'Due date',
  manual: 'Manual',
  title: 'Title',
  updated: 'Recently updated',
  created: 'Date created',
};
const directionLabels: Record<Exclude<TaskSort, 'manual'>, Record<SortOrder, string>> = {
  due: { asc: 'Soonest', desc: 'Latest' },
  title: { asc: 'A–Z', desc: 'Z–A' },
  updated: { desc: 'Newest', asc: 'Oldest' },
  created: { desc: 'Newest', asc: 'Oldest' },
};
const defaultOrder: Record<TaskSort, SortOrder> = {
  due: 'asc',
  manual: 'asc',
  title: 'asc',
  updated: 'desc',
  created: 'desc',
};
export type TaskGroupBy = TaskGroupDimension | 'none';

interface TasksPrefs {
  sort: TaskSort;
  order: SortOrder;
  view: 'compact' | 'descriptions';
  groupOrder: TaskGroupDimension[];
  overdue: boolean;
  today: boolean;
  tomorrow: boolean;
  /** Status ▾ (empty: all). "Hide done" is To do + In progress. */
  statuses: TaskStatus[];
  /** Assignee ▾: user ids, `me`, `none`, `former` (empty: anyone). */
  assignees: string[];
  /** Project ▾ (null: any). */
  projectId: string | null;
  /** Area ▾ (null: any). */
  areaId: string | null;
}

const statusValues: TaskStatus[] = ['todo', 'in_progress', 'done'];

function parseGroupOrder(r: Record<string, unknown>): TaskGroupDimension[] {
  if (Array.isArray(r.groupOrder)) {
    const out: TaskGroupDimension[] = [];
    for (const v of r.groupOrder) {
      if (
        GROUP_DIMENSIONS.includes(v as TaskGroupDimension) &&
        !out.includes(v as TaskGroupDimension)
      ) {
        out.push(v as TaskGroupDimension);
      }
    }
    return out;
  }
  if (typeof r.groupBy === 'string') {
    if (r.groupBy === 'none') return [];
    if (GROUP_DIMENSIONS.includes(r.groupBy as TaskGroupDimension)) {
      return [r.groupBy as TaskGroupDimension];
    }
  }
  return [];
}

function parsePrefs(raw: unknown): TasksPrefs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const statuses = Array.isArray(r.statuses)
    ? statusValues.filter((s) => (r.statuses as unknown[]).includes(s))
    : // the old "Hide done" toggle
      r.hideDone === true
      ? (['todo', 'in_progress'] as TaskStatus[])
      : [];
  const projectId = typeof r.projectId === 'string' ? r.projectId : null;
  const areaId = projectId === null && typeof r.areaId === 'string' ? r.areaId : null;
  return {
    sort: sorts.includes(r.sort as TaskSort) ? (r.sort as TaskSort) : 'manual',
    order: r.order === 'asc' || r.order === 'desc' ? r.order : 'asc',
    view: r.view === 'descriptions' ? 'descriptions' : 'compact',
    groupOrder: parseGroupOrder(r),
    overdue: r.overdue === true,
    today: r.today === true,
    tomorrow: r.tomorrow === true,
    statuses: statuses.length === 3 ? [] : statuses,
    assignees: Array.isArray(r.assignees)
      ? (r.assignees as unknown[]).filter((v): v is string => typeof v === 'string').slice(0, 50)
      : [],
    projectId,
    areaId,
  };
}

export function TasksPage() {
  useDocumentTitle('Tasks');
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
  useDateTimeFormat();
  const [legacy] = useState(() => readLegacyPrefs(spaceId));
  const [prefs, setPrefs] = useListPrefs(tasksPrefsKey(spaceId), (raw) =>
    raw === null && legacy ? legacy : parsePrefs(raw),
  );
  const narrow = useNarrow();
  const me = useMe();
  const members = useMembers(spaceId);
  const counts = useCounts(spaceId);
  const projects = useProjectsList(spaceId, { status: 'active', sort: 'title', order: 'asc' });
  const projectList = itemsOf(projects.data);
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' });
  const areaList = itemsOf(areas.data);
  // a stored project that is no longer active in this space: the filter is dropped
  const projectGone =
    prefs.projectId !== null &&
    projects.isSuccess &&
    !projects.hasNextPage &&
    !projectList.some((p) => p.id === prefs.projectId);
  useEffect(() => {
    if (projectGone) setPrefs({ projectId: null });
  }, [projectGone, setPrefs]);
  // a stored area that is no longer in this space: the filter is dropped
  const areaGone =
    prefs.areaId !== null &&
    areas.isSuccess &&
    !areas.hasNextPage &&
    !areaList.some((a) => a.id === prefs.areaId);
  useEffect(() => {
    if (areaGone) setPrefs({ areaId: null });
  }, [areaGone, setPrefs]);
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
    overdue: prefs.overdue,
    today: prefs.today,
    tomorrow: prefs.tomorrow,
    sort: prefs.sort,
    order: prefs.order,
    statuses: prefs.statuses,
    assignees,
    projectId: projectGone ? null : prefs.projectId,
    areaId: areaGone ? null : prefs.areaId,
  };
  const list = useTasksList(spaceId, filters);
  const tomorrowCount = useTomorrowTasksCount(spaceId);
  const canEdit = useCanEdit(spaceId);
  const toggle = useToggleTask(spaceId);
  const batch = useBatchTasks(spaceId);
  const sendTo = useOptionalSendTo();
  const [asking, setAsking] = useState<TaskListEntry | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);

  const today = todayLocal();
  const tomorrow = dayAfter(today);
  const rawItems = itemsOf<TaskListEntry>(list.data);
  // Overdue + Tomorrow (without Today): the API returns dueBefore=tomorrow; exclude today's tasks.
  const items =
    prefs.overdue && prefs.tomorrow && !prefs.today
      ? rawItems.filter((t) => t.dueDate !== today)
      : rawItems;

  const ids = items.map((t) => t.id);
  const shownIds = new Set(ids);
  const selection = items.filter((t) => selected.has(t.id));
  const selecting = canEdit && selectMode;
  const allSelected = items.length > 0 && selection.length === items.length;

  useEffect(() => {
    if (!selectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      setSelected(new Set());
      setSelectMode(false);
      setLastSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode]);

  const leaveSelection = () => {
    setSelected(new Set());
    setSelectMode(false);
    setLastSelectedId(null);
  };

  const toggleSelect = (id: string, shift: boolean) => {
    setSelected((old) => {
      const next = new Set(old);
      if (shift && lastSelectedId && shownIds.has(lastSelectedId)) {
        const a = ids.indexOf(lastSelectedId);
        const b = ids.indexOf(id);
        if (a !== -1 && b !== -1) {
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i += 1) {
            const target = ids[i];
            if (target) next.add(target);
          }
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setLastSelectedId(id);
  };

  const runBatch = async (action: TaskBatchAction) => {
    if (selection.length === 0) return;
    const targets = selection.map((t) => ({ id: t.id, version: t.version }));
    const res = await batch.mutateAsync({ tasks: targets, action });
    if (res.failed.length > 0) {
      setSelected(new Set(res.failed));
      showUpdateFailed();
    } else {
      leaveSelection();
      const noun = res.succeeded === 1 ? 'task' : 'tasks';
      if (action.kind === 'delete') showToast(`Deleted ${res.succeeded} ${noun}`);
      else if (action.kind === 'status')
        showToast(`Updated ${res.succeeded} ${noun} to ${statusLabels[action.status]}`);
      else showToast(`Updated due date for ${res.succeeded} ${noun}`);
    }
  };

  const dir = prefs.sort === 'manual' ? null : directionLabels[prefs.sort];
  const navigate = useNavigate();
  const base = `/s/${spaceId}/tasks`;
  const link = usePanelLink(base);
  const defaultGroup = prefs.groupOrder.length === 0;
  const filtered =
    prefs.overdue ||
    prefs.today ||
    prefs.tomorrow ||
    !defaultGroup ||
    prefs.statuses.length > 0 ||
    assignees.length > 0 ||
    filters.projectId !== null ||
    filters.areaId !== null;
  const clearFilters = () => {
    setPrefs({
      sort: 'manual',
      order: 'asc',
      overdue: false,
      today: false,
      tomorrow: false,
      groupOrder: [],
      statuses: [],
      assignees: [],
      projectId: null,
      areaId: null,
    });
  };
  const openCount = items.filter((t) => t.status !== 'done').length;

  const myId = me.data?.id;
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

  const chip = (
    label: string,
    key: 'overdue' | 'today' | 'tomorrow',
    count: number | undefined,
  ) => (
    <Button
      variant={null}
      size={null}
      type="button"
      className={pillClass(prefs[key])}
      aria-pressed={prefs[key]}
      onClick={() => setPrefs({ [key]: !prefs[key] })}
    >
      {label}
      {count !== undefined && ` · ${count}`}
    </Button>
  );

  const sendableTask = (t: TaskListEntry): SendableItem => ({
    type: 'task',
    id: t.id,
    title: t.title,
    version: t.version,
    home: t.home,
    folderId: t.folderId,
    date: t.dueDate,
  });

  return (
    <PanelLayout base={base}>
      <Page width="wide">
        <PageHeader
          title="Tasks"
          actions={
            <>
              {canEdit &&
                (selecting ? (
                  <HeaderAction onClick={leaveSelection}>
                    <X aria-hidden="true" />
                    Cancel selection
                  </HeaderAction>
                ) : (
                  <HeaderAction onClick={() => setSelectMode(true)}>
                    <ListChecks aria-hidden="true" />
                    Select
                  </HeaderAction>
                ))}
              <NewButton
                label="New task"
                canEdit={canEdit}
                onClick={() => void navigate(`${base}/new`, { state: { panel: true } })}
              />
            </>
          }
        />
        {narrow ? (
          <div className="flex flex-col gap-2">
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
                ...(dir
                  ? [
                      {
                        kind: 'choice' as const,
                        id: 'order',
                        label: 'Order',
                        options: (['asc', 'desc'] as const).map((o) => ({
                          value: o,
                          label: dir[o],
                        })),
                        value: prefs.order,
                        onChange: (v: string) => setPrefs({ order: v as SortOrder }),
                      },
                    ]
                  : []),
                {
                  kind: 'custom',
                  id: 'groupBy',
                  label: 'Group by',
                  content: (
                    <GroupPanelContent
                      value={prefs.groupOrder}
                      onChange={(groupOrder) => setPrefs({ groupOrder })}
                    />
                  ),
                  chips: defaultGroup
                    ? []
                    : [
                        {
                          key: 'groupBy',
                          label: `Group by: ${groupSummary(prefs.groupOrder)}`,
                          onRemove: () => setPrefs({ groupOrder: [] }),
                        },
                      ],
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
                      on: prefs.overdue,
                      count: counts.data?.tasksOverdue,
                      onChange: (on) => setPrefs({ overdue: on }),
                    },
                    {
                      id: 'today',
                      label: 'Today',
                      on: prefs.today,
                      count: counts.data?.tasksToday,
                      onChange: (on) => setPrefs({ today: on }),
                    },
                    {
                      id: 'tomorrow',
                      label: 'Tomorrow',
                      on: prefs.tomorrow,
                      count: tomorrowCount.data,
                      onChange: (on) => setPrefs({ tomorrow: on }),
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
                },
                {
                  kind: 'multi',
                  id: 'project',
                  label: 'Project',
                  options: projectList.map((p) => ({ value: p.id, label: p.title })),
                  selected: filters.projectId ? [filters.projectId] : [],
                  // one project at a time: the newest pick wins
                  onChange: (v) => {
                    const next = v.at(-1) ?? null;
                    setPrefs({ projectId: next, ...(next ? { areaId: null } : {}) });
                  },
                  empty: projects.isPending ? 'Loading…' : 'No active projects.',
                },
                {
                  kind: 'multi',
                  id: 'area',
                  label: 'Area',
                  options: areaList.map((a) => ({ value: a.id, label: a.title })),
                  selected: filters.areaId ? [filters.areaId] : [],
                  // one area at a time: the newest pick wins
                  onChange: (v) => {
                    const next = v.at(-1) ?? null;
                    setPrefs({ areaId: next, ...(next ? { projectId: null } : {}) });
                  },
                  empty: areas.isPending ? 'Loading…' : 'No areas.',
                },
              ]}
              onReset={clearFilters}
              resultLabel={showResults(
                list.isSuccess ? items.length : undefined,
                ['task', 'tasks'],
                !list.hasNextPage,
              )}
            />
            {canEdit && (counts.data?.tasksOverdue ?? 0) > 0 && (
              <div className="flex items-center gap-2">
                <BulkOverdueReschedule spaceId={spaceId} count={counts.data?.tasksOverdue ?? 0} />
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <SortMenu
                sorts={sorts}
                labels={sortLabels}
                value={prefs.sort}
                onSort={(sort) => setPrefs({ sort, order: defaultOrder[sort] })}
                direction={
                  dir
                    ? {
                        value: prefs.order,
                        labels: dir,
                        onChange: (order) => setPrefs({ order }),
                      }
                    : undefined
                }
              />
              {dir && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`Direction: ${dir[prefs.order]}`}
                  onClick={() => setPrefs({ order: prefs.order === 'asc' ? 'desc' : 'asc' })}
                >
                  <ArrowDownUp aria-hidden="true" />
                  {dir[prefs.order]}
                </Button>
              )}
              <GroupPopover
                value={prefs.groupOrder}
                onChange={(groupOrder) => setPrefs({ groupOrder })}
              />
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
              {canEdit && (counts.data?.tasksOverdue ?? 0) > 0 && (
                <BulkOverdueReschedule spaceId={spaceId} count={counts.data?.tasksOverdue ?? 0} />
              )}
              {chip('Today', 'today', counts.data?.tasksToday)}
              {chip('Tomorrow', 'tomorrow', tomorrowCount.data)}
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
                onChange={(v) => {
                  const next = v[0] ?? null;
                  setPrefs({ projectId: next, ...(next ? { areaId: null } : {}) });
                }}
                empty={projects.isPending ? 'Loading…' : 'No active projects.'}
              />
              <FilterMenu
                name="Area"
                options={areaList.map((a) => ({ value: a.id, label: a.title }))}
                selected={filters.areaId ? [filters.areaId] : []}
                onChange={(v) => {
                  const next = v[0] ?? null;
                  setPrefs({ areaId: next, ...(next ? { projectId: null } : {}) });
                }}
                empty={areas.isPending ? 'Loading…' : 'No areas.'}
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
              defaults={
                prefs.today && !prefs.tomorrow
                  ? { dueDate: today }
                  : prefs.tomorrow && !prefs.today
                    ? { dueDate: tomorrow }
                    : {}
              }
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
                  groupOrder={prefs.groupOrder}
                  doneOnly={prefs.statuses.length === 1 && prefs.statuses[0] === 'done'}
                  showDone={prefs.statuses.length === 0 || prefs.statuses.includes('done')}
                  manualSort={prefs.sort === 'manual'}
                  canEdit={canEdit}
                  descriptions={prefs.view === 'descriptions'}
                  selecting={selecting}
                  selected={selected}
                  onToggleSelect={toggleSelect}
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
          {selecting && (
            <div
              role="toolbar"
              aria-label="Selection"
              className="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-[14px] border border-border-strong bg-surface-raised px-3 py-2 text-sm shadow-[0_12px_32px_color-mix(in_srgb,var(--ink)_16%,transparent)]"
            >
              <label className="flex min-h-9 items-center gap-2 px-1">
                <Checkbox
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = selection.length > 0 && !allSelected;
                  }}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(ids))}
                />
                Select all
              </label>
              <span aria-live="polite" className="mr-auto text-muted">
                {selection.length} selected
              </span>
              <ActionMenu
                label="Set status"
                className="min-w-40"
                trigger={
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={selection.length === 0 || batch.isPending}
                  >
                    Status
                    <ChevronDown aria-hidden="true" className="size-3.5" />
                  </Button>
                }
              >
                {statusValues.map((status) => (
                  <ActionMenuItem
                    key={status}
                    onSelect={() => void runBatch({ kind: 'status', status })}
                  >
                    {statusLabels[status]}
                  </ActionMenuItem>
                ))}
              </ActionMenu>
              <ActionMenu
                label="Set due date"
                className="min-w-40"
                trigger={
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={selection.length === 0 || batch.isPending}
                  >
                    <Calendar aria-hidden="true" />
                    Due date
                  </Button>
                }
              >
                <ActionMenuItem onSelect={() => void runBatch({ kind: 'dueDate', dueDate: today })}>
                  Today
                </ActionMenuItem>
                <ActionMenuItem
                  onSelect={() => void runBatch({ kind: 'dueDate', dueDate: tomorrow })}
                >
                  Tomorrow
                </ActionMenuItem>
                <ActionMenuItem onSelect={() => void runBatch({ kind: 'dueDate', dueDate: null })}>
                  No due date
                </ActionMenuItem>
              </ActionMenu>
              {sendTo && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={selection.length === 0 || batch.isPending}
                  onClick={() => sendTo.openSendToMenu(selection.map(sendableTask))}
                >
                  Send to…
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={selection.length === 0 || batch.isPending}
                onClick={() => void runBatch({ kind: 'delete' })}
              >
                <Trash2 aria-hidden="true" />
                Delete
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Clear selection (Esc)"
                onClick={leaveSelection}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          )}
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

interface TaskGroupNode {
  key: string;
  label: string;
  rows: TaskListEntry[];
  children: TaskGroupNode[];
}

function asCompletedRoutineRow(t: TaskListEntry): TaskListEntry {
  return {
    ...t,
    status: 'done',
    done: true,
    completedAt: t.lastCompletedAt,
    dueDate: t.lastCompletedAt ? todayLocal(new Date(t.lastCompletedAt)) : t.dueDate,
  };
}

function expandRoutineCompletions(
  items: TaskListEntry[],
  order: TaskGroupDimension[],
  opts: { doneOnly: boolean; showDone: boolean },
): TaskListEntry[] {
  if (opts.doneOnly) {
    return items.map((t) => (t.repeatRule && t.lastCompletedAt ? asCompletedRoutineRow(t) : t));
  }
  if (!order.includes('status') || !opts.showDone) {
    return items;
  }
  const out: TaskListEntry[] = [];
  for (const t of items) {
    out.push(t);
    if (t.repeatRule && t.lastCompletedAt) {
      out.push(asCompletedRoutineRow(t));
    }
  }
  return out;
}

function groupByDimension(
  items: TaskListEntry[],
  dim: TaskGroupDimension,
): { key: string; label: string; rows: TaskListEntry[] }[] {
  if (dim === 'status') {
    const order: TaskStatus[] = ['todo', 'in_progress', 'done'];
    const map = new Map<TaskStatus, TaskListEntry[]>(order.map((s) => [s, []]));
    for (const t of items) {
      map.get(t.status)!.push(t);
    }
    return order
      .map((s) => ({ key: s, label: statusLabels[s], rows: map.get(s)! }))
      .filter((g) => g.rows.length > 0);
  }
  if (dim === 'assignee') {
    const map = new Map<string, { key: string; label: string; rows: TaskListEntry[] }>();
    for (const t of items) {
      const key = t.assignee ? t.assignee.id : 'unassigned';
      const label = t.assignee ? t.assignee.name : 'Unassigned';
      const existing = map.get(key);
      if (existing) existing.rows.push(t);
      else map.set(key, { key, label, rows: [t] });
    }
    return [...map.values()].sort((a, b) => {
      if (a.key === 'unassigned') return 1;
      if (b.key === 'unassigned') return -1;
      return a.label.localeCompare(b.label);
    });
  }
  if (dim === 'project') {
    const map = new Map<string, { key: string; label: string; rows: TaskListEntry[] }>();
    for (const t of items) {
      const projs = t.links.filter((l) => l.kind === 'project');
      if (projs.length === 0) {
        const existing = map.get('no-project');
        if (existing) existing.rows.push(t);
        else map.set('no-project', { key: 'no-project', label: 'No project', rows: [t] });
      } else {
        for (const proj of projs) {
          const existing = map.get(proj.id);
          if (existing) existing.rows.push(t);
          else map.set(proj.id, { key: proj.id, label: proj.title, rows: [t] });
        }
      }
    }
    return [...map.values()].sort((a, b) => {
      if (a.key === 'no-project') return 1;
      if (b.key === 'no-project') return -1;
      return a.label.localeCompare(b.label);
    });
  }
  if (dim === 'area') {
    const map = new Map<string, { key: string; label: string; rows: TaskListEntry[] }>();
    for (const t of items) {
      const areas = t.links.filter((l) => l.kind === 'area');
      if (areas.length === 0) {
        const existing = map.get('no-area');
        if (existing) existing.rows.push(t);
        else map.set('no-area', { key: 'no-area', label: 'No area', rows: [t] });
      } else {
        for (const area of areas) {
          const existing = map.get(area.id);
          if (existing) existing.rows.push(t);
          else map.set(area.id, { key: area.id, label: area.title, rows: [t] });
        }
      }
    }
    return [...map.values()].sort((a, b) => {
      if (a.key === 'no-area') return 1;
      if (b.key === 'no-area') return -1;
      return a.label.localeCompare(b.label);
    });
  }
  // dim === 'due'
  const today = todayLocal();
  const tomorrow = dayAfter(today);
  const buckets: { key: string; label: string; rows: TaskListEntry[] }[] = [
    { key: 'overdue', label: 'Overdue', rows: [] },
    { key: 'today', label: 'Today', rows: [] },
    { key: 'tomorrow', label: 'Tomorrow', rows: [] },
    { key: 'upcoming', label: 'Upcoming', rows: [] },
    { key: 'past', label: 'Earlier', rows: [] },
    { key: 'no-date', label: 'No due date', rows: [] },
  ];
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  for (const t of items) {
    if (t.dueDate === null) byKey.get('no-date')!.rows.push(t);
    else if (t.dueDate === today) byKey.get('today')!.rows.push(t);
    else if (t.dueDate === tomorrow) byKey.get('tomorrow')!.rows.push(t);
    else if (t.dueDate > tomorrow) byKey.get('upcoming')!.rows.push(t);
    else if (!t.done) byKey.get('overdue')!.rows.push(t);
    else byKey.get('past')!.rows.push(t);
  }
  return buckets.filter((b) => b.rows.length > 0);
}

function buildGroupTree(
  items: TaskListEntry[],
  order: TaskGroupDimension[],
  opts: { doneOnly: boolean; showDone: boolean },
  prefix = '',
): TaskGroupNode[] {
  const expanded = prefix === '' ? expandRoutineCompletions(items, order, opts) : items;
  if (order.length === 0) {
    return [{ key: `${prefix}all`, label: '', rows: expanded, children: [] }];
  }
  const [head, ...rest] = order;
  const buckets = groupByDimension(expanded, head!);
  return buckets.map((b) => {
    const nodeKey = `${prefix}${head}:${b.key}`;
    if (rest.length === 0) {
      return { key: nodeKey, label: b.label, rows: b.rows, children: [] };
    }
    return {
      key: nodeKey,
      label: b.label,
      rows: b.rows,
      children: buildGroupTree(b.rows, rest, opts, `${nodeKey}/`),
    };
  });
}

/** Rows grouped by multi-level `groupOrder` (default: `['status']`), or ungrouped when empty. */
export function TaskGroups({
  spaceId,
  items,
  groupOrder,
  groupBy = 'status',
  doneOnly = false,
  showDone = true,
  manualSort = false,
  canEdit,
  descriptions,
  selecting = false,
  selected,
  onToggleSelect,
  onCheck,
}: {
  spaceId: string;
  items: TaskListEntry[];
  groupOrder?: TaskGroupDimension[];
  groupBy?: TaskGroupBy;
  doneOnly?: boolean;
  showDone?: boolean;
  manualSort?: boolean;
  canEdit: boolean;
  descriptions: boolean;
  selecting?: boolean;
  selected?: Set<string>;
  onToggleSelect?: (id: string, shift: boolean) => void;
  onCheck: (t: TaskListEntry) => void;
}) {
  // Group by the chosen dimensions; in default status mode, an optimistic check changes only `done`,
  // so the row stays in place until the refetch.
  const api = useApi();
  const qc = useQueryClient();
  const link = usePanelLink(`/s/${spaceId}/tasks`);
  const setStatus = useSetTaskStatus(spaceId);
  const reorderTask = useReorderTask(spaceId);
  const itemMenu = useItemMenu(spaceId);
  const sendTo = useOptionalSendTo();
  const [activeId, setActiveId] = useState<string | null>(null);
  const archiveTask = (t: TaskListEntry) => {
    api
      .request('POST', `/api/tasks/${t.id}/archive`, {
        body: { baseVersion: t.version },
        schema: Task,
      })
      .then(() => {
        showToast('Task archived', {
          action: {
            label: 'Undo',
            onClick: () => {
              api
                .request('POST', `/api/tasks/${t.id}/unarchive`, { schema: Task })
                .catch(() => showUpdateFailed())
                .finally(() => void refreshTask(qc, spaceId, t.id));
            },
          },
        });
      })
      .catch(() => showUpdateFailed())
      .finally(() => void refreshTask(qc, spaceId, t.id));
  };
  const deleteTask = (t: TaskListEntry) => {
    api
      .request('DELETE', `/api/tasks/${t.id}`)
      .then(() => {
        showToast('Task moved to Trash', {
          action: {
            label: 'Undo',
            onClick: () => {
              api
                .request('POST', `/api/tasks/${t.id}/restore`, {
                  body: {},
                  schema: Task,
                })
                .catch(() => showUpdateFailed())
                .finally(() => void refreshTask(qc, spaceId, t.id));
            },
          },
        });
      })
      .catch(() => showUpdateFailed())
      .finally(() => void refreshTask(qc, spaceId, t.id));
  };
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
  const effectiveOrder: TaskGroupDimension[] = groupOrder ?? (groupBy === 'none' ? [] : [groupBy]);
  const groups = buildGroupTree(items, effectiveOrder, { doneOnly, showDone });
  const sortable = manualSort && canEdit && !selecting;
  const moveInGroup = (rows: TaskListEntry[], id: string, toIndex: number): boolean => {
    const rest = rows.filter((r) => r.id !== id);
    const before = rest[toIndex - 1]?.position ?? null;
    const after = rest[toIndex]?.position ?? null;
    let position: string;
    try {
      position = generateKeyBetween(before, after);
    } catch {
      return false;
    }
    reorderTask.mutate({ id, position });
    return true;
  };
  const renderRow = (t: TaskListEntry, groupKey: string, as: 'li' | 'div', handle?: ReactNode) => (
    <TaskRow
      key={`${groupKey}:${t.id}${t.done && t.repeatRule ? ':done' : ''}`}
      as={as}
      spaceId={spaceId}
      task={t}
      handle={handle}
      canEdit={canEdit}
      descriptions={descriptions}
      selecting={selecting}
      isSelected={selected?.has(t.id) ?? false}
      onToggleSelect={onToggleSelect}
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
            onStatus={(status) => setStatus.mutate({ id: t.id, version: t.version, status })}
            onArchive={() => archiveTask(t)}
            onDelete={() => deleteTask(t)}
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
  );
  const renderNode = (g: TaskGroupNode, depth: number): ReactNode => (
    <Fragment key={g.key}>
      <div className={depth > 0 ? 'pl-3 border-l border-border' : undefined}>
        {g.label !== '' && (
          <h2
            className={cn(
              'mb-2 font-semibold tracking-wider text-muted uppercase',
              depth === 0 ? 'text-xs' : 'text-[11px]',
            )}
          >
            {g.label} <span className="font-normal">{g.rows.length}</span>
          </h2>
        )}
        {g.children.length > 0 ? (
          <div className="flex flex-col gap-4">
            {g.children.map((child) => renderNode(child, depth + 1))}
          </div>
        ) : sortable ? (
          <SortableList
            aria-label={g.label || 'Tasks'}
            items={g.rows}
            getId={(t) => t.id}
            getLabel={(t) => t.title}
            enabled={sortable}
            onMove={(id, toIndex) => moveInGroup(g.rows, id, toIndex)}
            className="@container/list flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
            renderItem={(t, handle) => renderRow(t, g.key, 'div', handle)}
          />
        ) : (
          <ul
            aria-label={g.label || 'Tasks'}
            className="@container/list flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
          >
            {g.rows.map((t) => renderRow(t, g.key, 'li'))}
          </ul>
        )}
      </div>
    </Fragment>
  );
  return (
    <div className="flex flex-col gap-6">
      {itemMenu.dialog}
      {groups.map((g) => renderNode(g, 0))}
    </div>
  );
}

function TaskRow({
  as = 'li',
  spaceId,
  task,
  handle,
  canEdit,
  descriptions,
  selecting,
  isSelected,
  onToggleSelect,
  onCheck,
  onActivate,
  onDragStart,
  onDragEnd,
  link,
  menu,
}: {
  as?: 'li' | 'div';
  spaceId: string;
  task: TaskListEntry;
  handle?: ReactNode;
  canEdit: boolean;
  descriptions: boolean;
  selecting: boolean;
  isSelected: boolean;
  onToggleSelect?: (id: string, shift: boolean) => void;
  onCheck: (t: TaskListEntry) => void;
  onActivate?: () => void;
  onDragStart?: (e: React.DragEvent<HTMLElement>) => void;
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
  const check = selecting ? (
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
        checked={isSelected}
        aria-label={`Select ${task.title}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect?.(task.id, e.shiftKey);
        }}
        onChange={() => {}}
      />
    </label>
  ) : canEdit ? (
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
  const lastCompletedDate =
    !task.done && task.repeatRule && task.lastCompletedAt
      ? todayLocal(new Date(task.lastCompletedAt))
      : null;
  const due =
    task.done && task.completedAt ? (
      <span className="shrink-0 text-[13px] text-muted @min-[42rem]/list:[grid-area:due]">
        <span className="sr-only">Done </span>
        {formatDate(todayLocal(new Date(task.completedAt)))}
      </span>
    ) : !task.done && (task.dueDate || lastCompletedDate) ? (
      <span
        className={cn(
          'shrink-0 text-[13px] @min-[42rem]/list:[grid-area:due]',
          overdue ? 'font-semibold text-danger' : 'text-muted',
        )}
      >
        {task.dueDate &&
          (overdue && canEdit ? (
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
          ) : task.repeatRule ? (
            `Next: ${formatDue(task.dueDate)}`
          ) : (
            formatDue(task.dueDate)
          ))}
        {lastCompletedDate && (
          <span className="ml-1.5 text-muted">
            {task.dueDate ? '· ' : ''}
            {lastCompletedDate === todayLocal()
              ? 'Done today'
              : `Last done ${formatDate(lastCompletedDate)}`}
          </span>
        )}
      </span>
    ) : null;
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
  const RowTag = as;
  return (
    <RowTag
      ref={highlightRef}
      draggable={canEdit}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onFocusCapture={onActivate}
      onMouseEnter={onActivate}
      data-highlighted={highlighted || isSelected || undefined}
      data-row={task.id}
      className={cn(
        descriptions ? 'py-2' : 'py-1.5',
        rowPadX,
        rowTap,
        (highlighted || isSelected) && 'bg-plum-soft transition-colors',
        descriptions
          ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 [grid-template-areas:'check_main_menu'_'._meta_meta']"
          : "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 [grid-template-areas:'check_main_menu']",
        descriptions ? '@min-[42rem]/list:min-h-[52px]' : '@min-[42rem]/list:min-h-[42px]',
        "@min-[42rem]/list:grid-cols-[auto_minmax(16rem,max-content)_auto_1fr_auto_auto_auto] @min-[42rem]/list:items-center @min-[42rem]/list:[grid-template-areas:'check_main_mark_chips_due_avatar_menu']",
      )}
    >
      <span className="flex min-h-6 items-center gap-1 [grid-area:check]">
        {handle && <span className={rowControl}>{handle}</span>}
        {check}
      </span>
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
          className={cn(
            'mt-1 flex flex-wrap items-center gap-1.5 [grid-area:meta] @min-[42rem]/list:contents',
            !descriptions && '@max-[42rem]/list:hidden',
          )}
        >
          {due}
          {marker}
          {chipBox}
          {avatar}
        </div>
      )}
      {menuBox}
    </RowTag>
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
  onArchive,
  onDelete,
  extra,
}: {
  title: string;
  status: TaskStatus;
  onStatus: (s: TaskStatus) => void;
  onRemove?: () => void;
  removeLabel?: string;
  onArchive?: () => void;
  onDelete?: () => void;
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
      {onArchive && <ActionMenuItem onSelect={onArchive}>Archive</ActionMenuItem>}
      {onDelete && (
        <ActionMenuItem danger onSelect={onDelete}>
          Delete
        </ActionMenuItem>
      )}
    </ActionMenu>
  );
}
