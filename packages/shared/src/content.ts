import { isValidDateRule, isValidRule } from '@organizer/rules/grammar';
import { z } from 'zod';

// Content API (documents, tasks, events): request and response shapes.
// Positions are fractional-index strings; the API validates their format (400 invalid_position).

const Timestamp = z.iso.datetime({ offset: true });

/** A fractional-index order key; the format itself is checked by the API. */
export const Position = z.string().min(1).max(128);

/** The version the client edited from; PATCH bodies carry it (field-level conflict check). */
export const BaseVersion = z.number().int().min(1);

/** A calendar date `YYYY-MM-DD` (a real date: `2027-02-30` is rejected); a task's due date (D20). */
const DateOnly = z.iso.date();

/**
 * A wall-clock time without zone, `YYYY-MM-DDTHH:mm` (minutes; a real date and time): an event's
 * `startLocal` / `endLocal`, read in the event's `timezone` (para-model f.2).
 */
export const LocalDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  .refine((v) => DateOnly.safeParse(v.slice(0, 10)).success);

/**
 * Plain text, at most 10 000 characters (a task's or event's description, para-model b.2). Zod counts UTF-16 units,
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

/**
 * Where an item lives (ADR-019, capture-classify.md 3): the Inbox, Resources (documents; `folderId`
 * null = the Resources root), Tasks (tasks) or the Calendar (events). Tasks and events have no folder.
 */
export const ItemHome = z.enum(['inbox', 'resources', 'tasks', 'calendar']);
export type ItemHome = z.infer<typeof ItemHome>;

/** The home of each item kind outside the Inbox (ADR-037: a typed create without a place goes there). */
export const KIND_HOME = { document: 'resources', task: 'tasks', event: 'calendar' } as const;

/**
 * True if `home` is allowed for an item of `kind` (capture-classify.md 3): the Inbox or the kind's own
 * home; and a folder only for documents.
 */
export function homeFitsKind(
  kind: keyof typeof KIND_HOME,
  b: { home?: ItemHome; folderId?: string | null },
): boolean {
  if (b.home !== undefined && b.home !== 'inbox' && b.home !== KIND_HOME[kind]) return false;
  return kind === 'document' || b.folderId === undefined;
}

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
  description: z.string(),
  position: z.string(),
  /** Actual underlying entity kind when a non-document item (task, event, inbox) is opened in the document editor. */
  entityKind: z.enum(['document', 'task', 'event', 'inbox']).optional(),
});
export type DocumentMeta = z.infer<typeof DocumentMeta>;

/**
 * An inbox entry (capture-classify.md 4, the kind `inbox`): a captured note, always in the Inbox (no
 * folder). The title may be empty (shown as the first line of the description, else "Untitled");
 * `description` is plain text (at most 10 000 characters, ADR-038), edited with `baseVersion` like a task.
 */
export const InboxEntry = z.object({
  ...EntityBase,
  home: z.literal('inbox'),
  folderId: z.null(),
  title: z.string(),
  description: z.string(),
});
export type InboxEntry = z.infer<typeof InboxEntry>;

/** The first non-blank line of a text, trimmed, at most 200 characters (code points); '' if none. */
export function firstLineOf(text: string): string {
  for (const line of text.split('\n')) {
    const v = line.trim();
    if (v !== '') return Array.from(v).slice(0, 200).join('');
  }
  return '';
}

/**
 * The label of an inbox entry wherever it is listed (capture-classify.md 4): its title, else the first
 * non-blank line of its description (`description`, or a list's `firstLine`), else "Untitled".
 */
export function inboxEntryLabel(entry: {
  title: string;
  description?: string;
  firstLine?: string;
}): string {
  const title = entry.title.trim();
  if (title !== '') return title;
  return firstLineOf(entry.firstLine ?? entry.description ?? '') || 'Untitled';
}

/** Task statuses (D4: no `cancelled`). */
export const TaskStatus = z.enum(['todo', 'in_progress', 'done']);
export type TaskStatus = z.infer<typeof TaskStatus>;

/**
 * A repeat rule (para-model f.1, the date-only subset of tasks, e.1): `FREQ=…;INTERVAL=…;BYDAY=…`
 * without the `RRULE:` prefix; the grammar is `@organizer/rules/grammar` (dependency-free), the same as
 * the database's `is_valid_rrule`. A task's `UNTIL` is a date (`YYYYMMDD`).
 */
