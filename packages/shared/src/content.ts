import { isValidRule } from '@organizer/rules/grammar';
import { z } from 'zod';

// Content API (documents, tasks, events): request and response shapes.
// Positions are fractional-index strings; the API validates their format (400 invalid_position).

const Timestamp = z.iso.datetime({ offset: true });

/** A fractional-index order key; the format itself is checked by the API. */
export const Position = z.string().min(1).max(128);

/** The version the client edited from; PATCH bodies carry it (field-level conflict check). */
export const BaseVersion = z.number().int().min(1);

/** A block list (event description): any JSON array. */
export const Blocks = z.array(z.unknown());

/** A calendar date `YYYY-MM-DD` (a real date: `2027-02-30` is rejected); a task's due date (D20). */
const DateOnly = z.iso.date();

/**
 * Plain text, at most 10 000 characters (a task's description, para-model b.2). Zod counts UTF-16 units,
 * the database code points: the API limit is the stricter one, so the database never refuses it.
 */
const PlainDescription = z.string().max(10000);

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

/**
 * Fields every content object has. `archivedAt` and `archivedBy` (ADR-021): set while the object itself
 * is archived (read only; an object under an archived folder is archived with it but keeps null here).
 */
export const EntityBase = {
  id: z.uuid(),
  spaceId: z.uuid(),
  version: z.number().int().min(1),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  createdBy: z.uuid().nullable(),
  updatedBy: z.uuid().nullable(),
  archivedAt: Timestamp.nullable(),
  archivedBy: z.uuid().nullable(),
};

/** Where an item lives (ADR-019): the Inbox, or Resources (`folderId` null = the Resources root). */
export const ItemHome = z.enum(['inbox', 'resources']);
export type ItemHome = z.infer<typeof ItemHome>;

/** The home fields of every item. */
const HomeFields = {
  home: ItemHome,
  folderId: z.uuid().nullable(),
};

/** Document metadata (no content: that is co-edited through the collaboration server). */
export const DocumentMeta = z.object({
  ...EntityBase,
  ...HomeFields,
  title: z.string(),
  position: z.string(),
});
export type DocumentMeta = z.infer<typeof DocumentMeta>;

/** Task statuses (D4: no `cancelled`). */
export const TaskStatus = z.enum(['todo', 'in_progress', 'done']);
export type TaskStatus = z.infer<typeof TaskStatus>;

/**
 * A repeat rule (para-model f.1, the date-only subset of tasks, e.1): `FREQ=…;INTERVAL=…;BYDAY=…`
 * without the `RRULE:` prefix; the grammar is `@organizer/rules/grammar` (dependency-free), the same as
 * the database's `is_valid_rrule`.
 */
export const RepeatRule = z.string().max(200).refine(isValidRule);

/** How a routine's next due date is found on completion (para-model e.3). */
export const RepeatMode = z.enum(['by_schedule', 'from_completion', 'ask']);
export type RepeatMode = z.infer<typeof RepeatMode>;

/**
 * A task; `done` is derived (`status === 'done'`), `completedAt` is set by the server. `dueDate` is a
 * date only (D20); `description` plain text; `assigneeId` a user who is or was a member of the space
 * (a former member stays assigned, D5).
 */
export const Task = z.object({
  ...EntityBase,
  ...HomeFields,
  title: z.string(),
  description: z.string(),
  status: TaskStatus,
  done: z.boolean(),
  completedAt: Timestamp.nullable(),
  dueDate: DateOnly.nullable(),
  assigneeId: z.uuid().nullable(),
  priority: z.number().int().min(0).max(3),
  position: z.string(),
  /** Routines (para-model e.1): the rule (null: not repeating), its start (DTSTART), the mode, and the
   * completions counted since the rule or its start last changed (for COUNT). */
  repeatRule: z.string().nullable(),
  repeatStart: DateOnly.nullable(),
  repeatMode: RepeatMode,
  repeatCount: z.number().int().min(0),
});
export type Task = z.infer<typeof Task>;

