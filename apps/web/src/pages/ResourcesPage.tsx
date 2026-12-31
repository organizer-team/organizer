import { useOptionalSendTo, useSendToShortcut } from '../components/SendToProvider.tsx';
import { useHighlightItem } from '../lib/highlight.ts';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import type { ResourceEntry, TypedItem } from '@organizer/shared';
import { ApiError } from '@organizer/shared';
import { ArrowDownUp, FolderPlus, Link2, Library } from 'lucide-react';
import { useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { documentPath } from '../api/documents.ts';
import { listKey } from '../api/keys.ts';
import { useMe } from '../api/hooks.ts';
import { itemsOf, useMembers } from '../api/para.ts';
import { useFormerMembers } from '../api/people.ts';
import {
  folderPath,
  refOf,
  titleOf,
  useDropItem,
  useFolderActions,
  useFolders,
  useItemActions,
  useResources,
  type ItemRef,
} from '../api/storage.ts';
import { LoadMore } from '../components/SortableList.tsx';
import {
  FolderPickerDialog,
  KindIcon,
  NameDialog,
  RowMenu,
} from '../components/storage/pickers.tsx';
import { ContainerUnavailable } from '../components/storage/Unavailable.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button, HeaderAction } from '../components/ui/button.tsx';
import { SortMenu } from '../components/ui/menus.tsx';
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
}

