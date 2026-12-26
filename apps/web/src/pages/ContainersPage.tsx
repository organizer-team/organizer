import type { AreaListEntry, CardTask, ProjectListEntry } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { generateKeyBetween } from 'fractional-indexing';
import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
  Repeat,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import {
  itemsOf,
  useAreasList,
  useDeleteContainer,
  useMoveContainer,
  useProjectsList,
  type ContainerKind,
} from '../api/para.ts';
import { ArchiveDialog, ContainerDialog } from '../components/ContainerDialogs.tsx';
import { LoadMore, SortableList } from '../components/SortableList.tsx';
import { Button, segmentedGroup, segmentedItem } from '../components/ui/button.tsx';
import { Tooltip } from '../components/ui/tooltip.tsx';
import { formatDate, todayLocal } from '../lib/dates.ts';
import {
  containerPrefsParser,
  useListPrefs,
  type ContainerListPrefs,
  type SortOrder,
} from '../lib/list-prefs.ts';
import { useCanEdit, VIEWER_HINT } from '../lib/role.ts';
import { showUpdateFailed } from '../lib/toast.ts';
import { cn } from '../lib/utils.ts';
import { PageHeader } from './PageHeader.tsx';

// Projects (decision 1, PA-17) and Areas (decision 2, PA-18) screens.

type Entry = ProjectListEntry | AreaListEntry;

export const PROJECTS_PREFS_KEY = 'organizer.projectsList';
export const AREAS_PREFS_KEY = 'organizer.areasList';

const projectSorts = ['manual', 'deadline', 'title', 'updated', 'created'] as const;
const areaSorts = ['manual', 'title', 'updated', 'created'] as const;
type Sort = (typeof projectSorts)[number];

const sortLabels: Record<Sort, string> = {
  manual: 'Manual',
  deadline: 'Deadline',
  title: 'Title',
  updated: 'Recently updated',
  created: 'Date created',
};

/** The direction labels of a sort (asc, desc). */
const directionLabels: Record<Exclude<Sort, 'manual'>, Record<SortOrder, string>> = {
  deadline: { asc: 'Soonest', desc: 'Latest' },
  title: { asc: 'A–Z', desc: 'Z–A' },
  updated: { desc: 'Newest', asc: 'Oldest' },
  created: { desc: 'Newest', asc: 'Oldest' },
};

/** The direction a sort starts with. */
const defaultOrder: Record<Sort, SortOrder> = {
  manual: 'asc',
  deadline: 'asc',
  title: 'asc',
  updated: 'desc',
  created: 'desc',
};

const defaults: ContainerListPrefs<Sort> = { sort: 'manual', order: 'asc', view: 'detailed' };
const parseProjectPrefs = containerPrefsParser<Sort>(projectSorts, defaults);
const parseAreaPrefs = containerPrefsParser<Sort>(areaSorts, defaults);

export function ProjectsPage() {
  return <ContainersPage kind="project" />;
}

export function AreasPage() {
  return <ContainersPage kind="area" />;
}

function useList(
  kind: ContainerKind,
  spaceId: string,
  params: Parameters<typeof useProjectsList>[1],
) {
  // one hook per kind; the kind of a mounted screen never changes
  const projects = useProjectsList(spaceId, params, kind === 'project');
  const areas = useAreasList(spaceId, params, kind === 'area');
  return kind === 'project' ? projects : areas;
}

