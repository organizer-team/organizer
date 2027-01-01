import { generateKeyBetween } from 'fractional-indexing';
import { useOptionalSendTo, useSendToShortcut } from '../components/SendToProvider.tsx';
import { useHighlightItem } from '../lib/highlight.ts';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import type { ResourceEntry, TypedItem } from '@organizer/shared';
import { ApiError } from '@organizer/shared';
import {
  Archive,
  ArrowDownUp,
  FolderPlus,
  Link2,
  Library,
  ListChecks,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { documentPath } from '../api/documents.ts';
import { listKey } from '../api/keys.ts';
import { useMe } from '../api/hooks.ts';
import { itemsOf, useAreasList, useMembers, useProjectsList } from '../api/para.ts';
import { useFormerMembers } from '../api/people.ts';
import {
  folderPath,
  refOf,
  titleOf,
  useDropItem,
  useFolderActions,
  useFolders,
  useItemActions,
  useReorderResource,
  useResources,
  type ItemRef,
} from '../api/storage.ts';
import { LoadMore, SortableList } from '../components/SortableList.tsx';
import {
  FolderPickerDialog,
  KindIcon,
  NameDialog,
  RowMenu,
} from '../components/storage/pickers.tsx';
import { ContainerUnavailable } from '../components/storage/Unavailable.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button, HeaderAction, segmentedGroup, segmentedItem } from '../components/ui/button.tsx';
import { Checkbox } from '../components/ui/field.tsx';
import { FilterMenu, SortMenu } from '../components/ui/menus.tsx';
import { useListPrefs, type SortOrder } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { rowControl, rowTap, rowTarget } from '../components/ui/row.tsx';
import { cn } from '../lib/utils.ts';
import { FilterBar, showResults } from '../components/ui/filter-sheet.tsx';
import { resourceMeta } from '../lib/resource-meta.ts';
import { useUnlinkResource } from '../api/pages.ts';
import { UnlinkButton } from './ContainerPage.tsx';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { PageHeader } from './PageHeader.tsx';

// Resources (RS-*, plan section 5, step 7): the folder tree with a breadcrumb, subfolders first, then
// items and links; folders created, renamed, deleted and moved; items and folders dragged between
// folders (the API's depth, cycle, trash and archive refusals shown as toasts) or moved with "Move to…".

export const RESOURCES_PREFS_KEY = 'organizer.resourcesList';

export type ResourceSort = 'manual' | 'title' | 'updated' | 'created';
const sorts: ResourceSort[] = ['manual', 'title', 'updated', 'created'];
const sortLabels: Record<ResourceSort, string> = {
  manual: 'Manual',
  title: 'Title',
  updated: 'Recently updated',
  created: 'Date created',
};
const directionLabels: Record<Exclude<ResourceSort, 'manual'>, Record<SortOrder, string>> = {
  title: { asc: 'A–Z', desc: 'Z–A' },
  updated: { desc: 'Newest', asc: 'Oldest' },
  created: { desc: 'Newest', asc: 'Oldest' },
};
const defaultOrder: Record<ResourceSort, SortOrder> = {
  manual: 'asc',
  title: 'asc',
  updated: 'desc',
  created: 'desc',
};

interface ResourcesPrefs {
  sort: ResourceSort;
  order: SortOrder;
  view: 'compact' | 'descriptions';
  projectId: string | null;
  areaId: string | null;
}

function parsePrefs(raw: unknown): ResourcesPrefs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const projectId = typeof r.projectId === 'string' ? r.projectId : null;
  const areaId = projectId === null && typeof r.areaId === 'string' ? r.areaId : null;
  return {
    sort: sorts.includes(r.sort as ResourceSort) ? (r.sort as ResourceSort) : 'manual',
    order: r.order === 'asc' || r.order === 'desc' ? r.order : 'asc',
    view: r.view === 'descriptions' ? 'descriptions' : 'compact',
    projectId,
    areaId,
  };
}

type FolderEntry = Extract<ResourceEntry, { entry: 'folder' }>;
type ItemEntry = Extract<ResourceEntry, { entry: 'item' }>;
type LinkEntry = Extract<ResourceEntry, { entry: 'link' }>;

