import type { TrashItem } from '@organizer/shared';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useMe, useSpaces } from '../api/hooks.ts';
import { itemsOf, useMembers } from '../api/para.ts';
import {
  daysLeft,
  ParentTrashed,
  titleOf,
  useDeleteForever,
  useEmptyTrash,
  useRestore,
  useTrash,
} from '../api/storage.ts';
import { LoadMore } from '../components/SortableList.tsx';
import { KindIcon, kindLabels } from '../components/storage/pickers.tsx';
import { formatStamp } from '../components/task/TaskPanel.tsx';
import { Button } from '../components/ui/button.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { useCanEdit } from '../lib/role.ts';
import { showToast } from '../lib/toast.ts';
import { PageTitle } from './PageHeader.tsx';

// Trash (TR-*, ADR-024, plan section 5, step 7): entries newest first with who deleted them, when and
// the days left before the 30-day purge; Restore (a trashed folder above an item: restore it into the
// Inbox instead), Delete forever and Empty trash (owners only, confirmed, not undoable).

/** "You", a member's name, or "a former member". */
function useDeleterName(spaceId: string) {
  const me = useMe();
  const members = useMembers(spaceId);
  return (id: string | null) => {
    if (id && id === me.data?.id) return 'you';
    return members.data?.find((m) => m.userId === id)?.name ?? 'a former member';
  };
}

/** "Deleted by <name> · <when> · N days left" (folders: "· N items inside"). */
export function trashMeta(e: TrashItem, name: string, now = Date.now()): string {
  const left = daysLeft(e.purgeAt, now);
  const parts = [
    `Deleted by ${name}`,
    formatStamp(e.deletedAt),
    left === 0 ? 'deleted today' : `${left} ${left === 1 ? 'day' : 'days'} left`,
  ];
  if (e.type === 'folder' && e.itemsInside !== undefined)
    parts.push(`${e.itemsInside} ${e.itemsInside === 1 ? 'item' : 'items'} inside`);
  return parts.join(' · ');
}

export function TrashPage() {
  const { spaceId = '' } = useParams();
  const list = useTrash(spaceId);
  const spaces = useSpaces();
  const isOwner = spaces.data?.find((s) => s.id === spaceId)?.role === 'owner';
  const canEdit = useCanEdit(spaceId);
  const nameOf = useDeleterName(spaceId);
  const restore = useRestore(spaceId);
  const remove = useDeleteForever(spaceId);
  const empty = useEmptyTrash(spaceId);
  const [asking, setAsking] = useState<
    | { kind: 'inbox'; entry: TrashItem; folderTitle: string | null }
    | { kind: 'forever'; entry: TrashItem }
    | { kind: 'empty' }
    | null
  >(null);
  const entries = itemsOf<TrashItem>(list.data);

  const onRestore = (entry: TrashItem) =>
    restore.mutate(
      { entry },
      {
        onError: (err) => {
          if (!(err instanceof ParentTrashed)) return;
          if (entry.type === 'document' || entry.type === 'task' || entry.type === 'event')
            setAsking({ kind: 'inbox', entry, folderTitle: err.folderTitle });
          else
            showToast(
              err.folderTitle
                ? `Restore the folder “${err.folderTitle}” first`
                : 'Restore the folder above it first',
              { tone: 'error' },
            );
        },
      },
    );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle>Trash</PageTitle>
        {isOwner && (
          <Button
            className="ml-auto"
            variant="outline"
            disabled={entries.length === 0 || empty.isPending}
            onClick={() => setAsking({ kind: 'empty' })}
          >
            Empty trash
          </Button>
        )}
      </div>
      <p className="mt-2 text-sm text-muted">
        Items in the trash are deleted forever after 30 days.
      </p>
      <section aria-label="Trash entries" className="mt-6">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the Trash.</p>
            <Button variant="outline" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-surface-raised px-6 py-16 text-center">
            <Trash2 aria-hidden="true" className="size-8 text-accent" />
            <p className="text-muted">Trash is empty.</p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface-raised">
            {entries.map((e) => {
              const title = titleOf(e.title, e.type);
              return (
                <li
                  key={`${e.type}:${e.id}`}
                  className="flex flex-wrap items-center gap-3 px-3 py-2"
                >
                  <KindIcon kind={e.type} />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm text-ink">{title}</span>
                    <span className="text-xs text-muted">
                      {kindLabels[e.type]} · {trashMeta(e, nameOf(e.deletedBy))}
                    </span>
                  </div>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Restore ${title}`}
                      onClick={() => onRestore(e)}
                    >
                      Restore
                    </Button>
                  )}
                  {isOwner && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete forever ${title}`}
                      onClick={() => setAsking({ kind: 'forever', entry: e })}
                    >
                      Delete forever
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <LoadMore
          hasMore={list.hasNextPage}
          loading={list.isFetchingNextPage}
          onLoad={() => void list.fetchNextPage()}
        />
      </section>

      <ConfirmDialog
        open={asking?.kind === 'inbox'}
        title="Its folder is in the Trash"
        description={
          asking?.kind === 'inbox'
            ? `${
                asking.folderTitle
                  ? `The folder “${asking.folderTitle}” is in the Trash.`
                  : 'A folder above it is in the Trash.'
              } Restore “${titleOf(asking.entry.title, asking.entry.type)}” to the Inbox instead?`
            : undefined
        }
        confirmLabel="Restore to Inbox"
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking?.kind === 'inbox') restore.mutate({ entry: asking.entry, toInbox: true });
          setAsking(null);
        }}
      />
      <ConfirmDialog
        open={asking?.kind === 'forever'}
        title={
          asking?.kind === 'forever'
            ? `Delete “${titleOf(asking.entry.title, asking.entry.type)}” forever?`
            : 'Delete forever?'
        }
        description={
          asking?.kind === 'forever' && asking.entry.type === 'folder' && asking.entry.itemsInside
            ? `The ${asking.entry.itemsInside} items inside are deleted with it. This can’t be undone.`
            : 'This can’t be undone.'
        }
        confirmLabel="Delete forever"
        destructive
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking?.kind === 'forever') remove.mutate(asking.entry);
          setAsking(null);
        }}
      />
      <ConfirmDialog
        open={asking?.kind === 'empty'}
        title="Empty the trash?"
        description="Everything in the trash is deleted forever. This can’t be undone."
        confirmLabel="Empty trash"
        destructive
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          empty.mutate();
          setAsking(null);
        }}
      />
    </>
  );
}