export const CalendarEvent = z.object({
  ...EntityBase,
  ...HomeFields,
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

export const DocumentsPage = page(DocumentMeta);
export type DocumentsPage = z.infer<typeof DocumentsPage>;

/** One folder of a task's path in the Tasks view (root first). */
export const HomePathEntry = z.object({ id: z.uuid(), title: z.string() });
export type HomePathEntry = z.infer<typeof HomePathEntry>;

/**
 * An entry of the space-wide Tasks view (TK-07 c1). `homePath`: the folders from the Resources root
 * down to the task's folder ([] in the Inbox or at the Resources root; `home` tells which).
 * `assignee.former`: the assignee is no longer a member of the space.
 */
export const TaskListEntry = z.object({
  id: z.uuid(),
  title: z.string(),
  status: TaskStatus,
  done: z.boolean(),
  dueDate: DateOnly.nullable(),
  home: ItemHome,
  folderId: z.uuid().nullable(),
  homePath: z.array(HomePathEntry),
  assignee: z.object({ id: z.uuid(), name: z.string(), former: z.boolean() }).nullable(),
  /** Routines: the rule (null: not repeating) and the mode. */
  repeatRule: z.string().nullable(),
  repeatMode: RepeatMode,
  version: z.number().int().min(1),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type TaskListEntry = z.infer<typeof TaskListEntry>;

export const TasksListResponse = page(TaskListEntry);
export type TasksListResponse = z.infer<typeof TasksListResponse>;
export const EventsPage = page(CalendarEvent);
export type EventsPage = z.infer<typeof EventsPage>;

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

export const DocumentsQuery = ListQuery;
export type DocumentsQuery = z.infer<typeof DocumentsQuery>;

const Flag = z.enum(['true', 'false']).transform((v) => v === 'true');

/** A comma list of query values (each checked by the pipe that follows; an empty entry is invalid). */
const commaSplit = z
  .string()
  .max(4000)
  .transform((v) => v.split(','));

/** An assignee filter value: a user id, `me`, `none` (unassigned) or `former` (not a current member). */
export const AssigneeFilter = z.union([z.uuid(), z.enum(['me', 'none', 'former'])]);
export type AssigneeFilter = z.infer<typeof AssigneeFilter>;

export const TaskSort = z.enum(['due', 'created', 'title']);
export type TaskSort = z.infer<typeof TaskSort>;

/**
 * `GET /api/spaces/:id/tasks` (para-model i.5, TK-07). Filters combine with AND: `status` and
 * `assignee` (comma lists, any of), `dueBefore` / `dueAfter` (dates, inclusive), `noDue` (no due date;
 * not with a due range), at most one of `projectId` / `areaId` (linked tasks) / `folderId` (directly in
 * it; `subfolders=true`: anywhere below it). Done tasks are left out unless `includeDone=true` or
 * `status` names `done`. `repeating` (`true` routines only, `false` none). `sort` (default `due`, tasks without a date last in both orders), `order`
 * (default `asc`); ties by id in the same direction.
 */
export const TasksListQuery = ListQuery.extend({
  status: commaSplit.pipe(z.array(TaskStatus).min(1).max(100)).optional(),
  assignee: commaSplit.pipe(z.array(AssigneeFilter).min(1).max(100)).optional(),
  dueBefore: DateOnly.optional(),
  dueAfter: DateOnly.optional(),
  noDue: Flag.optional(),
  projectId: z.uuid().optional(),
  areaId: z.uuid().optional(),
  folderId: z.uuid().optional(),
  subfolders: Flag.optional(),
  includeDone: Flag.optional(),
  /** `true`: only routines (Resources › Routines, e.1); `false`: only tasks that do not repeat. */
  repeating: Flag.optional(),
  sort: TaskSort.default('due'),
  order: z.enum(['asc', 'desc']).default('asc'),
})
  .refine((q) => [q.projectId, q.areaId, q.folderId].filter((v) => v !== undefined).length <= 1)
  .refine((q) => q.subfolders === undefined || q.folderId !== undefined)
  .refine((q) => !(q.noDue === true && (q.dueBefore !== undefined || q.dueAfter !== undefined)));
export type TasksListQuery = z.infer<typeof TasksListQuery>;

/** Longest range `GET …/events` accepts (366 days, so any calendar year fits). */
export const MAX_EVENT_RANGE_MS = 366 * 24 * 60 * 60 * 1000;

/** `from` and `to` are required; `to > from`, range at most one year. */
export const EventsQuery = ListQuery.extend({ from: Timestamp, to: Timestamp }).refine((q) => {
  const span = Date.parse(q.to) - Date.parse(q.from);
  return span > 0 && span <= MAX_EVENT_RANGE_MS;
});
export type EventsQuery = z.infer<typeof EventsQuery>;

// ---------------------------------------------------------------- bodies

const DocumentTitle = z.string().trim().max(200);
const ItemTitle = z.string().trim().min(1).max(200);

/** A project or area to link a new item to (b.6). */
export const LinkTarget = z.strictObject({ type: z.enum(['project', 'area']), id: z.uuid() });
export type LinkTarget = z.infer<typeof LinkTarget>;

/**
 * Where a new item goes (b.6): no `home`, `folderId` or `linkTo`: the Inbox; `folderId`: that folder of
 * Resources (`home` absent or `resources`); `home: "resources"` without a folder, or a non-empty
 * `linkTo` without a place: the Resources root. `home: "inbox"` with a folder or with a non-empty
 * `linkTo` is 400. The `linkTo` links are added in the same transaction (any invalid target fails the
 * whole create).
 */
const Placement = {
  home: ItemHome.optional(),
  folderId: z.uuid().nullable().optional(),
  linkTo: z.array(LinkTarget).max(100).optional(),
};
const placementOk = (b: {
  home?: ItemHome;
  folderId?: string | null;
  linkTo?: readonly unknown[];
}) => !(b.home === 'inbox' && (typeof b.folderId === 'string' || (b.linkTo?.length ?? 0) > 0));

export const CreateDocumentBody = z
  .strictObject({
    spaceId: z.uuid(),
    title: DocumentTitle,
    position: Position.optional(),
    ...Placement,
  })
  .refine(placementOk);
export type CreateDocumentBody = z.infer<typeof CreateDocumentBody>;

export const UpdateDocumentBody = z.strictObject({
  baseVersion: BaseVersion,
  title: DocumentTitle.optional(),
});
export type UpdateDocumentBody = z.infer<typeof UpdateDocumentBody>;

/**
 * Routine fields of a task create or PATCH (TK-09): `repeatRule` (null: stop repeating, the due date is
 * kept), `repeatStart` (the rule's start; absent: the due date), `repeatMode`, and `today` (the client's
 * local date, within one day of the server's UTC date; default the server's UTC date): with a rule and
 * no due date the first due date is the rule's first date on or after `today` (TK-09 c3).
 */
const RoutineFields = {
  repeatRule: RepeatRule.nullable().optional(),
  repeatStart: DateOnly.nullable().optional(),
  repeatMode: RepeatMode.optional(),
  today: DateOnly.optional(),
};

export const CreateTaskBody = z
  .strictObject({
    spaceId: z.uuid(),
    title: ItemTitle,
    description: PlainDescription.optional(),
    status: TaskStatus.optional(),
    dueDate: DateOnly.nullable().optional(),
    assigneeId: z.uuid().nullable().optional(),
    priority: z.number().int().min(0).max(3).optional(),
    position: Position.optional(),
    ...RoutineFields,
    ...Placement,
  })
  .refine(placementOk);
export type CreateTaskBody = z.infer<typeof CreateTaskBody>;

export const UpdateTaskBody = z.strictObject({
  baseVersion: BaseVersion,
  title: ItemTitle.optional(),
  description: PlainDescription.optional(),
  status: TaskStatus.optional(),
  dueDate: DateOnly.nullable().optional(),
  assigneeId: z.uuid().nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  ...RoutineFields,
});
export type UpdateTaskBody = z.infer<typeof UpdateTaskBody>;

export const CreateEventBody = z
  .strictObject({
    spaceId: z.uuid(),
    title: ItemTitle,
    description: Blocks.optional(),
    startsAt: Timestamp,
    endsAt: Timestamp,
    allDay: z.boolean().optional(),
    location: z.string().max(500).nullable().optional(),
    timezone: TimeZone.optional(),
    position: Position.optional(),
    ...Placement,
  })
  .refine((b) => Date.parse(b.endsAt) >= Date.parse(b.startsAt))
  .refine(placementOk);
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
});
export type UpdateEventBody = z.infer<typeof UpdateEventBody>;

/**
 * `POST /api/documents|tasks|events/:id/move` (b.5): `folderId` (a folder of Resources; `home` absent or
 * `resources`), `home: "resources"` (the Resources root), `home: "inbox"`; neither: the current home
 * (reorder). `position` absent: appended after the last sibling. No `baseVersion` (last write wins).
 */
export const MoveItemBody = z
  .strictObject({
    home: ItemHome.optional(),
    folderId: z.uuid().nullable().optional(),
    position: Position.optional(),
  })
  .refine(placementOk)
  // `folderId: null` alone names no place (use `home`)
  .refine((b) => !(b.folderId === null && b.home === undefined));
export type MoveItemBody = z.infer<typeof MoveItemBody>;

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
export const DocumentRevision = revisionDetail(DocumentMeta);
export const TaskRevision = revisionDetail(Task);
export const EventRevision = revisionDetail(CalendarEvent);
/** Any revision detail; the most specific snapshot shapes are tried first. */
export const RevisionDetail = z.union([TaskRevision, EventRevision, DocumentRevision]);
export type RevisionDetail = z.infer<typeof RevisionDetail>;

/**
 * `POST …/revisions/:version/restore` answer: the object, plus `movedToInbox: true` (an item whose
 * snapshot folder no longer exists, restored into the Inbox) or `movedToRoot: true` (a folder whose
 * snapshot parent no longer exists, restored to the Resources root); absent otherwise.
 */
export const restoredObject = <T extends z.ZodObject>(object: T) =>
  object.extend({
    movedToInbox: z.literal(true).optional(),
    movedToRoot: z.literal(true).optional(),
  });
export const RestoredDocument = restoredObject(DocumentMeta);
export const RestoredTask = restoredObject(Task);
export const RestoredEvent = restoredObject(CalendarEvent);

/** `POST /api/<kind>/:id/revisions/:version/restore` body: the version the client saw. */
export const RestoreRevisionBody = z.strictObject({ baseVersion: BaseVersion });
export type RestoreRevisionBody = z.infer<typeof RestoreRevisionBody>;