export const RepeatRule = z.string().max(200).refine(isValidDateRule);

/**
 * An event's rule (para-model f.1): the same grammar; `UNTIL` is a local date-time
 * (`YYYYMMDDTHHMMSS`) for timed events and a date for all-day ones. Which form the event needs is
 * checked by the API against the merged event (a PATCH may change `allDay` and the rule separately).
 */
export const EventRule = z.string().max(200).refine(isValidRule);

/** How a routine's next due date is found on completion (para-model e.3). */
export const RepeatMode = z.enum(['by_schedule', 'from_completion', 'ask']);
export type RepeatMode = z.infer<typeof RepeatMode>;

/**
 * A task; `done` is derived (`status === 'done'`), `completedAt` and `completedBy` are set by the server. `dueDate` is a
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
  /** Who set the task done (null: not done, or done before this was recorded); a user id, shown
   * through members / former members ("Deleted user" for a deleted account). */
  completedBy: z.uuid().nullable(),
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
  /** Total number of logged completions in `task_completions` (one-off and routines). */
  completionsCount: z.number().int().nonnegative().default(0),
  /** Most recent completion timestamp from `task_completions`, or null if none. */
  lastCompletedAt: Timestamp.nullable().default(null),
});
export type Task = z.infer<typeof Task>;

/**
 * The key of an occurrence (f.3): its original local start, `YYYY-MM-DDTHH:mm` for a timed event,
 * `YYYY-MM-DD` for an all-day one. A moved occurrence keeps its key.
 */
export const OccurrenceKey = z.union([LocalDateTime, DateOnly]);
export type OccurrenceKey = z.infer<typeof OccurrenceKey>;

/** At most this many exceptions per series (f.3; a CHECK in the database too). */
export const MAX_EXCEPTIONS = 500;

/**
 * The fields an "only this event" override changes (f.3): `title`, `description`, and the time fields
 * of the event's kind (`startLocal` / `endLocal` timed, `startDate` / `endDate` all-day; the API
 * rejects the other kind's). At least one.
 */
export const OverrideFields = z
  .strictObject({
    title: z.string().trim().min(1).max(200).optional(),
    description: PlainDescription.optional(),
    startLocal: LocalDateTime.optional(),
    endLocal: LocalDateTime.optional(),
    startDate: DateOnly.optional(),
    endDate: DateOnly.optional(),
  })
  .refine((f) => Object.values(f).some((v) => v !== undefined));
export type OverrideFields = z.infer<typeof OverrideFields>;

/** One exception: `{ cancelled: true }` (the occurrence is skipped) or `{ fields }` (overridden). */
export const ExceptionValue = z.union([
  z.strictObject({ cancelled: z.literal(true) }),
  z.strictObject({ fields: OverrideFields }),
]);
export type ExceptionValue = z.infer<typeof ExceptionValue>;

/** `exceptions` of an event: occurrence key → exception, at most 500 keys. */
export const Exceptions = z
  .record(z.string(), ExceptionValue)
  .refine(
    (r) =>
      Object.keys(r).length <= MAX_EXCEPTIONS &&
      Object.keys(r).every((k) => OccurrenceKey.safeParse(k).success),
  );
export type Exceptions = z.infer<typeof Exceptions>;

/**
 * An event (para-model f.2, ADR-023). A timed event keeps its wall clock (`startLocal`, `endLocal`,
 * `YYYY-MM-DDTHH:mm`) in `timezone` (changing the zone keeps the wall clock, EV-04 c3); an all-day
 * event has plain dates (`startDate`, `endDate`, end inclusive), the same for every viewer (D7); the
 * other pair is null. `rrule`: the repeat rule (null: a single event); `exceptions`: overrides per
 * occurrence key (f.3; written with `PATCH|DELETE /api/events/:id/occurrences/:key`). Read only, derived by the server:
 * `startsAt` / `endsAt` (the first occurrence's instants; all-day: the dates at 00:00 UTC, `endsAt`
 * the day after `endDate`) and `recurrenceEndsAt` (the end of the last occurrence; null: the series
 * never ends; a single event: `endsAt`).
 */
