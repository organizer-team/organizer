import type { ItemType } from '@organizer/shared';

// App paths of an item in each of its places (capture-classify PR 13): the toasts' "Open", the
// "In Inbox" marker and the kind-neutral item URL `/s/:spaceId/items/:id`.

/** The Inbox panel of an item (`/s/:spaceId/inbox/items/:id`), any kind. */
export const inboxPanelPath = (spaceId: string, id: string) => `/s/${spaceId}/inbox/items/${id}`;

/** The kind-neutral URL of an item: resolves the live kind and opens it (CC-06). */
export const itemPath = (spaceId: string, id: string) => `/s/${spaceId}/items/${id}`;

/** A folder in Resources (null: the Resources root). */
export const folderPagePath = (spaceId: string, folderId: string | null) =>
  folderId ? `/s/${spaceId}/resources/f/${folderId}` : `/s/${spaceId}/resources`;

/**
 * Where an item of `type` is opened in its kind's home: a task's panel in Tasks, an event's panel in
 * the Calendar, a document's folder (or the Resources root).
 */
export function filedItemPath(
  spaceId: string,
  type: ItemType,
  id: string,
  folderId: string | null = null,
): string {
  if (type === 'task') return `/s/${spaceId}/tasks/${id}`;
  if (type === 'event') return `/s/${spaceId}/calendar/events/${id}`;
  if (type === 'document') return folderPagePath(spaceId, folderId);
  return inboxPanelPath(spaceId, id);
}

/** The home screen of a kind (several items filed to one place: Tasks, the Calendar, a folder). */
export function filedPlacePath(spaceId: string, type: ItemType, folderId: string | null = null) {
  if (type === 'task') return `/s/${spaceId}/tasks`;
  if (type === 'event') return `/s/${spaceId}/calendar`;
  return folderPagePath(spaceId, folderId);
}

/**
 * "Open" of a Ready toast (decision 3, PR 13): one item opens itself in its new place; several open
 * their place only when all of them went to the same one (same kind, documents the same folder),
 * otherwise there is no Open (undefined).
 */
export function readyOpenPath(
  spaceId: string,
  done: { id: string; type: ItemType }[],
  folders: Record<string, string | null> = {},
): string | undefined {
  const first = done[0];
  if (!first || first.type === 'inbox') return undefined;
  const folderOf = (d: { id: string }) => folders[d.id] ?? null;
  if (done.length === 1) return filedItemPath(spaceId, first.type, first.id, folderOf(first));
  const one = done.every(
    (d) => d.type === first.type && (first.type !== 'document' || folderOf(d) === folderOf(first)),
  );
  return one ? filedPlacePath(spaceId, first.type, folderOf(first)) : undefined;
}
