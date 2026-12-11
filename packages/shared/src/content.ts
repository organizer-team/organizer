import { z } from 'zod';

// Content API (areas, documents, tasks, events): request and response shapes.
// Positions are fractional-index strings; the API validates their format (400 invalid_position).

const Timestamp = z.iso.datetime({ offset: true });

/** A fractional-index order key; the format itself is checked by the API. */
export const Position = z.string().min(1).max(128);

/** The version the client edited from; PATCH bodies carry it (field-level conflict check). */
export const BaseVersion = z.number().int().min(1);

/** A block list (task or event description): any JSON array. */
export const Blocks = z.array(z.unknown());

/** An IANA time zone name accepted by the runtime (e.g. `UTC`, `Europe/Berlin`). */
export const TimeZone = z
  .string()
  .min(1)
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  });

/** Fields every content object has. */
const EntityBase = {
  id: z.uuid(),
  spaceId: z.uuid(),
  version: z.number().int().min(1),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  createdBy: z.uuid().nullable(),
  updatedBy: z.uuid().nullable(),
};

/** A nested area (never a space); `parentId` is the parent area or the space itself. */
export const Area = z.object({
  ...EntityBase,
  parentId: z.uuid(),
  title: z.string(),
  position: z.string(),
});
export type Area = z.infer<typeof Area>;

/** Document metadata (no content: that is co-edited through the collaboration server). */
export const DocumentMeta = z.object({
  ...EntityBase,
  areaId: z.uuid(),
  title: z.string(),
  position: z.string(),
});
export type DocumentMeta = z.infer<typeof DocumentMeta>;

export const TaskStatus = z.enum(['todo', 'in_progress', 'done', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** A task; `done` is derived (`status === 'done'`), `completedAt` is set by the server. */
export const Task = z.object({
  ...EntityBase,
  areaId: z.uuid(),
  title: z.string(),
  description: Blocks,
  status: TaskStatus,
  done: z.boolean(),
  completedAt: Timestamp.nullable(),
  dueAt: Timestamp.nullable(),
  priority: z.number().int().min(0).max(3),
  position: z.string(),
});
export type Task = z.infer<typeof Task>;

export const CalendarEvent = z.object({
  ...EntityBase,
  areaId: z.uuid(),
  title: z.string(),
  description: Blocks,
  startsAt: Timestamp,
  endsAt: Timestamp,
  allDay: z.boolean(),
  location: z.string().nullable(),
  timezone: z.string(),
  position: z.string(),
});
export type CalendarEvent = z.infer<typeof CalendarEvent>;

/** One page of a list: `nextCursor` is null on the last page. */
export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const AreasPage = page(Area);
export type AreasPage = z.infer<typeof AreasPage>;
export const DocumentsPage = page(DocumentMeta);
export type DocumentsPage = z.infer<typeof DocumentsPage>;
export const TasksPage = page(Task);
export type TasksPage = z.infer<typeof TasksPage>;
export const EventsPage = page(CalendarEvent);
export type EventsPage = z.infer<typeof EventsPage>;

/** One item in a space's trash. */
export const TrashItem = z.object({
  type: z.enum(['area', 'document', 'task', 'event']),
  id: z.uuid(),
  title: z.string(),
  deletedAt: Timestamp,
  deletedBy: z.uuid().nullable(),
});
export type TrashItem = z.infer<typeof TrashItem>;
export const TrashPage = page(TrashItem);
export type TrashPage = z.infer<typeof TrashPage>;

/** 409 answer to a PATCH whose fields were changed by someone else since `baseVersion`. */
export const ConflictResponse = z.object({
  error: z.literal('conflict'),
  current: z.unknown(),
  conflictingFields: z.array(z.string()).min(1),
});
export type ConflictResponse = z.infer<typeof ConflictResponse>;

/** Path `:id` of a content route. */
export const EntityParams = z.object({ id: z.uuid() });
export type EntityParams = z.infer<typeof EntityParams>;

// ---------------------------------------------------------------- query strings

/** `?limit` (1–100, default 100) and `?cursor` (opaque, from `nextCursor`). */
export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  cursor: z.string().min(1).max(1000).optional(),
});
export type ListQuery = z.infer<typeof ListQuery>;

export const DocumentsQuery = ListQuery.extend({ areaId: z.uuid().optional() });
export type DocumentsQuery = z.infer<typeof DocumentsQuery>;

export const TasksQuery = ListQuery.extend({
  areaId: z.uuid().optional(),
  done: z.enum(['true', 'false']).optional(),
  dueBefore: Timestamp.optional(),
  dueAfter: Timestamp.optional(),
});
export type TasksQuery = z.infer<typeof TasksQuery>;

/** Longest range `GET …/events` accepts (366 days, so any calendar year fits). */
export const MAX_EVENT_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

/** `from` and `to` are required; `to > from`, range at most one year. */
export const EventsQuery = ListQuery.extend({ from: Timestamp, to: Timestamp }).refine((q) => {
  const span = Date.parse(q.to) - Date.parse(q.from);
  return span > 0 && span <= MAX_EVENT_RANGE_MS;
});
export type EventsQuery = z.infer<typeof EventsQuery>;

// ---------------------------------------------------------------- bodies

const AreaTitle = z.string().trim().min(1).max(200);
const DocumentTitle = z.string().trim().max(200);
const ItemTitle = z.string().trim().min(1).max(200);