export const CalendarEvent = z.object({
  ...EntityBase,
  ...HomeFields,
  title: z.string(),
  description: z.string(),
  allDay: z.boolean(),
  startLocal: LocalDateTime.nullable(),
  endLocal: LocalDateTime.nullable(),
  startDate: DateOnly.nullable(),
  endDate: DateOnly.nullable(),
  timezone: z.string(),
  rrule: z.string().nullable(),
  exceptions: Exceptions,
  startsAt: Timestamp,
  endsAt: Timestamp,
  recurrenceEndsAt: Timestamp.nullable(),
  location: z.string().nullable(),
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
 * `assignee.former`: the assignee is no longer a member of the space; `assignee.avatarUrl` the token's
 * picture (null if none or a deleted account).
 */
/** A direct link of a Tasks view entry to an active project or area (its chip). */
export const TaskListLink = z.object({
  id: z.uuid(),
  title: z.string(),
  kind: z.enum(['project', 'area']),
});
export type TaskListLink = z.infer<typeof TaskListLink>;

export const TaskListEntry = z.object({
  id: z.uuid(),
  title: z.string(),
  /** Plain text (may be empty). */
  description: z.string(),
  status: TaskStatus,
  done: z.boolean(),
  dueDate: DateOnly.nullable(),
  home: ItemHome,
  folderId: z.uuid().nullable(),
  homePath: z.array(HomePathEntry),
  assignee: z
    .object({
      id: z.uuid(),
      name: z.string(),
      avatarUrl: z.string().nullable(),
      former: z.boolean(),
    })
    .nullable(),
  /** Routines: the rule (null: not repeating) and the mode. */
  repeatRule: z.string().nullable(),
  repeatMode: RepeatMode,
  /** When the task was set done (null when not done). */
  completedAt: Timestamp.nullable(),
  /** Most recent completion timestamp from `task_completions`, or null if none. */
  lastCompletedAt: Timestamp.nullable().default(null),
  /** Total number of logged completions in `task_completions`. */
  completionsCount: z.number().int().nonnegative().default(0),
  /** Direct links to active projects and areas, by link position in the owner's list, then owner id. */
  links: z.array(TaskListLink),
  position: z.string().optional(),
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

export const TaskSort = z.enum(['due', 'created', 'title', 'updated', 'manual']);
export type TaskSort = z.infer<typeof TaskSort>;

/**
 * `GET /api/spaces/:id/tasks` (para-model i.5, TK-07). Filters combine with AND: `status` and
 * `assignee` (comma lists, any of), `dueBefore` / `dueAfter` (dates, inclusive), `noDue` (no due date;
 * not with a due range), at most one of `projectId` / `areaId` (linked tasks) / `folderId` (directly in
 * it; `subfolders=true`: anywhere below it). Done tasks are left out unless `includeDone=true` or
 * `status` names `done`. `repeating` (`true` routines only, `false` none). Status is always the first
 * sort key (todo, in progress, done); then `sort` (`due` default, tasks without a date last in their
 * status group in both orders; `title`, `updated`, `created`), `order` (default `asc`); ties by id in
 * the same direction.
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

const DocumentTitle = z
  .string()
  .trim()
  .refine((s) => Array.from(s).length <= 200, { message: 'At most 200 characters' });
const ItemTitle = z.string().trim().min(1).max(200);

/** A project or area to link a new item to (b.6). */
export const LinkTarget = z.strictObject({ type: z.enum(['project', 'area']), id: z.uuid() });
export type LinkTarget = z.infer<typeof LinkTarget>;

/**
 * Where a new item goes (b.6, ADR-037): no `home` or `folderId` (with or without `linkTo`): the kind's
 * home (document: the Resources root, task: Tasks, event: the Calendar); `home: "inbox"`: the Inbox; a
 * document's `folderId`: that folder of Resources (`home` absent or `resources`). A task or event with
 * a `folderId` or another kind's home, a document with `tasks` / `calendar`, and `home: "inbox"` with
 * a folder or with a non-empty `linkTo` are 400. The `linkTo` links are added in the same transaction
 * (any invalid target fails the whole create).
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
    description: PlainDescription.optional(),
    position: Position.optional(),
    ...Placement,
  })
  .refine(placementOk)
  .refine((b) => homeFitsKind('document', b));
export type CreateDocumentBody = z.infer<typeof CreateDocumentBody>;

export const UpdateDocumentBody = z.strictObject({
  baseVersion: BaseVersion,
  title: DocumentTitle.optional(),
  description: PlainDescription.optional(),
});
export type UpdateDocumentBody = z.infer<typeof UpdateDocumentBody>;

/** Plain text description: at most 10 000 code points (ADR-038; Zod's .max counts UTF-16 units). */
const InboxDescription = z
  .string()
  .refine((s) => Array.from(s).length <= 10000, { message: 'At most 10 000 characters' });

/**
 * `POST /api/inbox-entries`: the entry always goes to the Inbox (`home`, `folderId` and `position` are
 * 400: strict). `linkTo` (projects and areas only; decided 2026-12-28): the links are added in the same
 * transaction and the entry stays in the Inbox; any invalid target fails the whole create.
 */
export const CreateInboxEntryBody = z.strictObject({
  spaceId: z.uuid(),
  title: DocumentTitle.optional(),
  description: InboxDescription.optional(),
  linkTo: z.array(LinkTarget).max(100).optional(),
});
export type CreateInboxEntryBody = z.infer<typeof CreateInboxEntryBody>;

export const UpdateInboxEntryBody = z.strictObject({
  baseVersion: BaseVersion,
  title: DocumentTitle.optional(),
  description: InboxDescription.optional(),
});
export type UpdateInboxEntryBody = z.infer<typeof UpdateInboxEntryBody>;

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
  .refine(placementOk)
  .refine((b) => homeFitsKind('task', b));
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

/**
 * The time fields of an event body (para-model f.2): timed `startLocal` + `endLocal` in `timezone`, or
 * all-day (`allDay: true`) `startDate` + `endDate` (end inclusive); `startsAt` / `endsAt` are read
 * only (a body with them is 400, strict objects).
 */
const EventTimeFields = {
  allDay: z.boolean().optional(),
  startLocal: LocalDateTime.optional(),
  endLocal: LocalDateTime.optional(),
  startDate: DateOnly.optional(),
  endDate: DateOnly.optional(),
  rrule: EventRule.nullable().optional(),
};

/**
 * `POST /api/events`: `timezone` is required (the creator's device zone); timed events need
 * `startLocal` and `endLocal` (no dates), all-day ones `startDate` and `endDate` (no local times);
 * the end is not before the start. The rule's UNTIL form, UNTIL before the start and a rule without
 * any date are checked by the API (400).
 */
export const CreateEventBody = z
  .strictObject({
    spaceId: z.uuid(),
    title: ItemTitle,
    description: PlainDescription.optional(),
    timezone: TimeZone,
    ...EventTimeFields,
    location: z.string().max(200).nullable().optional(),
    position: Position.optional(),
    ...Placement,
  })
  .refine((b) =>
    b.allDay === true
      ? b.startDate !== undefined &&
        b.endDate !== undefined &&
        b.startLocal === undefined &&
        b.endLocal === undefined &&
        b.endDate >= b.startDate
      : b.startLocal !== undefined &&
        b.endLocal !== undefined &&
        b.startDate === undefined &&
        b.endDate === undefined &&
        b.endLocal >= b.startLocal,
  )
  .refine(placementOk)
  .refine((b) => homeFitsKind('event', b));
export type CreateEventBody = z.infer<typeof CreateEventBody>;

/**
 * `PATCH /api/events/:id` edits the whole series ("only this event": `OccurrencePatchBody`). The fields
 * must fit the merged event: `startLocal` / `endLocal` only on a timed one, `startDate` / `endDate`
 * only on an all-day one; switching `allDay` needs both fields of the new kind (the old pair is
 * cleared). The order of start and end, the rule's UNTIL form and its dates are checked by the API.
 */
export const UpdateEventBody = z.strictObject({
  baseVersion: BaseVersion,
  title: ItemTitle.optional(),
  description: PlainDescription.optional(),
  timezone: TimeZone.optional(),
  ...EventTimeFields,
  location: z.string().max(200).nullable().optional(),
});
export type UpdateEventBody = z.infer<typeof UpdateEventBody>;

/** Which occurrences an occurrence edit applies to (EV-06): only this, this and following, all. */
export const OccurrenceScope = z.enum(['this', 'following', 'all']);
export type OccurrenceScope = z.infer<typeof OccurrenceScope>;

/** Path of the occurrence routes: the event id and the occurrence key. */
export const OccurrenceParams = z.object({ id: z.uuid(), key: OccurrenceKey });
export type OccurrenceParams = z.infer<typeof OccurrenceParams>;

/**
 * `PATCH /api/events/:id/occurrences/:key` with `scope: "this"` (f.3, EV-06 c2): the fields are merged
 * into that occurrence's override (time fields of the event's kind only; the end not before the start).
 */
export const OccurrenceThisBody = z.strictObject({
  baseVersion: BaseVersion,
  scope: z.literal('this'),
  title: ItemTitle.optional(),
  description: PlainDescription.optional(),
  startLocal: LocalDateTime.optional(),
  endLocal: LocalDateTime.optional(),
  startDate: DateOnly.optional(),
  endDate: DateOnly.optional(),
});
export type OccurrenceThisBody = z.infer<typeof OccurrenceThisBody>;

/**
 * `scope: "all"` (the series fields, exactly like `PATCH /api/events/:id`) or `scope: "following"`
 * (f.4, EV-06 c3: the series ends before the occurrence and a new series starts from it with these
 * fields; the time fields are the new series' first occurrence, absent: the occurrence's original
 * times). The same fields as `UpdateEventBody`.
 */
export const OccurrenceSeriesBody = UpdateEventBody.extend({
  scope: z.enum(['following', 'all']),
});
export type OccurrenceSeriesBody = z.infer<typeof OccurrenceSeriesBody>;

/** The body of `PATCH /api/events/:id/occurrences/:key`, by `scope`. */
export const OccurrencePatchBody = z.discriminatedUnion('scope', [
  OccurrenceThisBody,
  OccurrenceSeriesBody,
]);
export type OccurrencePatchBody = z.infer<typeof OccurrencePatchBody>;

/** `DELETE /api/events/:id/occurrences/:key?scope=&baseVersion=` (EV-06 c6). */
export const OccurrenceDeleteQuery = z.object({
  scope: OccurrenceScope,
  baseVersion: z
    .string()
    .regex(/^[1-9]\d{0,9}$/)
    .transform(Number)
    .pipe(BaseVersion.max(2147483647)),
});
export type OccurrenceDeleteQuery = z.infer<typeof OccurrenceDeleteQuery>;

/**
 * The answer of `PATCH …/occurrences/:key`: the event (scope `this`: its new `exceptions`; `all`: the
 * edited series; `following`: the old series, ended before the occurrence) and, for a split, the new
 * series (`newSeries`, absent when nothing was split: scope `this` or `all`, or the first occurrence).
 */
export const OccurrenceResult = z.object({
  event: CalendarEvent,
  newSeries: CalendarEvent.optional(),
});
export type OccurrenceResult = z.infer<typeof OccurrenceResult>;

/**
 * The answer of `DELETE …/occurrences/:key`: the event (scope `this`: cancelled key; `following`: the
 * series ended before it), or null when the series went to the trash (`all`, or `following` on the
 * first occurrence).
 */
export const OccurrenceDeleteResult = z.object({ event: CalendarEvent.nullable() });
export type OccurrenceDeleteResult = z.infer<typeof OccurrenceDeleteResult>;

/**
 * `POST /api/documents|tasks|events/:id/move` (b.5): documents `folderId` (a folder of Resources; `home`
 * absent or `resources`), `home: "resources"` (the Resources root), `home: "inbox"`; tasks and events
 * only between `home: "inbox"` and their own home (`tasks` / `calendar`; anything else 400, checked by
 * the route, which knows the kind); neither: the current home (reorder). `position` absent: appended
 * after the last sibling. No `baseVersion` (last write wins).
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
/**
 * The kind of a revision's snapshot (`revisions.entity_type`, capture-classify.md 7): an item's history
 * lists the revisions of every kind it had; a project's, area's or folder's is always its own kind.
 */
export const RevisionEntityKind = z.enum([
  'inbox',
  'document',
  'task',
  'event',
  'project',
  'area',
  'folder',
]);
export type RevisionEntityKind = z.infer<typeof RevisionEntityKind>;

export const RevisionSummary = z.object({
  version: z.number().int().min(1),
  authorIds: z.array(z.uuid()),
  changedFields: z.array(z.string()),
  createdAt: Timestamp,
  kind: RevisionKind,
  /** The snapshot's kind; `changedFields` are that kind's API names. */
  entityKind: RevisionEntityKind,
  /** A document's "Save version" (a manual checkpoint); absent for every other revision. */
  manual: z.literal(true).optional(),
});
export type RevisionSummary = z.infer<typeof RevisionSummary>;

/**
 * `GET /api/documents/:id/revisions/:version/content`: the document's block tree as of that version
 * (the latest content at or before it; `[]` before the first checkpoint). Read only, any member.
 */
export const DocumentRevisionContent = z.object({
  version: z.number().int().min(1),
  content: z.array(z.unknown()),
});
export type DocumentRevisionContent = z.infer<typeof DocumentRevisionContent>;

export const RevisionsPage = page(RevisionSummary);
export type RevisionsPage = z.infer<typeof RevisionsPage>;

/** A revision with the object as it was at that version (same shape as the object's API). */
export const revisionDetail = <T extends z.ZodType>(snapshot: T) =>
  RevisionSummary.extend({ snapshot });
export const DocumentRevision = revisionDetail(DocumentMeta);
export const TaskRevision = revisionDetail(Task);
export const EventRevision = revisionDetail(CalendarEvent);
export const InboxEntryRevision = revisionDetail(InboxEntry);
/** Any revision detail; the most specific snapshot shapes are tried first. */
export const RevisionDetail = z.union([
  TaskRevision,
  EventRevision,
  DocumentRevision,
  InboxEntryRevision,
]);
export type RevisionDetail = z.infer<typeof RevisionDetail>;

/**
 * `GET /api/<item kind>/:id/revisions/:version` and `GET /api/items/:id/revisions/:version`: the
 * snapshot in its own kind's shape (also a kind the item no longer has), keyed by `entityKind`.
 */
export const ItemRevision = z.discriminatedUnion('entityKind', [
  DocumentRevision.extend({ entityKind: z.literal('document') }),
  TaskRevision.extend({ entityKind: z.literal('task') }),
  EventRevision.extend({ entityKind: z.literal('event') }),
  InboxEntryRevision.extend({ entityKind: z.literal('inbox') }),
]);
export type ItemRevision = z.infer<typeof ItemRevision>;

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
export const RestoredInboxEntry = restoredObject(InboxEntry);

/** `POST /api/<kind>/:id/revisions/:version/restore` body: the version the client saw. */
export const RestoreRevisionBody = z.strictObject({ baseVersion: BaseVersion });
export type RestoreRevisionBody = z.infer<typeof RestoreRevisionBody>;

// ---------------------------------------------------------------- type change and Send (capture-classify.md 5.2–5.4, 6)

/** The kinds an item can switch between (ADR-029): the four item kinds. */
export const SwitchableKind = z.enum(['inbox', 'document', 'task', 'event']);
export type SwitchableKind = z.infer<typeof SwitchableKind>;

/** Most entries of one `POST /api/items/send-batch`. */
export const MAX_SEND_BATCH = 100;

/** Plain text of a type change's carry-over: at most 10 000 code points (ADR-038). */
export const MAX_CARRIED_TEXT = 10000;

/**
 * `fields` of a type change (5.2): values of the new kind, validated like that kind's POST; they
 * override the carry-over and the dormant values. Not settable here (use the PATCH of the new kind):
 * repeat rules, an event's rule and exceptions, positions and places.
 */
export const KindChangeInboxFields = z.strictObject({
  title: DocumentTitle.optional(),
  description: InboxDescription.optional(),
});
export const KindChangeDocumentFields = z.strictObject({
  title: DocumentTitle.optional(),
  description: PlainDescription.optional(),
});
export const KindChangeTaskFields = z.strictObject({
  title: ItemTitle.optional(),
  description: PlainDescription.optional(),
  status: TaskStatus.optional(),
  dueDate: DateOnly.nullable().optional(),
  assigneeId: z.uuid().nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
});
export const KindChangeEventFields = z.strictObject({
  title: ItemTitle.optional(),
  description: PlainDescription.optional(),
  timezone: TimeZone.optional(),
  allDay: z.boolean().optional(),
  startLocal: LocalDateTime.optional(),
  endLocal: LocalDateTime.optional(),
  startDate: DateOnly.optional(),
  endDate: DateOnly.optional(),
  location: z.string().max(200).nullable().optional(),
});

const kindChange = <K extends SwitchableKind, F extends z.ZodType>(kind: K, fields: F) =>
  z.strictObject({
    kind: z.literal(kind),
    baseVersion: BaseVersion,
    today: DateOnly.optional(),
    fields: fields.optional(),
  });

/**
 * `POST /api/items/:id/kind` (5.2): the new kind, the entity version the client saw (any change since:
 * 409), the client's date (an event without a date source: all-day on `today`, ADR-038) and the new
 * kind's `fields`.
 */
export const KindChangeBody = z.discriminatedUnion('kind', [
  kindChange('inbox', KindChangeInboxFields),
  kindChange('document', KindChangeDocumentFields),
  kindChange('task', KindChangeTaskFields),
  kindChange('event', KindChangeEventFields),
]);
export type KindChangeBody = z.infer<typeof KindChangeBody>;

/** A warning of a type change: `description_truncated` (text cut at 10 000 code points, ADR-038). */
export const KindChangeWarning = z.enum(['description_truncated']);
export type KindChangeWarning = z.infer<typeof KindChangeWarning>;

/** Any item in its kind's shape (the most specific shapes are tried first). */
export const AnyItem = z.union([Task, CalendarEvent, DocumentMeta, InboxEntry]);
export type AnyItem = z.infer<typeof AnyItem>;

/**
 * The answer of `POST /api/items/:id/kind`: the item in its new kind's shape (in the Inbox), the kind
 * it had, the API fields of the new kind filled by the carry-over (6; empty when a dormant row woke or
 * nothing changed) and the warnings.
 */
export const KindChangeResult = z.object({
  item: AnyItem,
  previousKind: SwitchableKind,
  carried: z.array(z.string()),
  warnings: z.array(KindChangeWarning),
});
export type KindChangeResult = z.infer<typeof KindChangeResult>;

/**
 * `POST /api/items/:id/send` (5.3): from the Inbox to the kind's home; `folderId` (documents only;
 * absent or null: the Resources root) and `position` (absent: appended).
 */
export const SendBody = z.strictObject({
  baseVersion: BaseVersion,
  folderId: z.uuid().nullable().optional(),
  position: Position.optional(),
});
export type SendBody = z.infer<typeof SendBody>;

/** `POST /api/items/send-batch` (5.3, CC-04): each entry on its own (never all-or-nothing). */
export const SendBatchBody = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.uuid(),
        baseVersion: BaseVersion,
        folderId: z.uuid().nullable().optional(),
      }),
    )
    .min(1)
    .max(MAX_SEND_BATCH),
});
export type SendBatchBody = z.infer<typeof SendBatchBody>;

