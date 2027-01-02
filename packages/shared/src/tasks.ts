import { z } from 'zod';
import {
  BaseVersion,
  IsoDate,
  ListQuery,
  Position,
  TaskStatusCategory,
  Timestamp,
  page,
} from './content.js';

// Task statuses, instances, execution logs, and time logs (Stage 2a).

export const TaskStatus = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  name: z.string(),
  category: TaskStatusCategory,
  color: z.string(),
  position: z.string(),
  isDefault: z.boolean(),
  createdAt: Timestamp,
});
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TaskStatusesResponse = z.object({
  statuses: z.array(TaskStatus),
});
export type TaskStatusesResponse = z.infer<typeof TaskStatusesResponse>;

export const CreateTaskStatusBody = z.strictObject({
  name: z.string().trim().min(1).max(100),
  category: TaskStatusCategory,
  color: z.string().min(1).max(32).optional(),
  position: Position.optional(),
  isDefault: z.boolean().optional(),
});
export type CreateTaskStatusBody = z.infer<typeof CreateTaskStatusBody>;

export const PatchTaskStatusBody = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  category: TaskStatusCategory.optional(),
  color: z.string().min(1).max(32).optional(),
  position: Position.optional(),
  isDefault: z.boolean().optional(),
});
export type PatchTaskStatusBody = z.infer<typeof PatchTaskStatusBody>;

// ── Task Instances ───────────────────────────────────────────────────────────

export const TaskInstance = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  entityId: z.uuid(),
  statusId: z.uuid(),
  status: TaskStatus.optional(),
  occurrenceIndex: z.number().int().min(0),
  dueDate: IsoDate.nullable(),
  completedAt: Timestamp.nullable(),
  completedBy: z.uuid().nullable(),
  assignees: z.array(z.uuid()),
  version: z.number().int(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type TaskInstance = z.infer<typeof TaskInstance>;

export const TaskInstancesQuery = ListQuery.extend({
  entityId: z.uuid().optional(),
  statusId: z.uuid().optional(),
  category: TaskStatusCategory.optional(),
  assigneeId: z.union([z.uuid(), z.enum(['me', 'unassigned'])]).optional(),
  dueBefore: IsoDate.optional(),
  dueAfter: IsoDate.optional(),
  includeDone: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type TaskInstancesQuery = z.infer<typeof TaskInstancesQuery>;

export const TaskInstancesResponse = page(TaskInstance);
export type TaskInstancesResponse = z.infer<typeof TaskInstancesResponse>;

export const PatchTaskInstanceBody = z.strictObject({
  baseVersion: BaseVersion,
  statusId: z.uuid().optional(),
  dueDate: IsoDate.nullable().optional(),
  assignees: z.array(z.uuid()).max(50).optional(),
  note: z.string().max(1000).nullable().optional(),
});
export type PatchTaskInstanceBody = z.infer<typeof PatchTaskInstanceBody>;

export const CompleteTaskInstanceBody = z.strictObject({
  baseVersion: BaseVersion,
  statusId: z.uuid().optional(),
  note: z.string().max(1000).nullable().optional(),
});
export type CompleteTaskInstanceBody = z.infer<typeof CompleteTaskInstanceBody>;

export const UndoTaskInstanceBody = z.strictObject({
  baseVersion: BaseVersion,
  statusId: z.uuid().optional(),
  note: z.string().max(1000).nullable().optional(),
});
export type UndoTaskInstanceBody = z.infer<typeof UndoTaskInstanceBody>;

// ── Task Execution Logs ──────────────────────────────────────────────────────

export const TaskExecutionLog = z.object({
  id: z.string(),
  spaceId: z.uuid(),
  entityId: z.uuid(),
  instanceId: z.uuid(),
  fromStatusId: z.uuid().nullable(),
  toStatusId: z.uuid(),
  changedBy: z.uuid().nullable(),
  changedAt: Timestamp,
  note: z.string().nullable(),
});
export type TaskExecutionLog = z.infer<typeof TaskExecutionLog>;

export const TaskExecutionLogsQuery = ListQuery.extend({
  entityId: z.uuid().optional(),
  instanceId: z.uuid().optional(),
});
export type TaskExecutionLogsQuery = z.infer<typeof TaskExecutionLogsQuery>;

export const TaskExecutionLogsResponse = page(TaskExecutionLog);
export type TaskExecutionLogsResponse = z.infer<typeof TaskExecutionLogsResponse>;

// ── Task Time Logs ───────────────────────────────────────────────────────────

export const TaskTimeLog = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  entityId: z.uuid(),
  instanceId: z.uuid().nullable(),
  eventEntityId: z.uuid().nullable(),
  userId: z.uuid(),
  startedAt: Timestamp,
  endedAt: Timestamp,
  durationSeconds: z.number().int().min(0),
  note: z.string().nullable(),
  createdAt: Timestamp,
});
export type TaskTimeLog = z.infer<typeof TaskTimeLog>;

export const CreateTaskTimeLogBody = z
  .strictObject({
    instanceId: z.uuid().nullable().optional(),
    eventEntityId: z.uuid().nullable().optional(),
    startedAt: Timestamp,
    endedAt: Timestamp,
    note: z.string().max(1000).nullable().optional(),
  })
  .refine((b) => Date.parse(b.endedAt) >= Date.parse(b.startedAt), 'endedAt must be >= startedAt');
export type CreateTaskTimeLogBody = z.infer<typeof CreateTaskTimeLogBody>;

export const PatchTaskTimeLogBody = z.strictObject({
  instanceId: z.uuid().nullable().optional(),
  eventEntityId: z.uuid().nullable().optional(),
  startedAt: Timestamp.optional(),
  endedAt: Timestamp.optional(),
  note: z.string().max(1000).nullable().optional(),
});
export type PatchTaskTimeLogBody = z.infer<typeof PatchTaskTimeLogBody>;

export const TaskTimeLogsQuery = ListQuery.extend({
  instanceId: z.uuid().optional(),
  userId: z.uuid().optional(),
});
export type TaskTimeLogsQuery = z.infer<typeof TaskTimeLogsQuery>;

export const TaskTimeLogsResponse = page(TaskTimeLog);
export type TaskTimeLogsResponse = z.infer<typeof TaskTimeLogsResponse>;
