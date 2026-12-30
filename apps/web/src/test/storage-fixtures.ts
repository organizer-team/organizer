import type {
  ArchiveEntry,
  DocumentMeta,
  FolderNode,
  InboxItem,
  ResourceEntry,
  TrashItem,
  TypedItem,
} from '@organizer/shared';
import { personalSpace, sampleMe } from '../fixtures.ts';
import { sampleEvent } from './event-fixtures.ts';
import { fullTask, taskEntry, uuid } from './para-fixtures.ts';

// Sample data of the storage screens (Inbox, Resources, Archive, Trash) for tests and stories.

const S = personalSpace.id;
const ts = '2026-12-01T10:00:00.000Z';

export function docItem(n: number, over: Partial<DocumentMeta> = {}): TypedItem {
  return {
    type: 'document',
    id: uuid(8000 + n),
    spaceId: S,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    createdBy: sampleMe.id,
    updatedBy: sampleMe.id,
    archivedAt: null,
    archivedBy: null,
    home: 'inbox',
    folderId: null,
    title: `Doc ${n}`,
    description: '',
    position: `a${n}`,
    ...over,
  };
}

export function taskItem(
  n: number,
  over: Partial<Extract<TypedItem, { type: 'task' }>> = {},
): TypedItem {
  return {
    type: 'task',
    ...fullTask(taskEntry(n, { home: 'inbox' })),
    ...over,
  } as TypedItem;
}

export function eventItem(
  n: number,
  over: Partial<Extract<TypedItem, { type: 'event' }>> = {},
): TypedItem {
  return {
    type: 'event',
    ...sampleEvent({ id: uuid(5000 + n), title: `Event ${n}`, version: 1 }),
    ...over,
  } as TypedItem;
}

export function folderNode(
  n: number,
  parent: number | null = null,
  title = `Folder ${n}`,
): FolderNode {
  return {
    id: uuid(7000 + n),
    parentId: parent === null ? null : uuid(7000 + parent),
    title,
    position: `a${n}`,
  };
}

export function folderEntry(node: FolderNode, over: Partial<ResourceEntry> = {}): ResourceEntry {
  return {
    entry: 'folder',
    ...node,
    spaceId: S,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    createdBy: sampleMe.id,
    updatedBy: sampleMe.id,
    archivedAt: null,
    archivedBy: null,
    folderCount: 0,
    itemCount: 0,
    ...over,
  } as ResourceEntry;
}

/** An item as a Resources entry (in `folderId`, or the root). */
export function itemEntry(item: TypedItem, folderId: string | null = null): ResourceEntry {
  return { ...item, home: 'resources', folderId, entry: 'item', links: [] } as ResourceEntry;
}

export function linkEntry(item: TypedItem, n: number): ResourceEntry {
  return { entry: 'link', linkId: uuid(9900 + n), position: `b${n}`, item };
}

/** An inbox entry row of the Inbox list (capture-classify PR 7). */
export function inboxEntryItem(
  n: number,
  over: Partial<Extract<InboxItem, { type: 'inbox' }>> = {},
): Extract<InboxItem, { type: 'inbox' }> {
  return {
    type: 'inbox',
    id: uuid(8500 + n),
    spaceId: S,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    createdBy: sampleMe.id,
    updatedBy: sampleMe.id,
    archivedAt: null,
    archivedBy: null,
    home: 'inbox',
    folderId: null,
    title: '',
    description: `Entry ${n}\nmore`,
    links: [],
    ...over,
  };
}

export function archiveEntry(
  type: ArchiveEntry['type'],
  n: number,
  over: Partial<ArchiveEntry> = {},
): ArchiveEntry {
  return {
    type,
    id: uuid(6000 + n),
    title: `${type[0]!.toUpperCase()}${type.slice(1)} ${n}`,
    archivedAt: `2026-12-${String(10 + n).padStart(2, '0')}T10:00:00.000Z`,
    archivedBy: sampleMe.id,
    ...over,
  };
}

export function trashEntry(
  type: TrashItem['type'],
  n: number,
  over: Partial<TrashItem> = {},
): TrashItem {
  return {
    type,
    id: uuid(6500 + n),
    title: `${type[0]!.toUpperCase()}${type.slice(1)} ${n}`,
    deletedAt: '2026-12-20T10:00:00.000Z',
    deletedBy: sampleMe.id,
    purgeAt: '2027-01-19T10:00:00.000Z',
    ...over,
  };
}
