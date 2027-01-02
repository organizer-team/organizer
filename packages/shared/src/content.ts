import { z } from 'zod';

// Shared primitives and unified `registry` entity + revision schemas (Stage 2a).

export const Timestamp = z.iso.datetime({ offset: true });
export type Timestamp = z.infer<typeof Timestamp>;

/** A calendar date `YYYY-MM-DD`, validated as a real Gregorian date. */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')
  .refine((v) => {
    const y = Number(v.slice(0, 4));
    const m = Number(v.slice(5, 7));
    const d = Number(v.slice(8, 10));
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, 'invalid calendar date');
export type IsoDate = z.infer<typeof IsoDate>;

/** A local date-time without offset: `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss`. */
export const LocalDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'expected YYYY-MM-DDTHH:mm[:ss]');
export type LocalDateTime = z.infer<typeof LocalDateTime>;

/** An IANA timezone identifier (e.g. `UTC`, `Europe/Berlin`). */
export const TimeZone = z
  .string()
  .min(1)
  .max(100)
  .refine((tz) => {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'unknown timezone');
export type TimeZone = z.infer<typeof TimeZone>;

/** Optimistic-locking version supplied by callers on mutating requests. */
export const BaseVersion = z.number().int().min(1);
export type BaseVersion = z.infer<typeof BaseVersion>;

/** Fractional-indexing position string. */
export const Position = z.string().min(1).max(200);
export type Position = z.infer<typeof Position>;

/** Standard cursor-paginated list query (`?limit&cursor`). */
export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  cursor: z.string().min(1).max(500).optional(),
});
export type ListQuery = z.infer<typeof ListQuery>;

/** Helper to build a paginated response schema `{ items, nextCursor }`. */
export function page<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

/** Entity title: trimmed, 1–300 characters. */
export const EntityTitle = z.string().trim().min(1).max(300);

/** PARA role of a `registry` entity. */
export const ParaRole = z.enum(['inbox', 'project', 'area', 'resource']);
export type ParaRole = z.infer<typeof ParaRole>;

/** Project status (`registry.project_status`). */
export const ProjectStatus = z.enum(['active', 'completed']);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

/** Task repeat mode (`registry.repeat_mode`). */
export const TaskRepeatMode = z.enum(['by_schedule', 'from_completion', 'ask']);
export type TaskRepeatMode = z.infer<typeof TaskRepeatMode>;

/** Task status category (`task_statuses.category`). */
export const TaskStatusCategory = z.enum(['open', 'in_progress', 'done', 'skipped']);
export type TaskStatusCategory = z.infer<typeof TaskStatusCategory>;

/** Two-column layout slot (`0 | 1`). */
export const ColumnSlot = z.union([z.literal(0), z.literal(1)]);
export type ColumnSlot = z.infer<typeof ColumnSlot>;

/** Task definition block on a `registry` entity (present when `isTask === true`). */
export const EntityTaskConfig = z.object({
  defaultAssigneeIds: z.array(z.uuid()),
  repeatRule: z.string().nullable(),
  repeatStart: IsoDate.nullable(),
  repeatMode: TaskRepeatMode,
});
export type EntityTaskConfig = z.infer<typeof EntityTaskConfig>;

export const EntityTaskConfigInput = z.strictObject({
  defaultAssigneeIds: z.array(z.uuid()).max(50).optional(),
  repeatRule: z.string().min(1).max(500).nullable().optional(),
  repeatStart: IsoDate.nullable().optional(),
  repeatMode: TaskRepeatMode.optional(),
});
export type EntityTaskConfigInput = z.infer<typeof EntityTaskConfigInput>;

/** Event block on a `registry` entity (present when `calendarId` is set). */
export const EntityEventConfig = z.object({
  calendarId: z.uuid(),
  allDay: z.boolean(),
  startLocal: LocalDateTime.nullable(),
  endLocal: LocalDateTime.nullable(),
  startDate: IsoDate.nullable(),
  endDate: IsoDate.nullable(),
  timezone: z.string().nullable(),
  rrule: z.string().nullable(),
  exceptions: z.record(z.string(), z.unknown()),
  location: z.string().nullable(),
  startAt: Timestamp.nullable(),
  endAt: Timestamp.nullable(),
  recurrenceEndAt: Timestamp.nullable(),
});
export type EntityEventConfig = z.infer<typeof EntityEventConfig>;