/** The fields a sort reads: a link entry sorts by its item. */
const sortFields = (e: ResourceEntry) =>
  e.entry === 'link'
    ? { title: e.item.title, updatedAt: e.item.updatedAt, createdAt: e.item.createdAt }
    : e;

/** Subfolders first, then items and links; inside each group the chosen sort (manual: the API order). */
export function sortEntries(
  entries: ResourceEntry[],
  prefs: Pick<ResourcesPrefs, 'sort' | 'order'>,
): ResourceEntry[] {
  const folders = entries.filter((e) => e.entry === 'folder');
  const rest = entries.filter((e) => e.entry !== 'folder');
  if (prefs.sort === 'manual') return [...folders, ...rest];
  const dir = prefs.order === 'asc' ? 1 : -1;
  const cmp = (a: ResourceEntry, b: ResourceEntry) => {
    const x = sortFields(a);
    const y = sortFields(b);
    const key =
      prefs.sort === 'title'
        ? x.title.toLowerCase().localeCompare(y.title.toLowerCase())
        : prefs.sort === 'updated'
          ? x.updatedAt.localeCompare(y.updatedAt)
          : x.createdAt.localeCompare(y.createdAt);
    return key * dir;
  };
  return [...folders.sort(cmp), ...rest.sort(cmp)];
}

/** What is being dragged (kept in state: `dataTransfer` cannot be read during dragover). */
type Dragged =
  | { kind: 'folder'; id: string; title: string; parentId: string | null; position: string }
  | { kind: 'item'; item: ItemRef };

export function ResourcesPage() {
  useDocumentTitle('Resources');
  const { spaceId = '', folderId } = useParams();
  const base = folderId ? `/s/${spaceId}/resources/f/${folderId}` : `/s/${spaceId}/resources`;
  return (
    <PanelLayout base={base}>
      <ResourcesContent
        key={folderId ?? 'root'}
        spaceId={spaceId}
        folderId={folderId ?? null}
        base={base}
      />
    </PanelLayout>
  );
}

