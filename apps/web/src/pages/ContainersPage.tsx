import type { AreaListEntry, CardTask, ProjectListEntry } from '@organizer/shared';
import { generateKeyBetween } from 'fractional-indexing';
import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  List,
  MoreHorizontal,
  Repeat,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import {
  itemsOf,
  useAreasList,
  useDeleteContainer,
  useMoveContainer,
  useProjectsList,
  type ContainerKind,
} from '../api/para.ts';
import {
  ArchiveDialog,
  ContainerDialog,
  LinkContainersDialog,
} from '../components/ContainerDialogs.tsx';
import {
  LoadMore,
  SortableColumns,
  SortableList,
  type Placement,
} from '../components/SortableList.tsx';
import { Button, HeaderAction, segmentedGroup, segmentedItem } from '../components/ui/button.tsx';
import { ActionMenu, ActionMenuItem, SortMenu } from '../components/ui/menus.tsx';
import { NewButton } from '../components/ui/new-button.tsx';
import { formatDate, formatDue, todayLocal } from '../lib/dates.ts';
import {
  containerPrefsParser,
  useListPrefs,
  type ContainerListPrefs,
  type SortOrder,
} from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { showUpdateFailed } from '../lib/toast.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { cn } from '../lib/utils.ts';
import { rowControl, rowPadX, rowTap, rowTarget } from '../components/ui/row.tsx';
import { FilterBar, showResults } from '../components/ui/filter-sheet.tsx';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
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
  useDocumentTitle('Projects');
  return <ContainersPage kind="project" />;
}

