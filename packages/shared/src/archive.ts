import { z } from 'zod';
import { BaseVersion, CalendarEvent, DocumentMeta, ListQuery, page, Task } from './content.js';
import { Area, Folder, Project } from './para.js';

// Archive (ADR-021, para-model.md c, i.3): projects, areas, folders and items can be archived without
// expiry; archived objects are read only (409 `archived`) and hidden from every working view.

const Timestamp = z.iso.datetime({ offset: true });

/** `POST /api/documents|tasks|events|folders/:id/archive`. */
export const ArchiveBody = z.strictObject({ baseVersion: BaseVersion });
export type ArchiveBody = z.infer<typeof ArchiveBody>;

/**
 * What happens to the unique linked items (linked to no other active project or area) when a project
 * or area is archived: `keep` (nothing moves), `archive` (archived too), `inbox` (moved to the Inbox).
 */
export const LinkedItemsAction = z.enum(['keep', 'archive', 'inbox']);
export type LinkedItemsAction = z.infer<typeof LinkedItemsAction>;

/** `POST /api/projects|areas/:id/archive`. */
export const ArchiveContainerBody = z.strictObject({
  baseVersion: BaseVersion,
  linkedItems: LinkedItemsAction.default('keep'),
});
export type ArchiveContainerBody = z.infer<typeof ArchiveContainerBody>;

/** `GET /api/projects|areas/:id/archive-preview`: unique and shared active linked items. */
export const ArchivePreview = z.object({
  unique: z.number().int().min(0),
  shared: z.number().int().min(0),
});
export type ArchivePreview = z.infer<typeof ArchivePreview>;

/**
 * `POST /api/projects|areas/:id/archive` answer: the archived object, `affected` (the items the action
 * changed: archived or moved to the Inbox; 0 for `keep`) and `shared` (active linked items another
 * active project or area also links; untouched).
 */
const containerResult = <T extends z.ZodType>(object: T) =>
  z.object({ object, affected: z.number().int().min(0), shared: z.number().int().min(0) });
export const ArchiveProjectResult = containerResult(Project);
export type ArchiveProjectResult = z.infer<typeof ArchiveProjectResult>;
export const ArchiveAreaResult = containerResult(Area);
export type ArchiveAreaResult = z.infer<typeof ArchiveAreaResult>;

/**
 * `POST /api/<item>/:id/unarchive` answer: the item, plus `movedToInbox: true` when its folder chain was
 * archived, trashed or gone and it went to the Inbox instead (absent otherwise).
 */
const unarchived = <T extends z.ZodObject>(object: T) =>
  object.extend({ movedToInbox: z.literal(true).optional() });
export const UnarchivedDocument = unarchived(DocumentMeta);
export const UnarchivedTask = unarchived(Task);
export const UnarchivedEvent = unarchived(CalendarEvent);
/**
 * `POST /api/folders/:id/unarchive` answer: the folder, plus `movedToRoot: true` when a folder above it
 * is still archived and it went to the Resources root instead (absent otherwise).
 */
export const UnarchivedFolder = Folder.extend({ movedToRoot: z.literal(true).optional() });

/** The Archive sections (PA-12): Inbox items, projects, areas, Resources (folders and documents), Tasks, Calendar. */
export const ArchiveSection = z.enum([
  'inbox',
  'projects',
  'areas',
  'resources',
  'tasks',
  'calendar',
]);
export type ArchiveSection = z.infer<typeof ArchiveSection>;

/**
 * `GET /api/spaces/:id/archive`: `section` (absent: every section), `q` (case-insensitive title
 * contains), paginated.
 */
export const ArchiveQuery = ListQuery.extend({
  section: ArchiveSection.optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => !s.includes('\0')) // PostgreSQL text cannot hold NUL
    .optional(),
});
export type ArchiveQuery = z.infer<typeof ArchiveQuery>;

/** One archived object (its own `archivedAt` set, not in the trash), newest first. */
export const ArchiveEntry = z.object({
  type: z.enum(['project', 'area', 'folder', 'document', 'task', 'event', 'inbox']),
  id: z.uuid(),
  title: z.string(),
  archivedAt: Timestamp,
  archivedBy: z.uuid().nullable(),
  /** Inbox entries: the first non-blank line of the text (for an entry without a title). */
  firstLine: z.string().optional(),
  /** Projects: `active` | `completed`. */
  status: z.enum(['active', 'completed']).optional(),
  /** Projects and areas: linked items not in the trash (archived ones included). */
  linkCount: z.number().int().min(0).optional(),
  /** Tasks: done. */
  done: z.boolean().optional(),
  /** Events: the first occurrence (all-day: `startDate`). */
  startsAt: Timestamp.optional(),
  allDay: z.boolean().optional(),
  startDate: z.string().nullable().optional(),
});
export type ArchiveEntry = z.infer<typeof ArchiveEntry>;
export const ArchivePage = page(ArchiveEntry);
export type ArchivePage = z.infer<typeof ArchivePage>;

/**
 * `POST /api/<kind>/:id/restore` body (optional): `toInbox: true` restores an item into the Inbox
 * instead of its folder (para-model d.2; items only, else 400).
 */
export const RestoreBody = z.strictObject({ toInbox: z.boolean().optional() });
export type RestoreBody = z.infer<typeof RestoreBody>;
