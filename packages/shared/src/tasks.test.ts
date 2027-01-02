import { describe, expect, it } from 'vitest';
import {
  CompleteTaskInstanceBody,
  CreateTaskStatusBody,
  CreateTaskTimeLogBody,
  PatchTaskInstanceBody,
  TaskExecutionLog,
  TaskInstance,
  TaskStatus,
  TaskTimeLog,
} from './tasks.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const TS1 = '2026-12-20T10:00:00Z';
const TS2 = '2026-12-20T11:30:00Z';

describe('tasks schemas', () => {
  it('parses TaskStatus and CreateTaskStatusBody', () => {
    const status = TaskStatus.parse({
      id: UUID1,
      spaceId: UUID2,
      name: 'In Progress',
      category: 'in_progress',
      color: 'blue',
      position: 'a1',
      isDefault: false,
      createdAt: TS1,
    });
    expect(status.category).toBe('in_progress');
    expect(CreateTaskStatusBody.parse({ name: 'Done', category: 'done' }).name).toBe('Done');
  });

  it('parses TaskInstance and mutation bodies', () => {
    const inst = TaskInstance.parse({
      id: UUID1,
      spaceId: UUID2,
      entityId: UUID3,
      statusId: UUID1,
      occurrenceIndex: 0,
      dueDate: '2026-12-25',
      completedAt: null,
      completedBy: null,
      assignees: [UUID3],
      version: 1,
      createdAt: TS1,
      updatedAt: TS1,
    });
    expect(inst.assignees).toEqual([UUID3]);
    expect(PatchTaskInstanceBody.parse({ baseVersion: 1, dueDate: null }).dueDate).toBeNull();
    expect(CompleteTaskInstanceBody.parse({ baseVersion: 1, note: 'Shipped' }).note).toBe(
      'Shipped',
    );
  });

  it('parses TaskExecutionLog and TaskTimeLog', () => {
    const exec = TaskExecutionLog.parse({
      id: '101',
      spaceId: UUID2,
      entityId: UUID3,
      instanceId: UUID1,
      fromStatusId: null,
      toStatusId: UUID1,
      changedBy: UUID3,
      changedAt: TS1,
      note: null,
    });
    expect(exec.id).toBe('101');

    const time = TaskTimeLog.parse({
      id: UUID1,
      spaceId: UUID2,
      entityId: UUID3,
      instanceId: UUID1,
      eventEntityId: null,
      userId: UUID3,
      startedAt: TS1,
      endedAt: TS2,
      durationSeconds: 5400,
      note: 'Deep work',
      createdAt: TS2,
    });
    expect(time.durationSeconds).toBe(5400);

    expect(
      CreateTaskTimeLogBody.safeParse({
        startedAt: TS2,
        endedAt: TS1,
      }).success,
    ).toBe(false);
  });
});
