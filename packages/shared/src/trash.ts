import { z } from 'zod';
import { CalendarEvent, DocumentMeta, InboxEntry, ListQuery, page, Task } from './content.js';
import { LinkedArea, LinkedItem, LinkedProject } from './links.js';
import { Area, Folder, Project } from './para.js';

// Trash (ADR-024, para-model.md d, i.4): any member reads the trash and previews its entries; editors
// and owners restore; only owners delete forever or empty the trash (not undoable: revisions and the
// link log go with the object).

const Timestamp = z.iso.datetime({ offset: true });

/** The trash sections (TR-01): Inbox items, projects, areas, Resources (folders and documents), Tasks, Calendar. */
export const TrashSection = z.enum([
  'inbox',
  'projects',
  'areas',
  'resources',
  'tasks',
  'calendar',
]);
export type TrashSection = z.infer<typeof TrashSection>;

/**
 * `GET /api/spaces/:id/trash`: `section` (absent: every section), `q` (case-insensitive, literal
 * title contains), paginated.
 */
export const TrashQuery = ListQuery.extend({
  section: TrashSection.optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => !s.includes('\0')) // PostgreSQL text cannot hold NUL
    .optional(),
});
export type TrashQuery = z.infer<typeof TrashQuery>;

/** The trash kinds (every content kind) and their path segment in `/api/trash/<kind>/:id`. */
export const TrashKind = z.enum([
  'project',
  'area',
  'folder',
  'document',
  'task',
  'event',
  'inbox',
]);
export type TrashKind = z.infer<typeof TrashKind>;

/**
 * One trash entry (its own `deletedAt` set; rows hidden by a trashed folder are not listed and count
 * in its `itemsInside`), newest first (`deletedAt` desc, id). `purgeAt` = `deletedAt` + 30 days.
 */
export const TrashItem = z.object({
  type: TrashKind,
  id: z.uuid(),
  title: z.string(),
  deletedAt: Timestamp,
  deletedBy: z.uuid().nullable(),
  purgeAt: Timestamp,
  /** Inbox entries: the first non-blank line of the text (for an entry without a title). */
  firstLine: z.string().optional(),
  /** Folders only: the items hidden in it (not those trashed separately). */
  itemsInside: z.number().int().min(0).optional(),
});
export type TrashItem = z.infer<typeof TrashItem>;
export const TrashPage = page(TrashItem);
export type TrashPage = z.infer<typeof TrashPage>;

/** Trash information added to a previewed object. */
const TrashInfo = {
  deletedAt: Timestamp,
  deletedBy: z.uuid().nullable(),
  purgeAt: Timestamp,
};

/** A link of a previewed project or area to an existing (not trashed) end; `archived` greyed. */
const withArchived = <T extends z.ZodObject>(entry: T) => entry.extend({ archived: z.boolean() });
export const TrashLinkedArea = withArchived(LinkedArea);
export const TrashLinkedProject = withArchived(LinkedProject);
export const TrashLinkedItem = withArchived(LinkedItem);

/** `GET /api/trash/projects/:id`: the project, trash info and its links (areas, items). */
export const ProjectTrashPreview = Project.extend({
  ...TrashInfo,
  links: z.object({ areas: z.array(TrashLinkedArea), items: z.array(TrashLinkedItem) }),
});
export type ProjectTrashPreview = z.infer<typeof ProjectTrashPreview>;
/** `GET /api/trash/areas/:id`: the area, trash info and its links (projects, items). */
export const AreaTrashPreview = Area.extend({
  ...TrashInfo,
  links: z.object({ projects: z.array(TrashLinkedProject), items: z.array(TrashLinkedItem) }),
});
export type AreaTrashPreview = z.infer<typeof AreaTrashPreview>;
export const FolderTrashPreview = Folder.extend(TrashInfo);
export type FolderTrashPreview = z.infer<typeof FolderTrashPreview>;
/** `GET /api/trash/documents/:id`: the metadata, trash info and the stored block tree (no collab). */
export const DocumentTrashPreview = DocumentMeta.extend({
  ...TrashInfo,
  content: z.array(z.unknown()),
});
export type DocumentTrashPreview = z.infer<typeof DocumentTrashPreview>;
export const TaskTrashPreview = Task.extend(TrashInfo);
export type TaskTrashPreview = z.infer<typeof TaskTrashPreview>;
export const EventTrashPreview = CalendarEvent.extend(TrashInfo);
export type EventTrashPreview = z.infer<typeof EventTrashPreview>;
/** `GET /api/trash/inbox-entries/:id`: the inbox entry and trash info. */
export const InboxEntryTrashPreview = InboxEntry.extend(TrashInfo);
export type InboxEntryTrashPreview = z.infer<typeof InboxEntryTrashPreview>;

/**
 * `POST /api/spaces/:id/trash/empty`: how many entries were removed, and the entries skipped because
 * someone restored them meanwhile.
 */
export const EmptyTrashResult = z.object({
  deleted: z.number().int().min(0),
  skipped: z.array(z.object({ type: TrashKind, id: z.uuid(), title: z.string() })),
});
export type EmptyTrashResult = z.infer<typeof EmptyTrashResult>;

/** `POST /api/spaces/:id/delete-forever`: the space name typed to confirm (compared exactly). */
export const DeleteSpaceForeverBody = z.strictObject({ confirmName: z.string() });
export type DeleteSpaceForeverBody = z.infer<typeof DeleteSpaceForeverBody>;

/**
 * 409 to restoring an object whose folder chain is in the trash: the topmost trashed folder, so the
 * client can offer "Restore folder too" or "Restore to Inbox" (TR-03 c2). Without `folderId` and
 * `folderTitle` when it is the space that is in the trash.
 */
export const ParentTrashedResponse = z.object({
  error: z.literal('parent_trashed'),
  folderId: z.uuid().optional(),
  folderTitle: z.string().optional(),
});
export type ParentTrashedResponse = z.infer<typeof ParentTrashedResponse>;