function ResourcesContent({
  spaceId,
  folderId,
  base,
}: {
  spaceId: string;
  folderId: string | null;
  base: string;
}) {
  const list = useResources(spaceId, folderId);
  const folders = useFolders(spaceId);
  const projects = useProjectsList(spaceId, { status: 'active', sort: 'title', order: 'asc' });
  const projectList = itemsOf(projects.data);
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' });
  const areaList = itemsOf(areas.data);
  const me = useMe();
  const members = useMembers(spaceId);
  const former = useFormerMembers(spaceId);
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of former.data ?? []) m.set(f.userId, f.name);
    for (const x of members.data ?? []) m.set(x.userId, x.name);
    return m;
  }, [members.data, former.data]);
  const canEdit = useCanEdit(spaceId);
  const itemMenu = useItemMenu(spaceId);
  const sendTo = useOptionalSendTo();
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [prefs, setPrefs] = useListPrefs(RESOURCES_PREFS_KEY, parsePrefs);
  const folderActions = useFolderActions(spaceId);
  const drop = useDropItem(spaceId);
  const reorder = useReorderResource(spaceId, folderId);
  const unlinkResource = useUnlinkResource(spaceId, folderId);
  const itemActions = useItemActions(spaceId, [
    ...listKey(spaceId, 'resources'),
    folderId ?? 'root',
  ]);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<FolderEntry | null>(null);
  const [moving, setMoving] = useState<
    | { kind: 'folder'; folder: FolderEntry }
    | { kind: 'item'; item: ItemRef }
    | { kind: 'batch'; items: ItemRef[] }
    | null
  >(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!filtersOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFiltersOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (t instanceof Node && !filterPopoverRef.current?.contains(t)) {
        // menus rendered in portals (FilterMenu) should not close the popover
        if (t instanceof Element && t.closest('[role="menu"]')) return;
        setFiltersOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [filtersOpen]);

  const path = folderPath(folders.data ?? [], folderId);
  const current = path.at(-1);
  const title = folderId ? (current?.title ?? 'Folder') : 'Resources';
  const allEntries = sortEntries(itemsOf<ResourceEntry>(list.data), prefs);
  const activeProjectId = prefs.projectId;
  const activeAreaId = prefs.areaId;
  const filtered = activeProjectId !== null || activeAreaId !== null;
  const matchesFilter = (e: ResourceEntry): boolean => {
    if (!filtered) return true;
    if (e.entry === 'folder') return false;
    const links = e.entry === 'item' ? e.links : [];
    if (activeProjectId) return links.some((l) => l.kind === 'project' && l.id === activeProjectId);
    if (activeAreaId) return links.some((l) => l.kind === 'area' && l.id === activeAreaId);
    return true;
  };
  const entries = filtered ? allEntries.filter(matchesFilter) : allEntries;
  const folderEntries = entries.filter((e): e is FolderEntry => e.entry === 'folder');
  const metaOf = (item: TypedItem) => resourceMeta(item, { meId: me.data?.id, names });
  const otherEntries = entries.filter((e) => e.entry !== 'folder');
  const selectableItems = otherEntries.filter((e): e is ItemEntry => e.entry === 'item');
  const selectableIds = selectableItems.map((e) => e.id);
  const shownIds = new Set(selectableIds);
  const selection = selectableItems.filter((e) => selected.has(e.id));
  const selecting = canEdit && selectMode;
  const allSelected = selectableItems.length > 0 && selection.length === selectableItems.length;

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
        const a = selectableIds.indexOf(lastSelectedId);
        const b = selectableIds.indexOf(id);
        if (a !== -1 && b !== -1) {
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i += 1) {
            const target = selectableIds[i];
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

  const clearFilters = () => setPrefs({ projectId: null, areaId: null });
  const manualSortable = prefs.sort === 'manual' && canEdit && !selecting && !filtered;

  const moveFolderRow = (id: string, toIndex: number): boolean => {
    const rest = folderEntries.filter((f) => f.id !== id);
    const before = rest[toIndex - 1]?.position ?? null;
    const after = rest[toIndex]?.position ?? null;
    let position: string;
    try {
      position = generateKeyBetween(before, after);
    } catch {
      return false;
    }
    reorder.mutate({ kind: 'folder', id, position });
    return true;
  };

  const entryKey = (e: ResourceEntry) => (e.entry === 'link' ? e.linkId : e.id);
  const entryLabel = (e: ResourceEntry) =>
    e.entry === 'folder'
      ? e.title
      : e.entry === 'link'
        ? titleOf(e.item.title, e.item.type)
        : titleOf(e.title, e.type);

  const moveOtherRow = (id: string, toIndex: number): boolean => {
    const target = otherEntries.find((e) => entryKey(e) === id);
    if (!target) return false;
    const rest = otherEntries.filter((e) => entryKey(e) !== id);
    const before = rest[toIndex - 1]?.position ?? null;
    const after = rest[toIndex]?.position ?? null;
    let position: string;
    try {
      position = generateKeyBetween(before, after);
    } catch {
      return false;
    }
    if (target.entry === 'link') {
      reorder.mutate({ kind: 'link', linkId: target.linkId, position });
    } else {
      reorder.mutate({ kind: 'item', type: target.type, id: target.id, position });
    }
    return true;
  };
  useSendToShortcut({
    canEdit,
    getItems: () => {
      const hit = otherEntries.find((e) => e.entry === 'item' && e.id === activeItemId);
      return hit && hit.entry === 'item' ? [refOf(hit as TypedItem)] : [];
    },
  });
  const notFound = list.isError && list.error instanceof ApiError && list.error.status === 404;

  /** Drops onto a folder (`null`: the Resources root). */
  const dropOn = (target: string | null, targetTitle: string) => {
    const d = dragged;
    setDragged(null);
    if (!d || !canEdit) return;
    if (d.kind === 'folder') {
      // onto itself or its current parent: nothing to move
      if (d.id === target || d.parentId === target) return;
      folderActions.move.mutate({
        id: d.id,
        title: d.title,
        parentId: target,
        parentTitle: targetTitle,
        fromParentId: d.parentId,
        fromPosition: d.position,
      });
      return;
    }
    if (d.item.home === 'resources' && d.item.folderId === target) return;
    drop.mutate({ item: d.item, folderId: target, folderTitle: targetTitle });
  };
  const dropProps = (target: string | null, targetTitle: string) =>
    canEdit
      ? {
          onDragOver: (e: DragEvent) => {
            if (!dragged) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            dropOn(target, targetTitle);
          },
        }
      : {};

  const dir = prefs.sort === 'manual' ? null : directionLabels[prefs.sort];
  const narrow = useNarrow();

  return (
    <Page width="wide">
      {itemMenu.dialog}
      <PageHeader
        title={title}
        before={
          <nav
            aria-label="Breadcrumb"
            className="mb-2 flex flex-wrap items-center gap-1 text-sm text-muted"
          >
            <Link
              to={`/s/${spaceId}/resources`}
              className="rounded px-1 hover:text-ink"
              {...dropProps(null, 'Resources')}
            >
              Resources
            </Link>
            {path.slice(0, -1).map((f) => (
              <span key={f.id} className="flex items-center gap-1">
                <span aria-hidden="true">/</span>
                <Link
                  to={`/s/${spaceId}/resources/f/${f.id}`}
                  className="rounded px-1 hover:text-ink"
                  {...dropProps(f.id, f.title)}
                >
                  {f.title}
                </Link>
              </span>
            ))}
            {folderId && current && (
              <span className="flex items-center gap-1">
                <span aria-hidden="true">/</span>
                <span aria-current="page" className="px-1 text-ink">
                  {current.title}
                </span>
              </span>
            )}
          </nav>
        }
        actions={
          canEdit &&
          !notFound && (
            <>
              {selecting ? (
                <HeaderAction onClick={leaveSelection}>
                  <X aria-hidden="true" />
                  Cancel selection
                </HeaderAction>
              ) : (
                <HeaderAction onClick={() => setSelectMode(true)}>
                  <ListChecks aria-hidden="true" />
                  Select
                </HeaderAction>
              )}
              <HeaderAction onClick={() => setCreating(true)}>
                <FolderPlus aria-hidden="true" />
                New folder
              </HeaderAction>
            </>
          )
        }
      />
      {narrow ? (
        <FilterBar
          resultLabel={showResults(
            list.isSuccess ? entries.length : undefined,
            ['entry', 'entries'],
            !list.hasNextPage,
          )}
          sections={[
            {
              kind: 'choice',
              id: 'sort',
              label: 'Sort by',
              options: sorts.map((v) => ({ value: v, label: sortLabels[v] })),
              value: prefs.sort,
              onChange: (v) => {
                const sort = v as ResourceSort;
                setPrefs({ sort, order: defaultOrder[sort] });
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
                    onChange: (v: string) => setPrefs({ order: v as SortOrder }),
                  },
                ]
              : []),
            {
              kind: 'choice',
              id: 'view',
              label: 'View',
              options: [
                { value: 'compact', label: 'Compact' },
                { value: 'descriptions', label: 'With descriptions' },
              ],
              value: prefs.view,
              onChange: (v) => setPrefs({ view: v as ResourcesPrefs['view'] }),
            },
            {
              kind: 'multi',
              id: 'project',
              label: 'Project',
              options: projectList.map((p) => ({ value: p.id, label: p.title })),
              selected: activeProjectId ? [activeProjectId] : [],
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
              selected: activeAreaId ? [activeAreaId] : [],
              onChange: (v) => {
                const next = v.at(-1) ?? null;
                setPrefs({ areaId: next, ...(next ? { projectId: null } : {}) });
              },
              empty: areas.isPending ? 'Loading…' : 'No areas.',
            },
          ]}
          onReset={clearFilters}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <SortMenu
            sorts={sorts}
            labels={sortLabels}
            value={prefs.sort}
            onSort={(sort) => setPrefs({ sort, order: defaultOrder[sort] })}
            direction={
              dir
                ? { value: prefs.order, labels: dir, onChange: (order) => setPrefs({ order }) }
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
          <div ref={filterPopoverRef} className="relative">
            <Button
              variant="secondary"
              size="sm"
              type="button"
              aria-expanded={filtersOpen}
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen((o) => !o)}
            >
              <SlidersHorizontal aria-hidden="true" />
              Filter
              {filtered && ' · 1'}
            </Button>
            {filtersOpen && (
              <div
                role="dialog"
                aria-label="Filters"
                className="absolute left-0 top-full z-30 mt-2 flex min-w-72 flex-col gap-3 rounded-xl border border-border-strong bg-surface-raised p-3 shadow-[0_12px_32px_color-mix(in_srgb,var(--ink)_16%,transparent)]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <FilterMenu
                    name="Project"
                    options={projectList.map((p) => ({ value: p.id, label: p.title }))}
                    selected={activeProjectId ? [activeProjectId] : []}
                    onChange={(v) => {
                      const next = v[0] ?? null;
                      setPrefs({ projectId: next, ...(next ? { areaId: null } : {}) });
                    }}
                    empty={projects.isPending ? 'Loading…' : 'No active projects.'}
                  />
                  <FilterMenu
                    name="Area"
                    options={areaList.map((a) => ({ value: a.id, label: a.title }))}
                    selected={activeAreaId ? [activeAreaId] : []}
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
                <div role="group" aria-label="View" className={segmentedGroup}>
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
            )}
          </div>
        </div>
      )}

      <section aria-label="Folder contents" className="mt-4">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : notFound ? (
          <ContainerUnavailable
            id={folderId ?? ''}
            noun="folder"
            back={{ to: `/s/${spaceId}/resources`, label: 'Go to Resources' }}
            archiveTo={`/s/${spaceId}/archive`}
          />
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load this folder.</p>
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
            <Library aria-hidden="true" className="size-8 text-accent" />
            <p className="text-muted">{folderId ? 'This folder is empty.' : 'No resources yet.'}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {folderEntries.length > 0 && (
              <section aria-labelledby="resources-folders">
                <h2 id="resources-folders" className={groupHeading}>
                  Folders
                </h2>
                <SortableList
                  aria-label="Folders"
                  items={folderEntries}
                  getId={(e) => e.id}
                  getLabel={(e) => e.title}
                  enabled={manualSortable}
                  onMove={moveFolderRow}
                  getItemProps={(e) => ({
                    draggable: canEdit,
                    onDragStart: (ev) => {
                      ev.dataTransfer.effectAllowed = 'move';
                      ev.dataTransfer.setData('text/plain', e.title);
                      setDragged({
                        kind: 'folder',
                        id: e.id,
                        title: e.title,
                        parentId: e.parentId,
                        position: e.position,
                      });
                    },
                    onDragEnd: () => setDragged(null),
                    ...dropProps(e.id, e.title),
                  })}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                  renderItem={(e, handle) => (
                    <FolderCard
                      key={e.id}
                      folder={e}
                      handle={handle}
                      spaceId={spaceId}
                      canEdit={canEdit}
                      dropTarget={
                        dragged !== null && !(dragged.kind === 'folder' && dragged.id === e.id)
                      }
                      onRename={() => setRenaming(e)}
                      onMove={() => setMoving({ kind: 'folder', folder: e })}
                      onDelete={() => folderActions.remove.mutate({ id: e.id, title: e.title })}
                    />
                  )}
                />
              </section>
            )}
            {otherEntries.length > 0 && (
              <section aria-labelledby="resources-items">
                <h2 id="resources-items" className={groupHeading}>
                  {folderId ? 'In this folder' : 'Items'} · {otherEntries.length}
                </h2>
                <SortableList
                  aria-label={folderId ? 'In this folder' : 'Items'}
                  items={otherEntries}
                  getId={entryKey}
                  getLabel={entryLabel}
                  enabled={manualSortable}
                  onMove={moveOtherRow}
                  getItemProps={(e) =>
                    e.entry === 'item'
                      ? {
                          draggable: canEdit,
                          onDragStart: (ev) => {
                            ev.dataTransfer.effectAllowed = 'move';
                            ev.dataTransfer.setData('text/plain', e.title);
                            const ref = refOf(e as TypedItem);
                            setDragged({ kind: 'item', item: ref });
                            sendTo?.startDrag([ref], ev);
                          },
                          onDragEnd: () => {
                            setDragged(null);
                            sendTo?.endDrag();
                          },
                        }
                      : {}
                  }
                  className="@container/list flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
                  renderItem={(e, handle) =>
                    e.entry === 'item' ? (
                      <ItemRow
                        key={e.id}
                        item={e}
                        handle={handle}
                        spaceId={spaceId}
                        base={base}
                        canEdit={canEdit}
                        descriptions={prefs.view === 'descriptions'}
                        selecting={selecting}
                        isSelected={selected.has(e.id)}
                        onToggleSelect={toggleSelect}
                        meta={metaOf}
                        onActivate={() => setActiveItemId(e.id)}
                        onMove={() => setMoving({ kind: 'item', item: refOf(e as TypedItem) })}
                        menuExtra={itemMenu.items(refOf(e as TypedItem), { canEdit })}
                        onArchive={() =>
                          itemActions.mutate({
                            items: [refOf(e as TypedItem)],
                            action: { kind: 'archive' },
                          })
                        }
                        onDelete={() =>
                          itemActions.mutate({
                            items: [refOf(e as TypedItem)],
                            action: { kind: 'trash' },
                          })
                        }
                      />
                    ) : e.entry === 'link' ? (
                      <LinkRow
                        key={e.linkId}
                        entry={e}
                        handle={handle}
                        spaceId={spaceId}
                        base={base}
                        canEdit={canEdit}
                        descriptions={prefs.view === 'descriptions'}
                        meta={metaOf}
                        onUnlink={() => unlinkResource.mutate(e)}
                      />
                    ) : null
                  }
                />
              </section>
            )}
          </div>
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
                onChange={() => setSelected(allSelected ? new Set() : new Set(selectableIds))}
              />
              Select all
            </label>
            <span aria-live="polite" className="mr-auto text-muted">
              {selection.length} selected
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0 || itemActions.isPending}
              onClick={() =>
                setMoving({
                  kind: 'batch',
                  items: selection.map((e) => refOf(e as TypedItem)),
                })
              }
            >
              Move to…
            </Button>
            {sendTo && (
              <Button
                size="sm"
                variant="secondary"
                disabled={selection.length === 0 || itemActions.isPending}
                onClick={() => sendTo.openSendToMenu(selection.map((e) => refOf(e as TypedItem)))}
              >
                Send to…
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0 || itemActions.isPending}
              onClick={() => {
                const items = selection.map((e) => refOf(e as TypedItem));
                leaveSelection();
                itemActions.mutate({ items, action: { kind: 'archive' } });
              }}
            >
              <Archive aria-hidden="true" />
              Archive
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0 || itemActions.isPending}
              onClick={() => {
                const items = selection.map((e) => refOf(e as TypedItem));
                leaveSelection();
                itemActions.mutate({ items, action: { kind: 'trash' } });
              }}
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
        <p className="mt-5 text-[13px] text-muted">
          Resources is where items are stored. Projects and areas only link to them, so one document
          can appear in several places.
        </p>
      </section>

      <NameDialog
        open={creating}
        title="New folder"
        label="Folder name"
        submitLabel="Create"
        onClose={() => setCreating(false)}
        onSubmit={(name) => {
          setCreating(false);
          folderActions.create.mutate({ parentId: folderId, title: name });
        }}
      />
      <NameDialog
        open={renaming !== null}
        title="Rename folder"
        label="Folder name"
        initial={renaming?.title ?? ''}
        submitLabel="Rename"
        onClose={() => setRenaming(null)}
        onSubmit={(name) => {
          const f = renaming;
          setRenaming(null);
          if (f && name !== f.title)
            folderActions.rename.mutate({ id: f.id, title: name, baseVersion: f.version });
        }}
      />
      <FolderPickerDialog
        open={moving !== null}
        spaceId={spaceId}
        what={
          moving?.kind === 'folder'
            ? `“${moving.folder.title}”`
            : moving?.kind === 'item'
              ? `“${titleOf(moving.item.title, moving.item.type)}”`
              : moving?.kind === 'batch'
                ? `${moving.items.length} ${moving.items.length === 1 ? 'item' : 'items'}`
                : ''
        }
        exclude={moving?.kind === 'folder' ? [moving.folder.id] : []}
        current={folderId}
        onClose={() => setMoving(null)}
        onPick={(target, targetTitle) => {
          const m = moving;
          setMoving(null);
          if (!m) return;
          if (m.kind === 'folder') {
            if (m.folder.parentId === target) return;
            folderActions.move.mutate({
              id: m.folder.id,
              title: m.folder.title,
              parentId: target,
              parentTitle: targetTitle,
              fromParentId: m.folder.parentId,
              fromPosition: m.folder.position,
            });
          } else if (m.kind === 'batch') {
            leaveSelection();
            itemActions.mutate({
              items: m.items,
              action: { kind: 'move', folderId: target, folderTitle: targetTitle },
            });
          } else
            itemActions.mutate({
              items: [m.item],
              action: { kind: 'move', folderId: target, folderTitle: targetTitle },
            });
        }}
      />
    </Page>
  );
}

