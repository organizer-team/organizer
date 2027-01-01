import type { ArchiveEntry } from '@organizer/shared';
import { useDocumentTitle } from '../lib/document-title.ts';
import { Archive } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { documentPath } from '../api/documents.ts';
import { useMe } from '../api/hooks.ts';
import { itemsOf, useMembers } from '../api/para.ts';
import { labelOf, useArchive, useTrashEntry, useUnarchive } from '../api/storage.ts';
import { LoadMore } from '../components/SortableList.tsx';
import { useDebounced } from '../components/search/SearchPalette.tsx';
import { KindIcon, kindLabels } from '../components/storage/pickers.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatDate, todayLocal } from '../lib/dates.ts';
import { useCanEdit } from '../lib/role.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { cn } from '../lib/utils.ts';
import { rowControl, rowTap, rowTarget } from '../components/ui/row.tsx';
import { FilterBar, showResults } from '../components/ui/filter-sheet.tsx';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';
import { SearchInput } from '../components/ui/field.tsx';

// Archive (AR-*, ADR-021, plan section 5, step 7): archived projects, areas, folders and items grouped
// by kind, newest first; Unarchive (the toast says where it went when its place is gone); archived
// items open read only (their own pages and panels show "archived and read only"). Delete moves an
// entry to the Trash, still archived (PA-20), with Undo.

type Kind = ArchiveEntry['type'];
/**
 * WArchive.dc.html groups; tasks and events are not Resources (2026-12-28), so items are split by
 * kind: Inbox (inbox entries, 0009; first, like the API's sections), Projects, Areas, Folders,
 * Documents, Tasks, Calendar.
 */
const groups: { kinds: Kind[]; label: string }[] = [
  { kinds: ['inbox'], label: 'Inbox' },
  { kinds: ['project'], label: 'Projects' },
  { kinds: ['area'], label: 'Areas' },
  { kinds: ['folder'], label: 'Folders' },
  { kinds: ['document'], label: 'Documents' },
  { kinds: ['task'], label: 'Tasks' },
  { kinds: ['event'], label: 'Calendar' },
];

const dayMonth = (instant: string) => formatDate(todayLocal(new Date(instant)));

/**
 * WArchive.dc.html meta lines: "Completed · archived 2 Nov by you" (project), "Archived 1 Dec · 14
 * linked items" (area), "Task · done · archived 20 Nov", "Event · 12 Oct · archived 13 Oct",
 * "Document · archived 3 Mar" (by whom only when known; parts the server does not send are left out).
 */
