import { z } from 'zod';

const Timestamp = z.iso.datetime({ offset: true });
const TimeLogNote = z.string().max(2000);
const PositiveInt = z.number().int().positive();

export const TaskTimeLog = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  taskId: z.uuid(),
  startedAt: Timestamp,
  endedAt: Timestamp,
  durationSeconds: PositiveInt,
  eventId: z.uuid().nullable(),
  eventTitle: z.string().nullable(),
  completionId: z.uuid().nullable(),
  taskTitle: z.string().nullable().optional(),
  note: TimeLogNote,
  createdBy: z.uuid().nullable(),
  createdAt: Timestamp,
  updatedBy: z.uuid().nullable(),
  updatedAt: Timestamp,
});
export type TaskTimeLog = z.infer<typeof TaskTimeLog>;

export const CreateTaskTimeLogBody = z
  .strictObject({
    startedAt: Timestamp,
    endedAt: Timestamp,
    durationSeconds: PositiveInt.optional(),
    eventId: z.uuid().nullable().optional(),
    completionId: z.uuid().nullable().optional(),
    note: TimeLogNote.optional(),
  })
  .refine((data) => Date.parse(data.endedAt) > Date.parse(data.startedAt), {
    message: 'endedAt must be after startedAt',
    path: ['endedAt'],
  });
export type CreateTaskTimeLogBody = z.infer<typeof CreateTaskTimeLogBody>;

export const UpdateTaskTimeLogBody = z
  .strictObject({
    startedAt: Timestamp.optional(),
    endedAt: Timestamp.optional(),
    durationSeconds: PositiveInt.optional(),
    eventId: z.uuid().nullable().optional(),
    completionId: z.uuid().nullable().optional(),
    note: TimeLogNote.optional(),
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
export type UpdateTaskTimeLogBody = z.infer<typeof UpdateTaskTimeLogBody>;

export const TaskTimeLogsResponse = z.object({
  logs: z.array(TaskTimeLog),
  totalDurationSeconds: z.number().int().nonnegative(),
});
export type TaskTimeLogsResponse = z.infer<typeof TaskTimeLogsResponse>;

export const EventTimeLogResponse = z.object({
  log: TaskTimeLog.nullable(),
});
export type EventTimeLogResponse = z.infer<typeof EventTimeLogResponse>;

export const LinkEventTimeLogBody = z.strictObject({
  taskId: z.uuid(),
  note: TimeLogNote.optional(),
});
export type LinkEventTimeLogBody = z.infer<typeof LinkEventTimeLogBody>;

export const TaskTimeLogParams = z.object({ taskId: z.uuid() });
export type TaskTimeLogParams = z.infer<typeof TaskTimeLogParams>;

export const TimeLogParams = z.object({ logId: z.uuid() });
export type TimeLogParams = z.infer<typeof TimeLogParams>;

export const EventTimeLogParams = z.object({ eventId: z.uuid() });
export type EventTimeLogParams = z.infer<typeof EventTimeLogParams>;