export function AreasPage() {
  useDocumentTitle('Areas');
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
  const [linking, setLinking] = useState<Entry | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);

  const items = itemsOf<Entry>(active.data);
  const completed = isProject ? itemsOf<Entry>(completedQuery.data) : [];
  const manual = prefs.sort === 'manual';
  // a manual drop computes its key from the neighbours in a column: every page must be loaded first
  // (stops after a failed page: "Load more" is then the manual retry, and a success resumes it)
  const loadAll = manual && canEdit && active.hasNextPage && !active.isFetchNextPageError;
  const { isFetchingNextPage, fetchNextPage } = active;
  useEffect(() => {
    if (loadAll && !isFetchingNextPage) void fetchNextPage({ cancelRefetch: false });
  }, [loadAll, isFetchingNextPage, fetchNextPage]);
  const canDrag = manual && canEdit && !active.hasNextPage;
  const more = (has: boolean) => (has ? '+' : '');
  const counts = isProject
    ? `${items.length}${more(active.hasNextPage)} active · ${completed.length}${more(completedQuery.hasNextPage)} completed`
    : `${items.length}${more(active.hasNextPage)} ${items.length === 1 ? 'area' : 'areas'}`;

  /** A card dropped at `to` (column, index without it): a key between its new neighbours there. */
  const onMove = (id: string, to: Placement): boolean => {
    const moving = items.find((i) => i.id === id);
    if (!moving) return false;
    const column = to.col === 1 ? 1 : 0;
    const rest = items.filter((i) => i.id !== id && i.column === column);
    const before = rest[to.index - 1]?.position ?? null;
    const after = rest[to.index]?.position ?? null;
    let position: string;
    try {
      position = generateKeyBetween(before, after);
    } catch {
      showUpdateFailed();
      return false;
    }
    move.mutate(column === moving.column ? { id, position } : { id, position, column });
    return true;
  };

  const actions = (entry: Entry) =>
    canEdit ? (
      <EntryMenu
        title={entry.title}
        onEdit={() => setDialog({ editing: entry })}
        linkLabel={isProject ? 'Link areas' : 'Link projects'}
        onLink={() => setLinking(entry)}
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

  // two independent columns (2026-12-29): each stacks its cards with no row alignment
  const columnClass =
    prefs.view === 'detailed'
      ? 'gap-4'
      : 'divide-y divide-border rounded-xl border border-border-card bg-surface-raised';
  // the Completed list stays one column
  const listClass =
    prefs.view === 'detailed'
      ? 'flex flex-col gap-4'
      : 'flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised';

  return (
    <Page width="wide">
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

      <Toolbar
        sorts={isProject ? projectSorts : areaSorts}
        prefs={prefs}
        onChange={setPrefs}
        resultLabel={showResults(
          active.isSuccess ? items.length : undefined,
          isProject ? ['project', 'projects'] : ['area', 'areas'],
          !active.hasNextPage,
        )}
      />

      <section aria-label={isProject ? 'Active projects' : 'Areas'} className="mt-4">
        {active.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : active.isError && !active.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the {isProject ? 'projects' : 'areas'}.</p>
            <Button variant="secondary" onClick={() => void active.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="rounded-xl border border-border-card bg-surface-raised px-6 py-12 text-center text-muted">
            {isProject ? 'No active projects.' : 'No areas yet.'}
          </p>
        ) : (
          <SortableColumns
            aria-label={isProject ? 'Active projects' : 'Areas'}
            items={items}
            getId={(i) => i.id}
            getLabel={(i) => i.title}
            columnOf={manual ? (i) => i.column : undefined}
            enabled={canDrag}
            onMove={onMove}
            renderItem={render}
            columnClassName={columnClass}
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
          <Button
            variant="ghost"
            size="sm"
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
          </Button>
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
      <LinkContainersDialog
        kind={kind}
        spaceId={spaceId}
        target={linking}
        onClose={() => setLinking(null)}
      />
    </Page>
  );
}

function Toolbar({
  sorts,
  prefs,
  onChange,
  resultLabel,
}: {
  sorts: readonly Sort[];
  prefs: ContainerListPrefs<Sort>;
  onChange: (change: Partial<ContainerListPrefs<Sort>>) => void;
  /** The narrow Filters sheet's confirm button. */
  resultLabel: string;
}) {
  const dir = prefs.sort === 'manual' ? null : directionLabels[prefs.sort];
  const narrow = useNarrow();
  if (narrow)
    return (
      <FilterBar
        resultLabel={resultLabel}
        sections={[
          {
            kind: 'choice',
            id: 'sort',
            label: 'Sort by',
            options: sorts.map((v) => ({ value: v, label: sortLabels[v] })),
            value: prefs.sort,
            onChange: (v) => {
              const sort = v as Sort;
              onChange({ sort, order: defaultOrder[sort] });
            },
          },
          ...(dir
            ? [
                {
                  kind: 'choice' as const,
                  id: 'order',
                  label: 'Order',
                  options: (['asc', 'desc'] as const).map((o) => ({ value: o, label: dir[o] })),
                  value: prefs.order,
                  onChange: (v: string) => onChange({ order: v as SortOrder }),
                },
              ]
            : []),
          {
            kind: 'choice',
            id: 'view',
            label: 'View',
            options: [
              { value: 'compact', label: 'Compact' },
              { value: 'detailed', label: 'Detailed' },
            ],
            value: prefs.view,
            onChange: (v) => onChange({ view: v as ContainerListPrefs<Sort>['view'] }),
          },
        ]}
      />
    );
  return (
    <div className="flex flex-wrap items-center gap-3">
      <SortMenu
        sorts={sorts}
        labels={sortLabels}
        value={prefs.sort}
        onSort={(sort) => onChange({ sort, order: defaultOrder[sort] })}
        direction={
          dir
            ? { value: prefs.order, labels: dir, onChange: (order) => onChange({ order }) }
            : undefined
        }
      />
      {dir && (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Direction: ${dir[prefs.order]}`}
          onClick={() => onChange({ order: prefs.order === 'asc' ? 'desc' : 'asc' })}
        >
          <ArrowDownUp aria-hidden="true" />
          {dir[prefs.order]}
        </Button>
      )}
      <div role="group" aria-label="View" className={cn('ml-auto', segmentedGroup)}>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className={segmentedItem(prefs.view === 'compact')}
          aria-pressed={prefs.view === 'compact'}
          onClick={() => onChange({ view: 'compact' })}
        >
          <List aria-hidden="true" />
          Compact
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          className={segmentedItem(prefs.view === 'detailed')}
          aria-pressed={prefs.view === 'detailed'}
          onClick={() => onChange({ view: 'detailed' })}
        >
          <LayoutGrid aria-hidden="true" />
          Detailed
        </Button>
      </div>
    </div>
  );
}

export function EntryMenu({
  title,
  onEdit,
  onLink,
  linkLabel,
  onArchive,
  onDelete,
  inHeader = false,
  editLabel = 'Edit',
}: {
  title: string;
  onEdit: () => void;
  onLink?: () => void;
  linkLabel?: string;
  onArchive: () => void;
  onDelete: () => void;
  /** The trigger is a page-header action (the project or area page). */
  inHeader?: boolean;
  /** The menu entry that opens the edit dialog. */
  editLabel?: string;
}) {
  return (
    <ActionMenu
      label={`Actions for ${title}`}
      className="min-w-36"
      trigger={
        inHeader ? (
          <HeaderAction icon aria-label={`Actions for ${title}`}>
            <MoreHorizontal aria-hidden="true" />
          </HeaderAction>
        ) : (
          <Button variant="ghost" size="icon" aria-label={`Actions for ${title}`}>
            <MoreHorizontal aria-hidden="true" />
          </Button>
        )
      }
    >
      <ActionMenuItem onSelect={onEdit}>{editLabel}</ActionMenuItem>
      {onLink && linkLabel && <ActionMenuItem onSelect={onLink}>{linkLabel}</ActionMenuItem>}
      <ActionMenuItem onSelect={onArchive}>Archive</ActionMenuItem>
      <ActionMenuItem danger onSelect={onDelete}>
        Delete
      </ActionMenuItem>
    </ActionMenu>
  );
}

/**
 * A project's deadline. `card` (WProjects detailed card): a pill "Due 27 Feb", "Overdue · 20 Dec" or
 * "No deadline"; `compact` (WProjectsCompact row): plain "27 Feb", "Overdue" or "—"; `header` (the
 * project page, Project.dc.html): "Deadline · 27 Feb"; `plain`: the date. Past: "Overdue · <date>";
 * nothing without one (except `card`).
 */
export function DeadlineBadge({
  deadline,
  variant = 'plain',
}: {
  deadline: string | null | undefined;
  variant?: 'plain' | 'card' | 'compact' | 'header';
}) {
  const overdue = !!deadline && deadline < todayLocal();
  if (variant === 'compact')
    return (
      <span className={cn('shrink-0 text-xs', overdue ? 'text-danger' : 'text-muted')}>
        {!deadline ? '—' : overdue ? 'Overdue' : formatDate(deadline)}
      </span>
    );
  if (!deadline && variant !== 'card') return null;
  return (
    <span
      className={cn(
        'shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold',
        overdue
          ? 'bg-danger-bg text-danger'
          : deadline
            ? 'bg-accent-soft text-on-accent-soft'
            : 'bg-surface text-muted',
      )}
    >
      {!deadline
        ? 'No deadline'
        : overdue
          ? `Overdue · ${formatDate(deadline)}`
          : variant === 'card'
            ? `Due ${formatDate(deadline)}`
            : variant === 'header'
              ? `Deadline · ${formatDate(deadline)}`
              : formatDate(deadline)}
    </span>
  );
}

function OpenTasks({ spaceId, entry, href }: { spaceId: string; entry: Entry; href: string }) {
  const tasks: CardTask[] = entry.openTasks ?? [];
  const total = entry.openTaskCount ?? tasks.length;
  if (tasks.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <ul aria-label="Open tasks" className="flex flex-col gap-0.5">
        {tasks.map((t) => (
          <li key={t.id} className="flex items-center gap-2 text-sm">
            <span
              aria-hidden="true"
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                t.overdue ? 'bg-danger' : 'bg-border-strong',
              )}
            />
            <Link
              to={`/s/${spaceId}/tasks/${t.id}`}
              className={cn('min-w-0 flex-1 truncate hover:underline', rowControl)}
            >
              {t.title}
            </Link>
            {t.isRoutine && <Repeat aria-label="Repeats" className="size-3 text-muted" />}
            {t.dueDate && (
              <span
                className={cn('text-xs', t.overdue ? 'font-semibold text-danger' : 'text-muted')}
              >
                {t.overdue && <span className="sr-only">Overdue · </span>}
                {t.overdue ? formatDate(t.dueDate) : formatDue(t.dueDate)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {total > tasks.length && (
        <Link to={href} className={cn('ml-3.5 text-xs text-primary underline', rowControl)}>
          +{total - tasks.length} more open {total - tasks.length === 1 ? 'task' : 'tasks'}
        </Link>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The card footer (WProjects.dc.html): "Home · Finances · 2 docs · 2 events": a project's areas, then
 * the counts that are not zero.
 */
export function footerParts(
  entry: Entry,
  project: ProjectListEntry | null,
): { text: string; areaId?: string }[] {
  const parts: { text: string; areaId?: string }[] = (project?.areas ?? []).map((a) => ({
    text: a.title,
    areaId: a.id,
  }));
  if (entry.docCount) parts.push({ text: plural(entry.docCount, 'doc', 'docs') });
  if (entry.upcomingEventCount)
    parts.push({ text: plural(entry.upcomingEventCount, 'event', 'events') });
  return parts;
}

/**
 * The header row of a Projects/Areas entry, IDENTICAL in Compact and Detailed (2026-12-29): drag
 * handle, title (the entry's one link: a tap anywhere on the card or row opens it, `rowTarget`),
 * deadline or project count, ⋯. Switching the view only adds or removes content below it.
 */
export function EntryHeader({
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
    <div
      data-part="entry-header"
      className={cn('flex min-h-[52px] items-center gap-2.5 py-1.5', rowPadX)}
    >
      {handle}
      <h2 className="flex min-w-0 flex-1 text-[15px] font-medium text-ink">
        <Link
          to={`/s/${spaceId}/${path}/${entry.id}`}
          className={cn('min-w-0 truncate hover:underline', rowTarget)}
        >
          {entry.title}
        </Link>
      </h2>
      {kind === 'project' ? (
        <DeadlineBadge deadline={(entry as ProjectListEntry).deadline} variant="compact" />
      ) : (
        <span className="text-xs text-muted">
          {plural(((entry as AreaListEntry).projects ?? []).length, 'project', 'projects')}
        </span>
      )}
      {menu && <span className={rowControl}>{menu}</span>}
    </div>
  );
}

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
  const areaProjects = area?.projects ?? [];
  const footer = footerParts(entry, project);
  const hasTasks = (entry.openTasks ?? []).length > 0;
  // only what has content is rendered: an entry with nothing to show is just its header row
  const hasBody = !!entry.description || areaProjects.length > 0 || hasTasks || footer.length > 0;
  return (
    <article className={cn('rounded-xl border border-border-card bg-surface-raised', rowTap)}>
      <EntryHeader kind={kind} spaceId={spaceId} entry={entry} handle={handle} menu={menu} />
      {hasBody && (
        <div data-part="entry-body" className={cn('flex flex-col gap-3 pb-4', rowPadX)}>
          {entry.description && (
            <p className="line-clamp-3 text-[15px] text-muted">{entry.description}</p>
          )}
          {areaProjects.length > 0 && (
            <ul aria-label="Projects" className="flex flex-wrap gap-1.5">
              {areaProjects.map((p) => (
                <li key={p.id}>
                  <Link
                    to={`/s/${spaceId}/projects/${p.id}`}
                    className={cn(
                      'flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 text-xs text-on-primary-soft hover:underline',
                      rowControl,
                    )}
                  >
                    <span aria-hidden="true">▸</span>
                    {p.title}
                    <span
                      className={cn(
                        p.deadline && p.deadline < todayLocal() ? 'text-danger' : undefined,
                      )}
                    >
                      ·{' '}
                      {!p.deadline
                        ? 'no deadline'
                        : p.deadline < todayLocal()
                          ? 'overdue'
                          : formatDate(p.deadline)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <OpenTasks spaceId={spaceId} entry={entry} href={`/s/${spaceId}/${path}/${entry.id}`} />
          {footer.length > 0 && (
            <footer className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs text-muted">
              {footer.map((part, i) => (
                <span key={i} className="flex items-center gap-1">
                  {i > 0 && <span aria-hidden="true">·</span>}
                  {part.areaId ? (
                    <Link
                      to={`/s/${spaceId}/areas/${part.areaId}`}
                      className={cn('hover:underline', rowControl)}
                    >
                      {part.text}
                    </Link>
                  ) : (
                    part.text
                  )}
                </span>
              ))}
            </footer>
          )}
        </div>
      )}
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
  return (
    <div className={rowTap}>
      <EntryHeader kind={kind} spaceId={spaceId} entry={entry} handle={handle} menu={menu} />
    </div>
  );
}
