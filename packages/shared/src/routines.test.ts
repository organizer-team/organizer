import { describe, expect, it } from 'vitest';
import { CreateTaskBody, RepeatRule, Task, TasksListQuery, UpdateTaskBody } from './content.js';
import {
  CompleteTaskBody,
  CompleteTaskResult,
  CompletionParams,
  TaskCompletion,
  TaskCompletionEntry,
  TaskCompletionsPage,
  UndoCompletionBody,
} from './routines.js';

const id = '7a0c1f4e-2b1d-4c3e-9f5a-1b2c3d4e5f60';
const ts = '2027-01-01T00:00:00.000Z';

const task = {
  id,
  spaceId: id,
  version: 2,
  createdAt: ts,
  updatedAt: ts,
  createdBy: id,
  updatedBy: id,
  archivedAt: null,
  archivedBy: null,
  home: 'inbox',
  folderId: null,
  title: 'Water plants',
  description: '',
  status: 'todo',
  done: false,
  completedAt: null,
  completedBy: null,
  dueDate: '2027-01-02',
  assigneeId: null,
  priority: 0,
  position: 'a0',
  repeatRule: 'FREQ=DAILY',
  repeatStart: '2027-01-01',
  repeatMode: 'by_schedule',
  repeatCount: 1,
  completionsCount: 0,
  lastCompletedAt: null,
};

const completion = {
  id,
  completedAt: ts,
  completedBy: id,
  dueDate: '2027-01-01',
  nextDueDate: '2027-01-02',
  durationSeconds: 0,
  timeLogCount: 0,
};
const entry = { ...completion, taskVersion: 4 };

describe('routine schemas', () => {
  it('RepeatRule: the grammar of @organizer/rules', () => {
    expect(RepeatRule.safeParse('FREQ=WEEKLY;BYDAY=MO,WE').success).toBe(true);
    expect(RepeatRule.safeParse('FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20271231').success).toBe(true);
    // a task's UNTIL is a date; the local date-time form is for timed events
    expect(RepeatRule.safeParse('FREQ=DAILY;UNTIL=20271231T090000').success).toBe(false);
    for (const bad of ['RRULE:FREQ=DAILY', 'FREQ=DAILY;COUNT=0', 'FREQ=DAILY;BYHOUR=9', '']) {
      expect([bad, RepeatRule.safeParse(bad).success]).toEqual([bad, false]);
    }
  });

  it('Task carries the rule fields', () => {
    expect(Task.parse(task)).toEqual(task);
    expect(Task.safeParse({ ...task, repeatMode: 'weekly' }).success).toBe(false);
    expect(Task.safeParse({ ...task, repeatCount: -1 }).success).toBe(false);
    const missing: Record<string, unknown> = { ...task };
    delete missing.repeatCount;
    expect(Task.safeParse(missing).success).toBe(false);
  });

  it('task bodies take repeatRule, repeatStart, repeatMode and today', () => {
    const create = {
      spaceId: id,
      title: 'R',
      repeatRule: 'FREQ=DAILY;INTERVAL=2',
      repeatStart: '2027-01-01',
      repeatMode: 'from_completion',
      today: '2027-01-01',
    };
    expect(CreateTaskBody.safeParse(create).success).toBe(true);
    expect(CreateTaskBody.safeParse({ ...create, repeatRule: 'FREQ=SECONDLY' }).success).toBe(
      false,
    );
    expect(CreateTaskBody.safeParse({ ...create, repeatMode: 'never' }).success).toBe(false);
    expect(CreateTaskBody.safeParse({ ...create, today: '2027-01-01T00:00:00Z' }).success).toBe(
      false,
    );
    expect(CreateTaskBody.safeParse({ ...create, repeatCount: 1 }).success).toBe(false);
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, repeatRule: null }).success).toBe(true);
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, repeatStart: null }).success).toBe(true);
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, repeatMode: 'ask' }).success).toBe(true);
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, repeatCount: 0 }).success).toBe(false);
  });

  it('TasksListQuery: repeating=true|false', () => {
    expect(TasksListQuery.parse({ repeating: 'true' }).repeating).toBe(true);
    expect(TasksListQuery.parse({ repeating: 'false' }).repeating).toBe(false);
    expect(TasksListQuery.safeParse({ repeating: 'yes' }).success).toBe(false);
  });

  it('complete body and result', () => {
    expect(CompleteTaskBody.safeParse({ baseVersion: 1, completedOn: '2027-01-01' }).success).toBe(
      true,
    );
    expect(
      CompleteTaskBody.safeParse({ baseVersion: 1, completedOn: '2027-01-01', nextDueDate: null })
        .success,
    ).toBe(true);
    for (const bad of [
      { completedOn: '2027-01-01' },
      { baseVersion: 1 },
      { baseVersion: 1, completedOn: '2027-02-30' },
      { baseVersion: 1, completedOn: '2027-01-01', nextDueDate: '2027-01-01T00:00:00Z' },
      { baseVersion: 1, completedOn: '2027-01-01', extra: 1 },
    ]) {
      expect([bad, CompleteTaskBody.safeParse(bad).success]).toEqual([bad, false]);
    }
    expect(CompleteTaskResult.parse({ task, completion })).toEqual({ task, completion });
    expect(CompleteTaskResult.parse({ task, completion: null }).completion).toBeNull();
  });

  it('completion entries, page, undo body and params', () => {
    expect(TaskCompletion.parse(completion)).toEqual(completion);
    expect(
      TaskCompletion.safeParse({ ...completion, nextDueDate: null, completedBy: null }).success,
    ).toBe(true);
    // the complete answer's completion has no taskVersion; list entries require it
    expect(TaskCompletion.parse(entry)).toEqual(completion);
    expect(TaskCompletionEntry.parse(entry)).toEqual(entry);
    expect(TaskCompletionEntry.safeParse(completion).success).toBe(false);
    expect(TaskCompletionEntry.safeParse({ ...entry, taskVersion: 1.5 }).success).toBe(false);
    expect(TaskCompletionsPage.safeParse({ items: [completion], nextCursor: null }).success).toBe(
      false,
    );
    expect(TaskCompletionsPage.parse({ items: [entry], nextCursor: 'x' }).items).toHaveLength(1);
    expect(UndoCompletionBody.safeParse({ baseVersion: 3 }).success).toBe(true);
    expect(UndoCompletionBody.safeParse({ baseVersion: 0 }).success).toBe(false);
    expect(CompletionParams.safeParse({ id, cid: id }).success).toBe(true);
    expect(CompletionParams.safeParse({ id, cid: 'x' }).success).toBe(false);
  });
});
