import { z } from 'zod';
import { BaseVersion, page, Task } from './content.js';

// Routines (para-model e.2–e.4, i.5; TK-09 to TK-11): complete, the completion log, undo.

const Timestamp = z.iso.datetime({ offset: true });
const DateOnly = z.iso.date();

/**
 * `POST /api/tasks/:id/complete`: `completedOn` is the client's local date (within one day of the
 * server's UTC date); `nextDueDate` only for mode `ask` (absent: the scheduled date; null: no date).
 */
export const CompleteTaskBody = z.strictObject({
  baseVersion: BaseVersion,
  completedOn: DateOnly,
  nextDueDate: DateOnly.nullable().optional(),
});
export type CompleteTaskBody = z.infer<typeof CompleteTaskBody>;

/** One logged completion of a task (one-off or routine); `nextDueDate` null: no date, one-off, or the routine ended. */
export const TaskCompletion = z.object({
  id: z.uuid(),
  completedAt: Timestamp,
  completedBy: z.uuid().nullable(),
  dueDate: DateOnly.nullable(),
  nextDueDate: DateOnly.nullable(),
  durationSeconds: z.number().int().nonnegative(),
  timeLogCount: z.number().int().nonnegative(),
});
export type TaskCompletion = z.infer<typeof TaskCompletion>;

/**
 * An entry of `GET /api/tasks/:id/completions`: a completion plus `taskVersion`, the task version it
 * produced (read only); undoable only while it is the latest and the task is still at that version.
 */
export const TaskCompletionEntry = TaskCompletion.extend({ taskVersion: z.number().int() });
export type TaskCompletionEntry = z.infer<typeof TaskCompletionEntry>;

/** The answer of complete: the task, and the logged completion (null for a task that does not repeat). */
export const CompleteTaskResult = z.object({ task: Task, completion: TaskCompletion.nullable() });
export type CompleteTaskResult = z.infer<typeof CompleteTaskResult>;

/** `GET /api/tasks/:id/completions`: newest first. */
export const TaskCompletionsPage = page(TaskCompletionEntry);
export type TaskCompletionsPage = z.infer<typeof TaskCompletionsPage>;

/** `POST /api/tasks/:id/completions/:cid/undo` body. */
export const UndoCompletionBody = z.strictObject({ baseVersion: BaseVersion });
export type UndoCompletionBody = z.infer<typeof UndoCompletionBody>;

/** Path of the undo route. */
export const CompletionParams = z.object({ id: z.uuid(), cid: z.uuid() });
export type CompletionParams = z.infer<typeof CompletionParams>;
