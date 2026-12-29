import type { InboxItem, ItemType } from '@organizer/shared';
import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { kindNoun } from '../../api/inbox.ts';
import { useKnownKind, useResolvedItem } from '../../api/items.ts';
import { itemsOf } from '../../api/para.ts';
import { useInbox } from '../../api/storage.ts';
import { documentPath } from '../../api/documents.ts';
import { inboxPanelPath, itemPath } from '../../lib/item-paths.ts';
import { InboxItemPanel } from '../inbox/InboxItemPanel.tsx';
import { OpenInTrash } from '../storage/OpenInTrash.tsx';
import { Button } from '../ui/button.tsx';

// Type changes outside the Inbox (CC-05 c3, CC-06; decisions 4 and 9): an open panel or document page
// switches to the item's new kind in place (same URL) when its kind changes (a live
// `entity.kind_changed` or a change made here); an old URL of another kind redirects through the
// kind-neutral `/s/:spaceId/items/:id`, which resolves the live kind and opens it.

/** The item now has another kind: its panel in the Inbox, where a type change puts it. */
export function SwitchedItemPanel({
  spaceId,
  id,
  onClose,
}: {
  spaceId: string;
  id: string;
  onClose: () => void;
}) {
  const list = useInbox(spaceId);
  const item = itemsOf<InboxItem>(list.data).find((i) => i.id === id);
  const gone = list.isSuccess && !list.isFetching && !list.hasNextPage && !item;
  // not on the loaded pages yet: load the next one (the Inbox is newest first, 100 per page)
  const more = list.isSuccess && !item && list.hasNextPage && !list.isFetchingNextPage;
  const { fetchNextPage } = list;
  useEffect(() => {
    if (more) void fetchNextPage();
  }, [more, fetchNextPage]);
  // no longer in the Inbox (filed again meanwhile): open it wherever it is now
  if (gone) return <Navigate to={itemPath(spaceId, id)} replace />;
  if (!item)
    return (
      <p aria-busy="true" className="text-sm text-muted">
        Loading…
      </p>
    );
  return <InboxItemPanel spaceId={spaceId} item={item} onClose={onClose} />;
}

/**
 * Renders `children` (the panel of kind `own`) unless the item is known to have another kind now;
 * then the item's panel in the Inbox in place.
 */
export function KindSwitch({
  spaceId,
  id,
  own,
  onClose,
  children,
}: {
  spaceId: string;
  id: string;
  own: ItemType;
  onClose: () => void;
  children: ReactNode;
}) {
  const known = useKnownKind(id);
  if (known && known !== own)
    return <SwitchedItemPanel spaceId={spaceId} id={id} onClose={onClose} />;
  return <>{children}</>;
}

/** The URL that opens an item of `type` (the Inbox panel for an inbox entry). */
export function kindUrl(spaceId: string, type: ItemType, id: string): string {
  if (type === 'inbox') return inboxPanelPath(spaceId, id);
  if (type === 'task') return `/s/${spaceId}/tasks/${id}`;
  if (type === 'event') return `/s/${spaceId}/calendar/events/${id}`;
  return documentPath(spaceId, id);
}

/**
 * An old URL of another kind (a 404 of its kind route): when the id lives on as another kind, go
 * to the kind-neutral URL; `fallback` (the "not available" notice) otherwise.
 */
export function StaleKindRedirect({
  id,
  own,
  fallback,
  inPlace,
}: {
  id: string;
  own: ItemType;
  fallback: ReactNode;
  /** Show the item's Inbox panel here (same URL) instead of redirecting (an open page). */
  inPlace?: { spaceId: string; onClose: () => void };
}) {
  const { spaceId = '' } = useParams();
  const r = useResolvedItem(id);
  if (r.isPending)
    return (
      <p aria-busy="true" className="text-sm text-muted">
        Loading…
      </p>
    );
  const d = r.data;
  if (d && (d.status === 'ok' || d.status === 'archived') && d.type !== own && isItem(d.type))
    return inPlace ? (
      <SwitchedItemPanel spaceId={inPlace.spaceId} id={id} onClose={inPlace.onClose} />
    ) : (
      <Navigate to={itemPath(d.spaceId ?? spaceId, id)} replace />
    );
  return <>{fallback}</>;
}

const isItem = (t: string): t is ItemType =>
  t === 'inbox' || t === 'task' || t === 'event' || t === 'document';

/** `/s/:spaceId/items/:id`: resolves the live kind and opens the item there (CC-06). */
export function ItemRoute() {
  const { spaceId = '', id = '' } = useParams();
  const r = useResolvedItem(id);
  if (r.isPending)
    return (
      <p aria-busy="true" className="py-8 text-center text-muted">
        Loading…
      </p>
    );
  const d = r.data;
  if (d && (d.status === 'ok' || d.status === 'archived') && isItem(d.type))
    return <Navigate to={kindUrl(d.spaceId ?? spaceId, d.type, id)} replace />;
  // trashed, no access, gone: the notice in the item's own words (its kind when it is known)
  const noun = d && 'type' in d && isItem(d.type) ? kindNoun[d.type].one : 'item';
  const text =
    d?.status === 'trashed'
      ? `This ${noun} is in the trash`
      : d?.status === 'no_access'
        ? `You don’t have access to this ${noun}`
        : `This ${noun} no longer exists`;
  return (
    <div className="flex flex-col items-center gap-4 py-12 text-center">
      <p className="text-lg text-ink">{text}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {d?.status === 'trashed' && <OpenInTrash id={id} />}
        <Button asChild>
          <Link to="/">Go to my spaces</Link>
        </Button>
      </div>
    </div>
  );
}