export const CreateAreaBody = z.strictObject({
  spaceId: z.uuid(),
  parentId: z.uuid().optional(),
  title: AreaTitle,
  position: Position.optional(),
});
export type CreateAreaBody = z.infer<typeof CreateAreaBody>;

export const UpdateAreaBody = z.strictObject({
  baseVersion: BaseVersion,
  title: AreaTitle.optional(),
  parentId: z.uuid().optional(),
  position: Position.optional(),
});
export type UpdateAreaBody = z.infer<typeof UpdateAreaBody>;

export const CreateDocumentBody = z.strictObject({
  spaceId: z.uuid(),
  areaId: z.uuid().optional(),
  title: DocumentTitle,
  position: Position.optional(),
});
export type CreateDocumentBody = z.infer<typeof CreateDocumentBody>;

export const UpdateDocumentBody = z.strictObject({
  baseVersion: BaseVersion,
  title: DocumentTitle.optional(),
  areaId: z.uuid().optional(),
  position: Position.optional(),
});
export type UpdateDocumentBody = z.infer<typeof UpdateDocumentBody>;

export const CreateTaskBody = z.strictObject({
  spaceId: z.uuid(),
  areaId: z.uuid().optional(),
  title: ItemTitle,
  description: Blocks.optional(),
  status: TaskStatus.optional(),
  dueAt: Timestamp.nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  position: Position.optional(),
});
export type CreateTaskBody = z.infer<typeof CreateTaskBody>;

export const UpdateTaskBody = z.strictObject({
  baseVersion: BaseVersion,
  title: ItemTitle.optional(),
  description: Blocks.optional(),
  status: TaskStatus.optional(),
  dueAt: Timestamp.nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  areaId: z.uuid().optional(),
  position: Position.optional(),
});
export type UpdateTaskBody = z.infer<typeof UpdateTaskBody>;

export const CreateEventBody = z
  .strictObject({
    spaceId: z.uuid(),
    areaId: z.uuid().optional(),
    title: ItemTitle,
    description: Blocks.optional(),
    startsAt: Timestamp,
    endsAt: Timestamp,
    allDay: z.boolean().optional(),
    location: z.string().max(500).nullable().optional(),
    timezone: TimeZone.optional(),
    position: Position.optional(),
  })
  .refine((b) => Date.parse(b.endsAt) >= Date.parse(b.startsAt));
export type CreateEventBody = z.infer<typeof CreateEventBody>;

/** `endsAt >= startsAt` is checked by the API against the merged result. */
export const UpdateEventBody = z.strictObject({
  baseVersion: BaseVersion,
  title: ItemTitle.optional(),
  description: Blocks.optional(),
  startsAt: Timestamp.optional(),
  endsAt: Timestamp.optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(500).nullable().optional(),
  timezone: TimeZone.optional(),
  areaId: z.uuid().optional(),
  position: Position.optional(),
});
export type UpdateEventBody = z.infer<typeof UpdateEventBody>;

// ---------------------------------------------------------------- history (H1–H4)

/**
 * What a revision was:
 * - `restore`: an older version was restored (`restored_from` is set);
 * - `checkpoint`: a document content checkpoint (source `checkpoint` or `manual`, "Save version");
 * - `edit`: anything else, including create, move to the trash and restore from the trash.
 */
export const RevisionKind = z.enum(['edit', 'restore', 'checkpoint']);
export type RevisionKind = z.infer<typeof RevisionKind>;

/**
 * Path `:version` of a revision route: a positive integer (as a decimal string without sign,
 * leading zeros or fraction), at most 2^31 - 1.
 */
export const RevisionVersion = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(2147483647));

/** Path of a revision route. */
export const RevisionParams = z.object({ id: z.uuid(), version: RevisionVersion });
export type RevisionParams = z.infer<typeof RevisionParams>;

/**
 * One revision of an object, newest first in lists. `changedFields` uses API field names; besides
 * the object's fields it may hold `deletedAt` (moved to or out of the trash) and, for documents,
 * `content` (a content checkpoint). Changes to fields the API does not expose are not listed.
 */
export const RevisionSummary = z.object({
  version: z.number().int().min(1),
  authorIds: z.array(z.uuid()),
  changedFields: z.array(z.string()),
  createdAt: Timestamp,
  kind: RevisionKind,
});
export type RevisionSummary = z.infer<typeof RevisionSummary>;

export const RevisionsPage = page(RevisionSummary);
export type RevisionsPage = z.infer<typeof RevisionsPage>;

/** A revision with the object as it was at that version (same shape as the object's API). */
export const revisionDetail = <T extends z.ZodType>(snapshot: T) =>
  RevisionSummary.extend({ snapshot });
export const AreaRevision = revisionDetail(Area);
export const DocumentRevision = revisionDetail(DocumentMeta);
export const TaskRevision = revisionDetail(Task);
export const EventRevision = revisionDetail(CalendarEvent);
/** Any revision detail; the most specific snapshot shapes are tried first. */
export const RevisionDetail = z.union([
  TaskRevision,
  EventRevision,
  AreaRevision,
  DocumentRevision,
]);
export type RevisionDetail = z.infer<typeof RevisionDetail>;

/** `POST /api/<kind>/:id/revisions/:version/restore` body: the version the client saw. */
export const RestoreRevisionBody = z.strictObject({ baseVersion: BaseVersion });
export type RestoreRevisionBody = z.infer<typeof RestoreRevisionBody>;