export const EntityEventConfigInput = z.strictObject({
  calendarId: z.uuid(),
  allDay: z.boolean().optional(),
  startLocal: LocalDateTime.nullable().optional(),
  endLocal: LocalDateTime.nullable().optional(),
  startDate: IsoDate.nullable().optional(),
  endDate: IsoDate.nullable().optional(),
  timezone: TimeZone.nullable().optional(),
  rrule: z.string().min(1).max(500).nullable().optional(),
  exceptions: z.record(z.string(), z.unknown()).optional(),
  location: z.string().max(200).nullable().optional(),
});
export type EntityEventConfigInput = z.infer<typeof EntityEventConfigInput>;

export const EntityEventConfigPatch = z.strictObject({
  calendarId: z.uuid().optional(),
  allDay: z.boolean().optional(),
  startLocal: LocalDateTime.nullable().optional(),
  endLocal: LocalDateTime.nullable().optional(),
  startDate: IsoDate.nullable().optional(),
  endDate: IsoDate.nullable().optional(),
  timezone: TimeZone.nullable().optional(),
  rrule: z.string().min(1).max(500).nullable().optional(),
  exceptions: z.record(z.string(), z.unknown()).optional(),
  location: z.string().max(200).nullable().optional(),
});
export type EntityEventConfigPatch = z.infer<typeof EntityEventConfigPatch>;

/** Project block on a `registry` entity (present when `paraRole === 'project'`). */
export const EntityProjectConfig = z.object({
  projectStatus: ProjectStatus,
  deadline: IsoDate.nullable(),
});
export type EntityProjectConfig = z.infer<typeof EntityProjectConfig>;

export const EntityProjectConfigInput = z.strictObject({
  projectStatus: ProjectStatus.optional(),
  deadline: IsoDate.nullable().optional(),
});
export type EntityProjectConfigInput = z.infer<typeof EntityProjectConfigInput>;

/** Unified `registry` entity response shape. */
export const RegistryEntity = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  paraRole: ParaRole,
  title: z.string(),
  description: z.string(),
  position: z.string(),
  column: ColumnSlot,
  homeChangedAt: Timestamp,
  activityAt: Timestamp,
  hasDoc: z.boolean(),
  contentText: z.string().nullable(),
  contentUpdatedAt: Timestamp.nullable(),
  isTask: z.boolean(),
  task: EntityTaskConfig.nullable(),
  event: EntityEventConfig.nullable(),
  project: EntityProjectConfig.nullable(),
  version: z.number().int(),
  createdAt: Timestamp,
  createdBy: z.uuid().nullable(),
  updatedAt: Timestamp,
  updatedBy: z.uuid().nullable(),
  archivedAt: Timestamp.nullable(),
  archivedBy: z.uuid().nullable(),
  deletedAt: Timestamp.nullable(),
  deletedBy: z.uuid().nullable(),
});
export type RegistryEntity = z.infer<typeof RegistryEntity>;

