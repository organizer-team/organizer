import { z } from 'zod';
import { BaseVersion, ListQuery, Task, TaskStatus } from './content.js';

const Timestamp = z.iso.datetime({ offset: true });
const DateOnly = z.iso.date();
const TaskLogNote = z.string().max(2000);

export const TaskLogKind = z.enum(['time', 'status', 'completion', 'period_closed']);
export type TaskLogKind = z.infer<typeof TaskLogKind>;

export const TaskTimeSource = z.enum(['manual', 'timer', 'event']);
export type TaskTimeSource = z.infer<typeof TaskTimeSource>;

export const TaskLogEntry = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  taskId: z.uuid(),
  kind: TaskLogKind,
  userId: z.uuid().nullable(),
  occurredAt: Timestamp,
  source: TaskTimeSource.nullable(),
  startedAt: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
  durationSeconds: z.number().int().nonnegative().nullable(),
  eventId: z.uuid().nullable(),
  completionId: z.uuid().nullable(),
  fromStatus: TaskStatus.nullable(),
  toStatus: TaskStatus.nullable(),
  dueDate: DateOnly.nullable(),
  nextDueDate: DateOnly.nullable(),
  taskVersion: z.number().int().nullable(),
  voidedAt: Timestamp.nullable(),
  voidedBy: z.uuid().nullable(),
  note: TaskLogNote,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type TaskLogEntry = z.infer<typeof TaskLogEntry>;

export const TaskLogStats = z.object({
  completions: z.number().int().nonnegative(),
  lastCompletedAt: Timestamp.nullable(),
  totalSeconds: z.number().int().nonnegative(),
  unlinkedSeconds: z.number().int().nonnegative(),
});
export type TaskLogStats = z.infer<typeof TaskLogStats>;

export const TaskLogListResponse = z.object({
  entries: z.array(TaskLogEntry),
  nextCursor: z.string().nullable(),
  stats: TaskLogStats,
});
export type TaskLogListResponse = z.infer<typeof TaskLogListResponse>;

export const TaskLogEntryResponse = z.object({
  entry: TaskLogEntry,
});
export type TaskLogEntryResponse = z.infer<typeof TaskLogEntryResponse>;

export const TaskActionLogResponse = z.object({
  task: Task,
  entry: TaskLogEntry,
});
export type TaskActionLogResponse = z.infer<typeof TaskActionLogResponse>;

export const TaskLogListQuery = ListQuery.extend({
  kinds: z
    .string()
    .max(200)
    .transform((v) => v.split(','))
    .pipe(z.array(TaskLogKind).min(1).max(4))
    .optional(),
});
export type TaskLogListQuery = z.infer<typeof TaskLogListQuery>;

export const CreateTaskLogTimeBody = z
  .strictObject({
    startedAt: Timestamp,
    endedAt: Timestamp,
    note: TaskLogNote.optional(),
    completionId: z.uuid().nullable().optional(),
  })
  .refine((data) => Date.parse(data.endedAt) > Date.parse(data.startedAt), {
    message: 'endedAt must be after startedAt',
    path: ['endedAt'],
  });
export type CreateTaskLogTimeBody = z.infer<typeof CreateTaskLogTimeBody>;

export const UpdateTaskLogBody = z
  .strictObject({
    startedAt: Timestamp.optional(),
    endedAt: Timestamp.optional(),
    note: TaskLogNote.optional(),
    completionId: z.uuid().nullable().optional(),
  })
  .refine(
    (data) =>
      data.startedAt === undefined ||
      data.endedAt === undefined ||
      Date.parse(data.endedAt) > Date.parse(data.startedAt),
    {
      message: 'endedAt must be after startedAt',
      path: ['endedAt'],
    },
  );
export type UpdateTaskLogBody = z.infer<typeof UpdateTaskLogBody>;

export const StopTaskTimerBody = z.strictObject({
  endedAt: Timestamp.optional(),
});
export type StopTaskTimerBody = z.infer<typeof StopTaskTimerBody>;

export const LogEventTimeBody = z.strictObject({
  taskId: z.uuid(),
});
export type LogEventTimeBody = z.infer<typeof LogEventTimeBody>;

export const CompleteTaskBody = z.strictObject({
  baseVersion: BaseVersion,
});
export type CompleteTaskBody = z.infer<typeof CompleteTaskBody>;

export const CloseTaskPeriodBody = z.strictObject({
  baseVersion: BaseVersion,
  nextDue: DateOnly.nullable().optional(),
  ended: z.boolean().optional(),
});
export type CloseTaskPeriodBody = z.infer<typeof CloseTaskPeriodBody>;

export const UndoTaskLogBody = z.strictObject({
  baseVersion: BaseVersion.optional(),
});
export type UndoTaskLogBody = z.infer<typeof UndoTaskLogBody>;