function ContainersPage({ kind }: { kind: ContainerKind }) {
  const { spaceId = '' } = useParams();
  const isProject = kind === 'project';
  const noun = isProject ? 'project' : 'area';
  const [prefs, setPrefs] = useListPrefs(
    isProject ? PROJECTS_PREFS_KEY : AREAS_PREFS_KEY,
    isProject ? parseProjectPrefs : parseAreaPrefs,
  );
  const canEdit = useCanEdit(spaceId);
  const active = useList(kind, spaceId, {
    ...(isProject ? { status: 'active' as const } : {}),
    sort: prefs.sort,
    order: prefs.order,
  });
  const completedQuery = useProjectsList(
    spaceId,
    {
      status: 'completed',
      sort: 'manual',
      order: 'asc',
    },
    isProject,
  );
  const move = useMoveContainer(spaceId, kind);
  const remove = useDeleteContainer(spaceId, kind);
  const [dialog, setDialog] = useState<{ editing: Entry | null } | null>(null);
  const [archiving, setArchiving] = useState<Entry | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);

  const items = itemsOf<Entry>(active.data);
  const completed = isProject ? itemsOf<Entry>(completedQuery.data) : [];
  const manual = prefs.sort === 'manual';
  const more = (has: boolean) => (has ? '+' : '');
  const counts = isProject
    ? `${items.length}${more(active.hasNextPage)} active · ${completed.length}${more(completedQuery.hasNextPage)} completed`
    : `${items.length}${more(active.hasNextPage)} ${items.length === 1 ? 'area' : 'areas'}`;

  const onMove = (id: string, toIndex: number) => {
    const rest = items.filter((i) => i.id !== id);
    const before = rest[toIndex - 1]?.position ?? null;
    const after = rest[toIndex]?.position ?? null;
    let position: string;
    try {
      position = generateKeyBetween(before, after);
    } catch {
      showUpdateFailed();
      return;
    }
    move.mutate({ id, position, toIndex });
  };

  const actions = (entry: Entry) =>
    canEdit ? (
      <EntryMenu
        title={entry.title}
        onEdit={() => setDialog({ editing: entry })}
        onArchive={() => setArchiving(entry)}
        onDelete={() => remove.mutate(entry.id)}
      />
    ) : null;

  const render = (entry: Entry, handle: ReactNode) =>
    prefs.view === 'detailed' ? (
      <DetailedCard
        kind={kind}
        spaceId={spaceId}
        entry={entry}
        handle={handle}
        menu={actions(entry)}
      />
    ) : (
      <CompactRow
        kind={kind}
        spaceId={spaceId}
        entry={entry}
        handle={handle}
        menu={actions(entry)}
      />
    );

  const listClass =
    prefs.view === 'detailed'
      ? 'grid grid-cols-1 gap-4 lg:grid-cols-2'
      : 'flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised';

  return (
    <>
      <PageHeader
        title={isProject ? 'Projects' : 'Areas'}
        subtitle={active.data ? counts : undefined}
        actions={
          <NewButton
            label={`New ${noun}`}
            canEdit={canEdit}
            onClick={() => setDialog({ editing: null })}
          />
        }
      />

      <Toolbar sorts={isProject ? projectSorts : areaSorts} prefs={prefs} onChange={setPrefs} />

      <section aria-label={isProject ? 'Active projects' : 'Areas'} className="mt-4">
        {active.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : active.isError && !active.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the {isProject ? 'projects' : 'areas'}.</p>
            <Button variant="outline" onClick={() => void active.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="rounded-xl border border-border-card bg-surface-raised px-6 py-12 text-center text-muted">
            {isProject ? 'No active projects.' : 'No areas yet.'}
          </p>
        ) : (
          <SortableList
            aria-label={isProject ? 'Active projects' : 'Areas'}
            items={items}
            getId={(i) => i.id}
            getLabel={(i) => i.title}
            enabled={manual && canEdit}
            onMove={onMove}
            renderItem={render}
            className={listClass}
          />
        )}
        <LoadMore
          hasMore={active.hasNextPage}
          loading={active.isFetchingNextPage}
          onLoad={() => void active.fetchNextPage()}
        />
      </section>

      {isProject && (
        <section aria-label="Completed projects" className="mt-8">
          <button
            type="button"
            aria-expanded={showCompleted}
            onClick={() => setShowCompleted((s) => !s)}
            className="flex items-center gap-1 text-sm font-semibold text-heading"
          >
            {showCompleted ? (
              <ChevronDown aria-hidden="true" className="size-4" />
            ) : (
              <ChevronRight aria-hidden="true" className="size-4" />
            )}
            Completed ({completed.length}
            {more(completedQuery.hasNextPage)})
          </button>
          {showCompleted && (
            <div className="mt-3">
              {completed.length === 0 ? (
                <p className="text-sm text-muted">No completed projects.</p>
              ) : (
                <SortableList
                  aria-label="Completed projects"
                  items={completed}
                  getId={(i) => i.id}
                  getLabel={(i) => i.title}
                  enabled={false}
                  onMove={() => undefined}
                  renderItem={render}
                  className={listClass}
                />
              )}
              <LoadMore
                hasMore={completedQuery.hasNextPage}
                loading={completedQuery.isFetchingNextPage}
                onLoad={() => void completedQuery.fetchNextPage()}
              />
            </div>
          )}
        </section>
      )}

      <ContainerDialog
        kind={kind}
        spaceId={spaceId}
        open={dialog !== null}
        onOpenChange={(o) => !o && setDialog(null)}
        editing={dialog?.editing ?? null}
      />
      <ArchiveDialog
        kind={kind}
        spaceId={spaceId}
        target={archiving}
        onClose={() => setArchiving(null)}
      />
    </>
  );
}