export function archiveMeta(e: ArchiveEntry, name: (id: string) => string | undefined): string {
  const who = e.archivedBy ? name(e.archivedBy) : undefined;
  const archived = `archived ${dayMonth(e.archivedAt)}${who ? ` by ${who}` : ''}`;
  if (e.type === 'area') {
    const n = e.linkCount;
    return [
      `A${archived.slice(1)}`,
      n === undefined ? null : `${n} linked ${n === 1 ? 'item' : 'items'}`,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (e.type === 'project' && e.status)
    return `${e.status === 'completed' ? 'Completed' : 'Active'} · ${archived}`;
  const parts: string[] = [kindLabels[e.type]];
  if (e.type === 'task' && e.done) parts.push('done');
  if (e.type === 'event') {
    if (e.allDay && e.startDate) parts.push(formatDate(e.startDate));
    else if (e.startsAt) parts.push(dayMonth(e.startsAt));
  }
  parts.push(archived);
  return parts.join(' · ');
}

export function ArchivePage() {
  useDocumentTitle('Archive');
  const { spaceId = '' } = useParams();
  const base = `/s/${spaceId}/archive`;
  return (
    <PanelLayout base={base}>
      <ArchiveContent spaceId={spaceId} base={base} />
    </PanelLayout>
  );
}

function ArchiveContent({ spaceId, base }: { spaceId: string; base: string }) {
  const [q, setQ] = useState('');
  // like the search palette: one request after typing pauses
  const debounced = useDebounced(q.trim(), 250);
  const list = useArchive(spaceId, debounced);
  const canEdit = useCanEdit(spaceId);
  const unarchive = useUnarchive(spaceId);
  const trash = useTrashEntry(spaceId);
  const entries = itemsOf<ArchiveEntry>(list.data);
  const me = useMe();
  const members = useMembers(spaceId);
  const nameOf = (id: string) =>
    id === me.data?.id ? 'you' : members.data?.find((m) => m.userId === id)?.name;
  const narrow = useNarrow();
  const search = (className: string) => (
    <SearchInput
      aria-label="Filter archive"
      placeholder="Filter archive"
      value={q}
      onChange={(e) => setQ(e.target.value)}
      className={className}
    />
  );
  return (
    <Page width="wide">
      <PageHeader
        title="Archive"
        subtitle="Finished things you want to keep. Read-only until you unarchive them. Kept forever."
        actions={narrow ? undefined : search('w-60')}
      />
      {narrow && (
        <FilterBar
          resultLabel={showResults(
            list.isSuccess ? entries.length : undefined,
            ['entry', 'entries'],
            !list.hasNextPage,
          )}
          onReset={() => setQ('')}
          sections={[
            {
              kind: 'custom',
              id: 'q',
              label: 'Filter by title',
              content: search('w-full'),
              chips: q.trim()
                ? [{ key: 'q', label: `Title: ${q.trim()}`, onRemove: () => setQ('') }]
                : [],
            },
          ]}
        />
      )}
      <section aria-label="Archived" className="mt-6">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the Archive.</p>
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
            <Archive aria-hidden="true" className="size-8 text-accent" />
            <p className="text-muted">{q.trim() ? 'Nothing matches.' : 'Nothing archived.'}</p>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {groups.map((g) => {
              const rows = entries.filter((e) => g.kinds.includes(e.type));
              if (rows.length === 0) return null;
              return (
                <section key={g.label} aria-label={g.label}>
                  <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">
                    {g.label} · {rows.length}
                  </h2>
                  <ul className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
                    {rows.map((e) => (
                      <li
                        key={e.id}
                        className={cn(
                          'flex min-h-[54px] items-center gap-3 px-4 py-1.5',
                          opensPage(e) && rowTap,
                        )}
                      >
                        <KindIcon kind={e.type} tile />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <EntryTitle entry={e} spaceId={spaceId} base={base} />
                          <span className="truncate text-xs text-muted">
                            {archiveMeta(e, nameOf)}
                          </span>
                        </span>
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className={rowControl}
                            aria-label={`Unarchive ${labelOf(e)}`}
                            disabled={unarchive.isPending && unarchive.variables?.id === e.id}
                            onClick={() => unarchive.mutate(e)}
                          >
                            Unarchive
                          </Button>
                        )}
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className={rowControl}
                            aria-label={`Delete ${labelOf(e)}`}
                            disabled={trash.isPending && trash.variables?.id === e.id}
                            onClick={() =>
                              trash.mutate({ type: e.type, id: e.id, title: labelOf(e) })
                            }
                          >
                            Delete
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
        <LoadMore
          hasMore={list.hasNextPage}
          loading={list.isFetchingNextPage}
          onLoad={() => void list.fetchNextPage()}
        />
      </section>
    </Page>
  );
}

// whole-row tap (2026-12-29): the title link covers the row; Unarchive and Delete sit above it
const titleClass = cn('min-w-0 flex-1 truncate text-[15px] text-ink hover:underline', rowTarget);

/** Folders and inbox entries have no page of their own yet: their rows open nothing. */
const opensPage = (e: ArchiveEntry) => e.type !== 'folder' && e.type !== 'inbox';

/** The title, a link that opens the archived object read only (folders: no page of their own). */
function EntryTitle({
  entry,
  spaceId,
  base,
}: {
  entry: ArchiveEntry;
  spaceId: string;
  base: string;
}) {
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const label = labelOf(entry);
  const from = { from: { path: base, label: 'Archive' } };
  switch (entry.type) {
    // folders and inbox entries (no page of their own yet, PR 12): the label only
    case 'inbox':
    case 'folder':
      return <span className="min-w-0 flex-1 truncate text-[15px] text-ink">{label}</span>;
    case 'document':
      return (
        <Link to={documentPath(spaceId, entry.id)} state={from} className={titleClass}>
          {label}
        </Link>
      );
    case 'project':
    case 'area':
      return (
        <Link to={`/s/${spaceId}/${entry.type}s/${entry.id}`} state={from} className={titleClass}>
          {label}
        </Link>
      );
    default: {
      const l = entry.type === 'task' ? taskLink(entry.id) : eventLink(entry.id);
      return (
        <Link
          to={l.to}
          state={l.state}
          replace={l.replace}
          {...(entry.type === 'task'
            ? { 'data-task-link': entry.id }
            : { 'data-event-link': entry.id })}
          className={titleClass}
        >
          {label}
        </Link>
      );
    }
  }
}
