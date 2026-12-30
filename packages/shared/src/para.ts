import { z } from 'zod';
import {
  BaseVersion,
  CalendarEvent,
  DocumentMeta,
  EntityBase,
  InboxEntry,
  ListQuery,
  page,
  Position,
  restoredObject,
  revisionDetail,
  Task,
  TaskListLink,
  TimeZone,
} from './content.js';

// PARA API (ADR-019, para-model.md i.1): projects, areas, folders, the Inbox and Resources lists, moves.

const Timestamp = z.iso.datetime({ offset: true });

/** A calendar date `YYYY-MM-DD` (a real date: `2027-02-30` is rejected). */
export const IsoDate = z.iso.date();

const Title = z.string().trim().min(1).max(200);
/** Plain text, at most 10 000 characters. */
const Description = z.string().max(10000);

export const ProjectStatus = z.enum(['active', 'completed']);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

/** A card column of the Projects (Active) and Areas lists (0011): 0 left, 1 right. */
export const CardColumn = z.union([z.literal(0), z.literal(1)]);
export type CardColumn = z.infer<typeof CardColumn>;

/**
 * A project: holds only links. `column` and `position` order the Active list (manual order:
 * column, position).
 */
export const Project = z.object({
  ...EntityBase,
  title: z.string(),
  description: z.string(),
  deadline: IsoDate.nullable(),
  status: ProjectStatus,
  completedAt: Timestamp.nullable(),
  position: z.string(),
  column: CardColumn,
  /** Last activity: the project's own changes and link adds/removes (no version of its own). */
  activityAt: Timestamp,
});
export type Project = z.infer<typeof Project>;

/** A PARA area: flat, holds only links. `column` and `position` order the Areas list. */
export const Area = z.object({
  ...EntityBase,
  title: z.string(),
  description: z.string(),
  position: z.string(),
  column: CardColumn,
  /** Last activity: the area's own changes and link adds/removes (no version of its own). */
  activityAt: Timestamp,
});
export type Area = z.infer<typeof Area>;

/** A folder of Resources (`parentId` null: the Resources root); at most 20 levels. */
export const Folder = z.object({
  ...EntityBase,
  parentId: z.uuid().nullable(),
  title: z.string(),
  position: z.string(),
});
export type Folder = z.infer<typeof Folder>;

export const ItemType = z.enum(['document', 'task', 'event', 'inbox']);
export type ItemType = z.infer<typeof ItemType>;

/** An item with its `type` (Inbox list, Resources entries). */
export const TypedItem = z.discriminatedUnion('type', [
  DocumentMeta.extend({ type: z.literal('document') }),
  Task.extend({ type: z.literal('task') }),
  CalendarEvent.extend({ type: z.literal('event') }),
]);
export type TypedItem = z.infer<typeof TypedItem>;

/**
 * An Inbox entry: the item with its `type` and `links`, its direct links to active projects and areas
 * (the row's chips; link position, then owner id; 2026-12-25).
 */
export const InboxItem = z.discriminatedUnion('type', [
  DocumentMeta.extend({ type: z.literal('document'), links: z.array(TaskListLink) }),
  Task.extend({ type: z.literal('task'), links: z.array(TaskListLink) }),
  CalendarEvent.extend({ type: z.literal('event'), links: z.array(TaskListLink) }),
  InboxEntry.extend({ type: z.literal('inbox'), links: z.array(TaskListLink) }),
]);
export type InboxItem = z.infer<typeof InboxItem>;

/** `GET /api/spaces/:id/inbox`: documents, tasks, events and inbox entries mixed, newest arrival first. */
export const InboxPage = page(InboxItem);
export type InboxPage = z.infer<typeof InboxPage>;

/**
 * One entry of `GET /api/spaces/:id/resources`: a subfolder (`entry: "folder"`, the Folder fields), an
 * item of the folder or the root (`entry: "item"`, the item with its `type`) or a link of the folder to
 * an item elsewhere in Resources (`entry: "link"`, `linkId`, the link's `position`, the `item`), in
 * one order by `position, id`. The root has no links.
 */