/** One batch entry's result: `{ ok: true, item }` or `{ error }` (the error code of the single route). */
export const SendBatchResult = z.union([
  z.object({ ok: z.literal(true), item: AnyItem }),
  z.object({ error: z.string() }),
]);
export type SendBatchResult = z.infer<typeof SendBatchResult>;
export const SendBatchResponse = z.object({ results: z.array(SendBatchResult) });
export type SendBatchResponse = z.infer<typeof SendBatchResponse>;

/**
 * `POST /api/items/kind-batch` (CC-04 batch Type): one type change per entry, each on its own (its own
 * savepoint, never all-or-nothing), the rules of `POST /api/items/:id/kind` without `fields`; mixed
 * kinds allowed; `today` the client's date for every entry.
 */
export const KindBatchBody = z.strictObject({
  items: z
    .array(z.strictObject({ id: z.uuid(), kind: SwitchableKind, baseVersion: BaseVersion }))
    .min(1)
    .max(MAX_SEND_BATCH),
  today: DateOnly.optional(),
});
export type KindBatchBody = z.infer<typeof KindBatchBody>;

/** One kind-batch entry's result: the single route's answer with `ok`, or `{ error, current? }`. */
export const KindBatchResult = z.union([
  z.object({
    ok: z.literal(true),
    item: AnyItem,
    previousKind: SwitchableKind,
    carried: z.array(z.string()),
    warnings: z.array(KindChangeWarning),
  }),
  z.object({ error: z.string(), current: z.unknown().optional() }),
]);
export type KindBatchResult = z.infer<typeof KindBatchResult>;
export const KindBatchResponse = z.object({ results: z.array(KindBatchResult) });
export type KindBatchResponse = z.infer<typeof KindBatchResponse>;
