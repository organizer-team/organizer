import type { TrashItem } from '@organizer/shared';
import { useDocumentTitle } from '../lib/document-title.ts';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useMe, useSpaces } from '../api/hooks.ts';
import { itemsOf, useMembers } from '../api/para.ts';
import {
  daysLeft,
  ParentTrashed,
  labelOf,
  useDeleteForever,
  useEmptyTrash,
  useRestore,
  useTrash,
} from '../api/storage.ts';
import { LoadMore } from '../components/SortableList.tsx';
import { KindIcon, kindLabels } from '../components/storage/pickers.tsx';
import { Button, HeaderAction } from '../components/ui/button.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { addedAgo } from '../lib/inbox-meta.ts';
import { useCanEdit } from '../lib/role.ts';
import { cn } from '../lib/utils.ts';
import { showToast } from '../lib/toast.ts';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';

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

/**
 * The row meta (WTrash.dc.html): "Task · deleted by you · 2 days ago"; folders "Folder with 23 items
 * · deleted by Anna". The days left are a pill of their own (`daysLeftLabel`).
 */
export function trashMeta(e: TrashItem, name: string, now = Date.now()): string {
  if (e.type === 'folder' && e.itemsInside !== undefined)
    return `Folder with ${e.itemsInside} ${e.itemsInside === 1 ? 'item' : 'items'} · deleted by ${name}`;
  return `${kindLabels[e.type]} · deleted by ${name} · ${addedAgo(e.deletedAt, new Date(now))}`;
}

/** "28 days left", "1 day left", "deleted today". */
export function daysLeftLabel(e: TrashItem, now = Date.now()): string {
  const left = daysLeft(e.purgeAt, now);
  return left === 0 ? 'deleted today' : `${left} ${left === 1 ? 'day' : 'days'} left`;
}

export function TrashPage() {
  useDocumentTitle('Trash');
  const { spaceId = '' } = useParams();
  const list = useTrash(spaceId);
  const spaces = useSpaces();
  const isOwner = spaces.data?.find((s) => s.id === spaceId)?.role === 'owner';
  const canEdit = useCanEdit(spaceId);
  const nameOf = useDeleterName(spaceId);
  const restore = useRestore(spaceId);
  const remove = useDeleteForever(spaceId);
  // the page's clock for "N days left" and "2 days ago" (read once, render stays pure)
  const [now] = useState(() => Date.now());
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
    <Page width="wide">
      <PageHeader
        title="Trash"
        subtitle="Items are deleted forever 30 days after they were moved here. Contents of a deleted folder or area come back with it."
        actions={
          isOwner && (
            <HeaderAction
              disabled={entries.length === 0 || empty.isPending}
              onClick={() => setAsking({ kind: 'empty' })}
            >
              <Trash2 aria-hidden="true" />
              Empty trash
            </HeaderAction>
          )
        }
      />
      <section aria-label="Trash entries">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the Trash.</p>
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
            <Trash2 aria-hidden="true" className="size-8 text-accent" />
            <p className="text-muted">Trash is empty.</p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
            {entries.map((e) => {
              const title = labelOf(e);
              return (
                <li
                  key={`${e.type}:${e.id}`}
                  className="flex min-h-[54px] flex-wrap items-center gap-3 px-4 py-1.5"
                >
                  <KindIcon kind={e.type} tile />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[15px] text-ink">{title}</span>
                    <span className="text-[13px] text-muted">
                      {trashMeta(e, nameOf(e.deletedBy), now)}
                    </span>
                  </div>
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2 py-0.5 text-xs',
                      daysLeft(e.purgeAt, now) <= 3
                        ? 'bg-danger-bg text-danger'
                        : 'bg-plum-soft text-on-plum-soft',
                    )}
                  >
                    {daysLeftLabel(e, now)}
                  </span>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="secondary"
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
        <p className="mt-4 text-[13px] text-muted">
          Viewers can see the trash but cannot restore. Deleted spaces are in the space switcher
          under “Deleted spaces”.
        </p>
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
              } Restore “${labelOf(asking.entry)}” to the Inbox instead?`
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
            ? `Delete “${labelOf(asking.entry)}” forever?`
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
    </Page>
  );
}