/** "+ New …"; for a viewer disabled with a tooltip (decision 55). */
export function NewButton({
  label,
  canEdit,
  onClick,
}: {
  label: string;
  canEdit: boolean;
  onClick: () => void;
}) {
  if (canEdit)
    return (
      <Button onClick={onClick}>
        <Plus aria-hidden="true" />
        {label}
      </Button>
    );
  return (
    <Tooltip label={VIEWER_HINT}>
      <Button
        aria-disabled="true"
        className="cursor-not-allowed opacity-50"
        onClick={(e) => e.preventDefault()}
      >
        <Plus aria-hidden="true" />
        {label}
      </Button>
    </Tooltip>
  );
}

function Toolbar({
  sorts,
  prefs,
  onChange,
}: {
  sorts: readonly Sort[];
  prefs: ContainerListPrefs<Sort>;
  onChange: (change: Partial<ContainerListPrefs<Sort>>) => void;
}) {
  const dir = prefs.sort === 'manual' ? null : directionLabels[prefs.sort];
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted">Sort</span>
        <select
          aria-label="Sort"
          value={prefs.sort}
          onChange={(e) => {
            const sort = e.target.value as Sort;
            onChange({ sort, order: defaultOrder[sort] });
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
      {dir && (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Direction: ${dir[prefs.order]}`}
          onClick={() => onChange({ order: prefs.order === 'asc' ? 'desc' : 'asc' })}
        >
          <ArrowDownUp aria-hidden="true" />
          {dir[prefs.order]}
        </Button>
      )}
      <div role="group" aria-label="View" className={cn('ml-auto', segmentedGroup)}>
        <button
          type="button"
          className={segmentedItem(prefs.view === 'compact')}
          aria-pressed={prefs.view === 'compact'}
          onClick={() => onChange({ view: 'compact' })}
        >
          <List aria-hidden="true" />
          Compact
        </button>
        <button
          type="button"
          className={segmentedItem(prefs.view === 'detailed')}
          aria-pressed={prefs.view === 'detailed'}
          onClick={() => onChange({ view: 'detailed' })}
        >
          <LayoutGrid aria-hidden="true" />
          Detailed
        </button>
      </div>
    </div>
  );
}

export function EntryMenu({
  title,
  onEdit,
  onArchive,
  onDelete,
}: {
  title: string;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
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
          className="z-50 min-w-36 rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg"
        >
          <Menu.Item className={item} onSelect={onEdit}>
            Edit
          </Menu.Item>
          <Menu.Item className={item} onSelect={onArchive}>
            Archive
          </Menu.Item>
          <Menu.Item className={cn(item, 'text-danger')} onSelect={onDelete}>
            Delete
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function DeadlineBadge({ deadline }: { deadline: string | null | undefined }) {
  if (!deadline) return null;
  const overdue = deadline < todayLocal();
  return (
    <span
      className={cn(
        'shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold',
        overdue ? 'bg-danger-bg text-danger' : 'bg-accent-soft text-on-accent-soft',
      )}
    >
      {overdue ? `Overdue · ${formatDate(deadline)}` : formatDate(deadline)}
    </span>
  );
}

function OpenTasks({ spaceId, entry }: { spaceId: string; entry: Entry }) {
  const tasks: CardTask[] = entry.openTasks ?? [];
  const total = entry.openTaskCount ?? tasks.length;
  if (tasks.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <ul aria-label="Open tasks" className="flex flex-col gap-0.5">
        {tasks.map((t) => (
          <li key={t.id} className="flex items-center gap-2 text-sm">
            <Link
              to={`/s/${spaceId}/tasks/${t.id}`}
              className="min-w-0 flex-1 truncate hover:underline"
            >
              {t.title}
            </Link>
            {t.isRoutine && <Repeat aria-label="Repeats" className="size-3 text-muted" />}
            {t.dueDate && (
              <span className={cn('text-xs', t.overdue ? 'text-danger' : 'text-muted')}>
                {t.overdue ? 'Overdue · ' : ''}
                {formatDate(t.dueDate)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {total > tasks.length && (
        <p className="text-xs text-muted">
          +{total - tasks.length} more open {total - tasks.length === 1 ? 'task' : 'tasks'}
        </p>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function DetailedCard({
  kind,
  spaceId,
  entry,
  handle,
  menu,
}: {
  kind: ContainerKind;
  spaceId: string;
  entry: Entry;
  handle: ReactNode;
  menu: ReactNode;
}) {
  const path = kind === 'project' ? 'projects' : 'areas';
  const project = kind === 'project' ? (entry as ProjectListEntry) : null;
  const area = kind === 'area' ? (entry as AreaListEntry) : null;
  return (
    <article className="flex h-full flex-col gap-3 rounded-xl border border-border-card bg-surface-raised px-5 py-4">
      <header className="flex items-start gap-2">
        {handle}
        <h2 className="min-w-0 flex-1 text-[17px] font-semibold text-ink">
          <Link to={`/s/${spaceId}/${path}/${entry.id}`} className="hover:underline">
            {entry.title}
          </Link>
        </h2>
        {project && <DeadlineBadge deadline={project.deadline} />}
        {menu}
      </header>
      {entry.description && (
        <p className="line-clamp-3 text-[15px] text-muted">{entry.description}</p>
      )}
      {area && (area.projects ?? []).length > 0 && (
        <ul aria-label="Projects" className="flex flex-wrap gap-1.5">
          {(area.projects ?? []).map((p) => (
            <li key={p.id}>
              <Link
                to={`/s/${spaceId}/projects/${p.id}`}
                className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs hover:border-border-strong"
              >
                {p.title}
                {p.deadline && <span className="text-muted">· {formatDate(p.deadline)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <OpenTasks spaceId={spaceId} entry={entry} />
      <footer className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {project && (project.areas ?? []).length > 0 && (
          <ul aria-label="Areas" className="flex flex-wrap gap-1.5">
            {(project.areas ?? []).map((a) => (
              <li key={a.id}>
                <Link
                  to={`/s/${spaceId}/areas/${a.id}`}
                  className="rounded-full bg-surface px-2 py-0.5 text-ink hover:underline"
                >
                  {a.title}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <span>{plural(entry.docCount ?? 0, 'doc', 'docs')}</span>
        <span>{plural(entry.upcomingEventCount ?? 0, 'event', 'events')}</span>
      </footer>
    </article>
  );
}

function CompactRow({
  kind,
  spaceId,
  entry,
  handle,
  menu,
}: {
  kind: ContainerKind;
  spaceId: string;
  entry: Entry;
  handle: ReactNode;
  menu: ReactNode;
}) {
  const path = kind === 'project' ? 'projects' : 'areas';
  return (
    <div className="flex min-h-[52px] items-center gap-2.5 px-4 py-1.5">
      {handle}
      <Link
        to={`/s/${spaceId}/${path}/${entry.id}`}
        className="min-w-0 flex-1 truncate text-[15px] font-medium hover:underline"
      >
        {entry.title}
      </Link>
      {kind === 'project' ? (
        <DeadlineBadge deadline={(entry as ProjectListEntry).deadline} />
      ) : (
        <span className="text-xs text-muted">
          {plural(((entry as AreaListEntry).projects ?? []).length, 'project', 'projects')}
        </span>
      )}
      {menu}
    </div>
  );
}