export const ResourceEntry = z.union([
  Folder.extend({
    entry: z.literal('folder'),
    /** Active subfolders directly inside it. */
    folderCount: z.number().int().min(0),
    /** Active items directly inside it (links of the folder not counted). */
    itemCount: z.number().int().min(0),
  }),
  // `links`: direct links to active projects and areas (like the Inbox)
  DocumentMeta.extend({
    entry: z.literal('item'),
    type: z.literal('document'),
    links: z.array(TaskListLink),
  }),
  Task.extend({
    entry: z.literal('item'),
    type: z.literal('task'),
    links: z.array(TaskListLink),
  }),
  CalendarEvent.extend({
    entry: z.literal('item'),
    type: z.literal('event'),
    links: z.array(TaskListLink),
  }),
  z.object({
    entry: z.literal('link'),
    linkId: z.uuid(),
    position: z.string(),
    item: TypedItem,
  }),
]);
export type ResourceEntry = z.infer<typeof ResourceEntry>;
export const ResourcesPage = page(ResourceEntry);
export type ResourcesPage = z.infer<typeof ResourcesPage>;

/** One node of the flat folder tree (`GET /api/spaces/:id/folders`). */
export const FolderNode = z.object({
  id: z.uuid(),
  parentId: z.uuid().nullable(),
  title: z.string(),
  position: z.string(),
});
export type FolderNode = z.infer<typeof FolderNode>;
export const FoldersResponse = z.object({ folders: z.array(FolderNode) });
export type FoldersResponse = z.infer<typeof FoldersResponse>;

/** An open task on a project or area card (`include=openTasks`). */
export const CardTask = z.object({
  id: z.uuid(),
  title: z.string(),
  dueDate: IsoDate.nullable(),
  /** `dueDate` before today (the local date in the query's `tz`). */
  overdue: z.boolean(),
  /** The task repeats (`repeatRule` set). */
  isRoutine: z.boolean(),
});
export type CardTask = z.infer<typeof CardTask>;

const Count = z.number().int().min(0);

/**
 * Card data of `include=openTasks` (PA-17, PA-18): up to 10 open tasks linked directly (overdue first,
 * then upcoming, undated last), their total, the linked documents and the events not over from today.
 */
const CardFields = {
  openTasks: z.array(CardTask).max(10).optional(),
  openTaskCount: Count.optional(),
  docCount: Count.optional(),
  upcomingEventCount: Count.optional(),
};

export const ProjectListEntry = Project.extend({
  ...CardFields,
  /** Linked areas in the project's link order. */
  areas: z.array(z.object({ id: z.uuid(), title: z.string() })).optional(),
});
export type ProjectListEntry = z.infer<typeof ProjectListEntry>;

export const AreaListEntry = Area.extend({
  ...CardFields,
  /** Linked active (not completed) projects in the area's link order. */
  projects: z
    .array(z.object({ id: z.uuid(), title: z.string(), deadline: IsoDate.nullable() }))
    .optional(),
});
export type AreaListEntry = z.infer<typeof AreaListEntry>;

export const ProjectsPage = page(ProjectListEntry);
export type ProjectsPage = z.infer<typeof ProjectsPage>;
export const AreasPage = page(AreaListEntry);
export type AreasPage = z.infer<typeof AreasPage>;

/**
 * `GET /api/spaces/:id/counts`: active Inbox items, active projects (not completed), active areas and
 * open tasks (todo or in progress); all active only (not trashed, not archived).
 */
export const CountsResponse = z.object({
  inbox: z.number().int().min(0),
  /** Live active Inbox items whose kind is not `inbox` (tasks, events, documents): "File all ready · N". */
  inboxReady: z.number().int().min(0),
  projects: z.number().int().min(0),
  areas: z.number().int().min(0),
  tasks: z.number().int().min(0),
  /** Only with `?tz=`: open tasks due before / on today's date in that zone (the Tasks chips). */
  tasksOverdue: z.number().int().min(0).optional(),
  tasksToday: z.number().int().min(0).optional(),
});
export type CountsResponse = z.infer<typeof CountsResponse>;

/** `GET /api/spaces/:id/counts?tz=`: the client's IANA zone (optional; adds the task chip counts). */
export const CountsQuery = z.object({ tz: TimeZone.optional() });
export type CountsQuery = z.infer<typeof CountsQuery>;

// ---------------------------------------------------------------- queries

export const ResourcesQuery = ListQuery.extend({ folderId: z.uuid().optional() });
export type ResourcesQuery = z.infer<typeof ResourcesQuery>;

