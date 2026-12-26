import type { ArchiveEntry } from '@organizer/shared';
import { Archive } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { documentPath } from '../api/documents.ts';
import { itemsOf } from '../api/para.ts';
import { titleOf, useArchive, useUnarchive } from '../api/storage.ts';
import { LoadMore } from '../components/SortableList.tsx';
import { KindIcon } from '../components/storage/pickers.tsx';
import { formatStamp } from '../components/task/TaskPanel.tsx';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button } from '../components/ui/button.tsx';
import { useCanEdit } from '../lib/role.ts';
import { PageHeader } from './PageHeader.tsx';

// Archive (AR-*, ADR-021, plan section 5, step 7): archived projects, areas, folders and items grouped
// by kind, newest first; Unarchive (the toast says where it went when its place is gone); archived
// items open read only (their own pages and panels show "archived and read only").

type Kind = ArchiveEntry['type'];
const groups: { kind: Kind; label: string }[] = [
  { kind: 'project', label: 'Projects' },
  { kind: 'area', label: 'Areas' },
  { kind: 'folder', label: 'Folders' },
  { kind: 'document', label: 'Documents' },
  { kind: 'task', label: 'Tasks' },
  { kind: 'event', label: 'Events' },
];

export function ArchivePage() {
  const { spaceId = '' } = useParams();
  const base = `/s/${spaceId}/archive`;
  return (
    <PanelLayout base={base}>
      <ArchiveContent spaceId={spaceId} base={base} />
    </PanelLayout>
  );
}

function ArchiveContent({ spaceId, base }: { spaceId: string; base: string }) {
  const list = useArchive(spaceId);
  const canEdit = useCanEdit(spaceId);
  const unarchive = useUnarchive(spaceId);
  const entries = itemsOf<ArchiveEntry>(list.data);
  return (
    <>
      <PageHeader
        title="Archive"
        subtitle="Archived things are read only and hidden from every other view. Unarchive to work on them again."
      />
      <section aria-label="Archived" className="mt-6">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the Archive.</p>
            <Button variant="outline" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
            <Archive aria-hidden="true" className="size-8 text-accent" />
            <p className="text-muted">Nothing archived.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {groups.map((g) => {
              const rows = entries.filter((e) => e.type === g.kind);
              if (rows.length === 0) return null;
              return (
                <section key={g.kind} aria-label={g.label}>
                  <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">
                    {g.label} <span className="font-normal text-muted">{rows.length}</span>
                  </h2>
                  <ul className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
                    {rows.map((e) => (
                      <li key={e.id} className="flex min-h-[54px] items-center gap-3 px-4 py-1.5">
                        <KindIcon kind={e.type} tile />
                        <EntryTitle entry={e} spaceId={spaceId} base={base} />
                        <span className="hidden text-xs text-muted sm:inline">
                          Archived {formatStamp(e.archivedAt)}
                        </span>
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Unarchive ${titleOf(e.title, e.type)}`}
                            disabled={unarchive.isPending && unarchive.variables?.id === e.id}
                            onClick={() => unarchive.mutate(e)}
                          >
                            Unarchive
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
    </>
  );
}

const titleClass =
  'min-w-0 flex-1 truncate text-[15px] text-ink hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring';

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
  const label = titleOf(entry.title, entry.type);
  const from = { from: { path: base, label: 'Archive' } };
  switch (entry.type) {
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