function parsePrefs(raw: unknown): ResourcesPrefs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    sort: sorts.includes(r.sort as ResourceSort) ? (r.sort as ResourceSort) : 'manual',
    order: r.order === 'asc' || r.order === 'desc' ? r.order : 'asc',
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
export function sortEntries(entries: ResourceEntry[], prefs: ResourcesPrefs): ResourceEntry[] {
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
  const unlinkResource = useUnlinkResource(spaceId, folderId);
  const itemActions = useItemActions(spaceId, [
    ...listKey(spaceId, 'resources'),
    folderId ?? 'root',
  ]);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<FolderEntry | null>(null);
  const [moving, setMoving] = useState<
    { kind: 'folder'; folder: FolderEntry } | { kind: 'item'; item: ItemRef } | null
  >(null);

  const path = folderPath(folders.data ?? [], folderId);
  const current = path.at(-1);
  const title = folderId ? (current?.title ?? 'Folder') : 'Resources';
  const entries = sortEntries(itemsOf<ResourceEntry>(list.data), prefs);
  const folderEntries = entries.filter((e): e is FolderEntry => e.entry === 'folder');
  const metaOf = (item: TypedItem) => resourceMeta(item, { meId: me.data?.id, names });
  const otherEntries = entries.filter((e) => e.entry !== 'folder');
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
            <HeaderAction onClick={() => setCreating(true)}>
              <FolderPlus aria-hidden="true" />
              New folder
            </HeaderAction>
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
          ]}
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
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {folderEntries.map((e) => (
                    <FolderCard
                      key={e.id}
                      folder={e}
                      spaceId={spaceId}
                      canEdit={canEdit}
                      dropTarget={
                        dragged !== null && !(dragged.kind === 'folder' && dragged.id === e.id)
                      }
                      dropProps={dropProps(e.id, e.title)}
                      onDragStart={() =>
                        setDragged({
                          kind: 'folder',
                          id: e.id,
                          title: e.title,
                          parentId: e.parentId,
                          position: e.position,
                        })
                      }
                      onDragEnd={() => setDragged(null)}
                      onRename={() => setRenaming(e)}
                      onMove={() => setMoving({ kind: 'folder', folder: e })}
                      onDelete={() => folderActions.remove.mutate({ id: e.id, title: e.title })}
                    />
                  ))}
                </ul>
              </section>
            )}
            {otherEntries.length > 0 && (
              <section aria-labelledby="resources-items">
                <h2 id="resources-items" className={groupHeading}>
                  {folderId ? 'In this folder' : 'Items'} · {otherEntries.length}
                </h2>
                <ul className="@container/list flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
                  {otherEntries.map((e) =>
                    e.entry === 'item' ? (
                      <ItemRow
                        key={e.id}
                        item={e}
                        spaceId={spaceId}
                        base={base}
                        canEdit={canEdit}
                        meta={metaOf}
                        onActivate={() => setActiveItemId(e.id)}
                        onDragStart={(ev) => {
                          const ref = refOf(e as TypedItem);
                          setDragged({ kind: 'item', item: ref });
                          sendTo?.startDrag([ref], ev);
                        }}
                        onDragEnd={() => {
                          setDragged(null);
                          sendTo?.endDrag();
                        }}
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
                        spaceId={spaceId}
                        base={base}
                        canEdit={canEdit}
                        meta={metaOf}
                        onUnlink={() => unlinkResource.mutate(e)}
                      />
                    ) : null,
                  )}
                </ul>
              </section>
            )}
          </div>
        )}
        <LoadMore
          hasMore={list.hasNextPage}
          loading={list.isFetchingNextPage}
          onLoad={() => void list.fetchNextPage()}
        />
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
            : moving
              ? `“${titleOf(moving.item.title, moving.item.type)}”`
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
  spaceId,
  canEdit,
  dropTarget,
  dropProps,
  onDragStart,
  onDragEnd,
  onRename,
  onMove,
  onDelete,
}: {
  folder: FolderEntry;
  spaceId: string;
  canEdit: boolean;
  dropTarget: boolean;
  dropProps: object;
  onDragStart: () => void;
  onDragEnd: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  return (
    <li
      data-folder={folder.id}
      draggable={canEdit}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', folder.title);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={cn(
        'group flex min-w-0 items-center gap-3 rounded-xl border border-border-card bg-surface-raised p-3.5',
        rowTap,
        dropTarget && 'hover:bg-surface',
      )}
      {...dropProps}
    >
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
    </li>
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
  spaceId,
  base,
  canEdit,
  onActivate,
  onDragStart,
  onDragEnd,
  onMove,
  onArchive,
  onDelete,
  meta,
  menuExtra,
}: {
  item: ItemEntry;
  spaceId: string;
  base: string;
  canEdit: boolean;
  onActivate?: () => void;
  onDragStart: (e: React.DragEvent<HTMLLIElement>) => void;
  onDragEnd: () => void;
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
  return (
    <li
      ref={highlightRef}
      data-item={item.id}
      data-highlighted={highlighted || undefined}
      draggable={canEdit}
      onFocusCapture={onActivate}
      onMouseEnter={onActivate}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.title);
        onDragStart(e);
      }}
      onDragEnd={onDragEnd}
      className={cn(rowClass, highlighted && 'bg-plum-soft transition-colors')}
    >
      <KindIcon kind={item.type} tile />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <ItemTitle item={typed} spaceId={spaceId} base={base} />
        <span className="truncate text-xs text-muted">{meta(typed)}</span>
      </span>
      {canEdit && (
        <RowMenu
          title={titleOf(item.title, item.type)}
          className={rowControl}
          extra={menuExtra}
          actions={[
            { label: 'Move to…', onSelect: onMove },
            { label: 'Archive', onSelect: onArchive },
            { label: 'Delete', onSelect: onDelete },
          ]}
        />
      )}
    </li>
  );
}

/** An item stored elsewhere in Resources and linked to this folder: marked as a link. */
function LinkRow({
  entry,
  spaceId,
  base,
  canEdit,
  meta,
  onUnlink,
}: {
  entry: LinkEntry;
  spaceId: string;
  base: string;
  canEdit: boolean;
  meta: (item: TypedItem) => string;
  onUnlink: () => void;
}) {
  const label = titleOf(entry.item.title, entry.item.type);
  return (
    <li data-link={entry.linkId} className={rowClass}>
      <KindIcon kind={entry.item.type} tile />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <ItemTitle item={entry.item} spaceId={spaceId} base={base} />
        <span className="truncate text-xs text-muted">{meta(entry.item)}</span>
      </span>
      <span className="flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 text-xs text-muted">
        <Link2 aria-hidden="true" className="size-3" />
        Link
      </span>
      {canEdit && <UnlinkButton label={`Unlink ${label}`} onClick={onUnlink} />}
    </li>
  );
}