/** `GET /api/spaces/:spaceId/entities` query parameters. */
export const EntityListQuery = ListQuery.extend({
  parentId: z.union([z.uuid(), z.literal('root')]).optional(),
  paraRole: ParaRole.optional(),
  isTask: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasEvent: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasDoc: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type EntityListQuery = z.infer<typeof EntityListQuery>;

export const EntityListResponse = page(RegistryEntity);
export type EntityListResponse = z.infer<typeof EntityListResponse>;

/** `POST /api/spaces/:spaceId/entities` body. */
export const CreateEntityBody = z.strictObject({
  title: EntityTitle,
  description: z.string().max(10_000).optional(),
  parentId: z.uuid().nullable().optional(),
  paraRole: ParaRole.optional(),
  position: Position.optional(),
  column: ColumnSlot.optional(),
  isTask: z.boolean().optional(),
  task: EntityTaskConfigInput.optional(),
  /** Optional initial due date for the first task instance when `isTask` is true. */
  dueDate: IsoDate.nullable().optional(),
  event: EntityEventConfigInput.optional(),
  project: EntityProjectConfigInput.optional(),
});
export type CreateEntityBody = z.infer<typeof CreateEntityBody>;

/** `PATCH /api/entities/:id` body. */
export const PatchEntityBody = z.strictObject({
  baseVersion: BaseVersion,
  title: EntityTitle.optional(),
  description: z.string().max(10_000).optional(),
  parentId: z.uuid().nullable().optional(),
  paraRole: ParaRole.optional(),
  position: Position.optional(),
  column: ColumnSlot.optional(),
  isTask: z.boolean().optional(),
  task: EntityTaskConfigInput.nullable().optional(),
  event: EntityEventConfigPatch.nullable().optional(),
  project: EntityProjectConfigInput.nullable().optional(),
});
export type PatchEntityBody = z.infer<typeof PatchEntityBody>;

/** `POST /api/entities/:id/move` body. */
export const MoveEntityBody = z.strictObject({
  baseVersion: BaseVersion,
  parentId: z.uuid().nullable().optional(),
  paraRole: ParaRole.optional(),
  position: Position.optional(),
  column: ColumnSlot.optional(),
});
export type MoveEntityBody = z.infer<typeof MoveEntityBody>;

/** Body for version-checked lifecycle actions (`archive`, `unarchive`, `delete`, `restore`). */
export const EntityVersionBody = z.strictObject({
  baseVersion: BaseVersion,
});
export type EntityVersionBody = z.infer<typeof EntityVersionBody>;

// ── Revisions ────────────────────────────────────────────────────────────────

export const RevisionEntityType = z.enum(['space', 'registry']);
export type RevisionEntityType = z.infer<typeof RevisionEntityType>;

export const RevisionOp = z.enum(['create', 'update', 'delete', 'restore']);
export type RevisionOp = z.infer<typeof RevisionOp>;

export const RevisionSource = z.enum(['user', 'checkpoint', 'manual', 'system']);
export type RevisionSource = z.infer<typeof RevisionSource>;

export const Revision = z.object({
  id: z.string(),
  spaceId: z.uuid(),
  entityType: RevisionEntityType,
  entityId: z.uuid(),
  version: z.number().int(),
  op: RevisionOp,
  source: RevisionSource,
  changedFields: z.array(z.string()),
  snapshot: z.record(z.string(), z.unknown()),
  authorIds: z.array(z.uuid()),
  contributorIds: z.array(z.uuid()),
  createdBy: z.uuid().nullable(),
  createdAt: Timestamp,
  restoredFrom: z.number().int().nullable(),
  undidVersion: z.number().int().nullable(),
});
export type Revision = z.infer<typeof Revision>;

export const RevisionsResponse = page(Revision);
export type RevisionsResponse = z.infer<typeof RevisionsResponse>;

export const RevisionContentResponse = z.object({
  entityId: z.uuid(),
  version: z.number().int(),
  content: z.unknown(),
});
export type RevisionContentResponse = z.infer<typeof RevisionContentResponse>;

export const RestoreRevisionBody = z.strictObject({
  baseVersion: BaseVersion,
});
export type RestoreRevisionBody = z.infer<typeof RestoreRevisionBody>;

// ── Resolve items ────────────────────────────────────────────────────────────

export const ResolveItemsBody = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(200),
});
export type ResolveItemsBody = z.infer<typeof ResolveItemsBody>;

export const ResolvedItem = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  paraRole: ParaRole,
  title: z.string(),
  isTask: z.boolean(),
  hasEvent: z.boolean(),
  hasDoc: z.boolean(),
  archivedAt: Timestamp.nullable(),
  deletedAt: Timestamp.nullable(),
});
export type ResolvedItem = z.infer<typeof ResolvedItem>;

export const ResolveItemsResponse = z.object({
  items: z.array(ResolvedItem),
});
export type ResolveItemsResponse = z.infer<typeof ResolveItemsResponse>;