// whole-row tap (2026-12-29): the title link covers its row or card, the ⋯ menu sits above it
const rowClass = cn('group flex min-h-[52px] items-center gap-3 px-4 py-1.5', rowTap);
const titleClass = cn('min-w-0 flex-1 truncate text-[15px] text-ink hover:underline', rowTarget);
// List rows (2026-12-29, a container query on the list `list`): one line from 25 rem (icon 32 +
// title 16 rem + ⋯ 36 or the Link pill ~60 + gaps and padding), below that the title takes up to
// two lines.
const rowTitleClass = cn(
  'min-w-0 flex-1 text-[15px] text-ink hover:underline',
  'line-clamp-2 break-words @min-[25rem]/list:line-clamp-1 @min-[25rem]/list:break-all',
  rowTarget,
);

const groupHeading = 'mb-2 text-xs font-semibold tracking-wider text-muted uppercase';

/** "12 items", "3 folders, 8 items", "1 folder", "Empty" (WResources.dc.html folder card meta). */
export function folderCountLabel({
  folderCount,
  itemCount,
}: {
  folderCount: number;
  itemCount: number;
}): string {
  const parts: string[] = [];
  if (folderCount > 0) parts.push(folderCount === 1 ? '1 folder' : `${folderCount} folders`);
  if (itemCount > 0 || folderCount === 0)
    parts.push(itemCount === 1 ? '1 item' : `${itemCount} items`);
  return parts.join(', ');
}