const SortOrder = z.enum(['asc', 'desc']).default('asc');
/** Card data on the Projects and Areas lists. */
const CardInclude = {
  include: z.literal('openTasks').optional(),
  /**
   * The client's IANA zone (required with `include`, unknown 400): `overdue` compares with today's
   * date there and upcoming events count from today's local midnight there.
   */
  tz: TimeZone.optional(),
};
/** `include` needs `tz`. */
const cardTzOk = (q: { include?: string | undefined; tz?: string | undefined }) =>
  q.include === undefined || q.tz !== undefined;

/**
 * `GET /api/spaces/:id/projects` (PA-17): `sort` and `order` apply to the Active group (`manual` =
 * position, `order` ignored; `deadline` undated last in both orders); completed projects are always
 * by completion date, newest first.
 */
export const ProjectsQuery = ListQuery.extend({
  status: ProjectStatus.default('active'),
  sort: z.enum(['manual', 'deadline', 'title', 'updated', 'created']).default('manual'),
  order: SortOrder,
  ...CardInclude,
}).refine(cardTzOk);
export type ProjectsQuery = z.infer<typeof ProjectsQuery>;

/** `GET /api/spaces/:id/areas` (PA-18). */
export const AreasQuery = ListQuery.extend({
  sort: z.enum(['manual', 'title', 'updated', 'created']).default('manual'),
  order: SortOrder,
  ...CardInclude,
}).refine(cardTzOk);
export type AreasQuery = z.infer<typeof AreasQuery>;

// ---------------------------------------------------------------- bodies

export const CreateProjectBody = z.strictObject({
  spaceId: z.uuid(),
  title: Title,
  description: Description.optional(),
  deadline: IsoDate.nullable().optional(),
  /** Areas of the same space to link the project to (in this order). */
  areaIds: z
    .array(z.uuid())
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
});
export type CreateProjectBody = z.infer<typeof CreateProjectBody>;

export const UpdateProjectBody = z.strictObject({
  baseVersion: BaseVersion,
  title: Title.optional(),
  description: Description.optional(),
  deadline: IsoDate.nullable().optional(),
});
export type UpdateProjectBody = z.infer<typeof UpdateProjectBody>;

export const CreateAreaBody = z.strictObject({
  spaceId: z.uuid(),
  title: Title,
  description: Description.optional(),
});
export type CreateAreaBody = z.infer<typeof CreateAreaBody>;

export const UpdateAreaBody = z.strictObject({
  baseVersion: BaseVersion,
  title: Title.optional(),
  description: Description.optional(),
});
export type UpdateAreaBody = z.infer<typeof UpdateAreaBody>;

export const CreateFolderBody = z.strictObject({
  spaceId: z.uuid(),
  parentId: z.uuid().nullable().optional(),
  title: Title,
  position: Position.optional(),
});
export type CreateFolderBody = z.infer<typeof CreateFolderBody>;

export const UpdateFolderBody = z.strictObject({
  baseVersion: BaseVersion,
  title: Title.optional(),
});
export type UpdateFolderBody = z.infer<typeof UpdateFolderBody>;

/** `POST /api/folders/:id/move`: `parentId` null = the Resources root, absent = the current parent. */
export const MoveFolderBody = z.strictObject({
  parentId: z.uuid().nullable().optional(),
  position: Position.optional(),
});
export type MoveFolderBody = z.infer<typeof MoveFolderBody>;

/**
 * `POST /api/projects/:id/move` and `/api/areas/:id/move`: reorder in their list and/or move to the
 * other card column (0011). At least one of them; a new `column` without `position` appends to it.
 */
export const ReorderBody = z
  .strictObject({ position: Position.optional(), column: CardColumn.optional() })
  .refine((b) => b.position !== undefined || b.column !== undefined);
export type ReorderBody = z.infer<typeof ReorderBody>;

/** `POST /api/projects/:id/complete` and `…/reopen`. */
export const ProjectStatusBody = z.strictObject({ baseVersion: BaseVersion });
export type ProjectStatusBody = z.infer<typeof ProjectStatusBody>;

// ---------------------------------------------------------------- history

export const ProjectRevision = revisionDetail(Project);
export const AreaRevision = revisionDetail(Area);
export const FolderRevision = revisionDetail(Folder);
export const RestoredProject = restoredObject(Project);
export const RestoredArea = restoredObject(Area);
export const RestoredFolder = restoredObject(Folder);