/** A folder card of the grid (WResources.dc.html): icon, name, folder and item counts; a drop target. */
function FolderCard({
  folder,
  handle,
  spaceId,
  canEdit,
  dropTarget,
  onRename,
  onMove,
  onDelete,
}: {
  folder: FolderEntry;
  handle?: ReactNode;
  spaceId: string;
  canEdit: boolean;
  dropTarget: boolean;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      data-folder={folder.id}
      className={cn(
        'group flex min-w-0 items-center gap-3 rounded-xl border border-border-card bg-surface-raised p-3.5',
        rowTap,
        dropTarget && 'hover:bg-surface',
      )}
    >
      {handle && <span className={rowControl}>{handle}</span>}
      <KindIcon kind="folder" tile />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Link
          to={`/s/${spaceId}/resources/f/${folder.id}`}
          className={cn(titleClass, 'flex-none font-medium')}
        >
          {folder.title}
        </Link>
        <span className="text-xs text-muted">{folderCountLabel(folder)}</span>
      </span>
      {canEdit && (
        <RowMenu
          title={folder.title}
          className={rowControl}
          actions={[
            { label: 'Rename', onSelect: onRename },
            { label: 'Move to…', onSelect: onMove },
            { label: 'Delete', onSelect: onDelete },
          ]}
        />
      )}
    </div>
  );
}

function ItemTitle({
  item,
  spaceId,
  base,
  children,
}: {
  item: TypedItem;
  spaceId: string;
  base: string;
  children?: ReactNode;
}) {
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const label = titleOf(item.title, item.type);
  if (item.type === 'document')
    return (
      <Link
        to={documentPath(spaceId, item.id)}
        state={{ from: { path: base, label: 'Resources' } }}
        className={rowTitleClass}
      >
        {label}
        {children}
      </Link>
    );
  const l = item.type === 'task' ? taskLink(item.id) : eventLink(item.id);
  return (
    <Link
      to={l.to}
      state={l.state}
      replace={l.replace}
      {...(item.type === 'task' ? { 'data-task-link': item.id } : { 'data-event-link': item.id })}
      className={rowTitleClass}
    >
      {label}
      {children}
    </Link>
  );
}

function ItemRow({
  item,
  handle,
  spaceId,
  base,
  canEdit,
  descriptions,
  selecting,
  isSelected,
  onToggleSelect,
  onActivate,
  onMove,
  onArchive,
  onDelete,
  meta,
  menuExtra,
}: {
  item: ItemEntry;
  handle?: ReactNode;
  spaceId: string;
  base: string;
  canEdit: boolean;
  descriptions: boolean;
  selecting: boolean;
  isSelected: boolean;
  onToggleSelect: (id: string, shift: boolean) => void;
  onActivate?: () => void;
  onMove: () => void;
  onArchive: () => void;
  /** To the Trash with Undo (PA-19). */
  onDelete: () => void;
  meta: (item: TypedItem) => string;
  /** Change type › and Create project / area from this… (`useItemMenu`). */
  menuExtra?: ReactNode;
}) {
  const typed = item as TypedItem;
  const { active: highlighted, bindRef: highlightRef } = useHighlightItem(item.id);
  const label = titleOf(item.title, item.type);
  return (
    <div
      ref={highlightRef}
      data-item={item.id}
      data-highlighted={highlighted || isSelected || undefined}
      onFocusCapture={onActivate}
      onMouseEnter={onActivate}
      className={cn(rowClass, (highlighted || isSelected) && 'bg-plum-soft transition-colors')}
    >
      {selecting ? (
        <label data-check-area="" className={cn('flex shrink-0', rowControl)}>
          <Checkbox
            className="size-4 shrink-0"
            checked={isSelected}
            aria-label={`Select ${label}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(item.id, e.shiftKey);
            }}
            onChange={() => {}}
          />
        </label>
      ) : (
        handle && <span className={rowControl}>{handle}</span>
      )}
      <KindIcon kind={item.type} tile />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <ItemTitle item={typed} spaceId={spaceId} base={base} />
        {descriptions && item.description !== '' && (
          <p
            data-part="description"
            className="line-clamp-2 min-w-0 text-[13px] whitespace-pre-line text-muted @min-[25rem]/list:line-clamp-1"
          >
            {item.description}
          </p>
        )}
        <span className="truncate text-xs text-muted">{meta(typed)}</span>
      </span>
      {canEdit && (
        <RowMenu
          title={label}
          className={rowControl}
          extra={menuExtra}
          actions={[
            { label: 'Move to…', onSelect: onMove },
            { label: 'Archive', onSelect: onArchive },
            { label: 'Delete', onSelect: onDelete },
          ]}
        />
      )}
    </div>
  );
}

/** An item stored elsewhere in Resources and linked to this folder: marked as a link. */
function LinkRow({
  entry,
  handle,
  spaceId,
  base,
  canEdit,
  descriptions,
  meta,
  onUnlink,
}: {
  entry: LinkEntry;
  handle?: ReactNode;
  spaceId: string;
  base: string;
  canEdit: boolean;
  descriptions: boolean;
  meta: (item: TypedItem) => string;
  onUnlink: () => void;
}) {
  const label = titleOf(entry.item.title, entry.item.type);
  return (
    <div data-link={entry.linkId} className={rowClass}>
      {handle && <span className={rowControl}>{handle}</span>}
      <KindIcon kind={entry.item.type} tile />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <ItemTitle item={entry.item} spaceId={spaceId} base={base} />
        {descriptions && entry.item.description !== '' && (
          <p
            data-part="description"
            className="line-clamp-2 min-w-0 text-[13px] whitespace-pre-line text-muted @min-[25rem]/list:line-clamp-1"
          >
            {entry.item.description}
          </p>
        )}
        <span className="truncate text-xs text-muted">{meta(entry.item)}</span>
      </span>
      <span className="flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-xs text-muted">
        <Link2 aria-hidden="true" className="size-3" />
        Link
      </span>
      {canEdit && <UnlinkButton label={`Unlink ${label}`} onClick={onUnlink} />}
    </div>
  );
}
