import { describe, expect, it } from 'vitest';
import {
  CloseTaskPeriodBody,
  CompleteTaskBody,
  CreateTaskLogTimeBody,
  LogEventTimeBody,
  StopTaskTimerBody,
  StreamMessage,
  TaskLogEntry,
  TaskLogListQuery,
  TaskLogListResponse,
  UndoTaskLogBody,
  UpdateTaskLogBody,
} from './index.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

describe('task-log schemas', () => {
  it('parses a valid CreateTaskLogTimeBody and rejects endedAt <= startedAt', () => {
    const parsed = CreateTaskLogTimeBody.parse({
      startedAt: '2027-01-01T10:00:00Z',
      endedAt: '2027-01-01T10:30:00Z',
      note: 'Deep work',
      completionId: UUID_1,
    });
    expect(parsed.note).toBe('Deep work');
    expect(() =>
      CreateTaskLogTimeBody.parse({
        startedAt: '2027-01-01T10:30:00Z',
        endedAt: '2027-01-01T10:30:00Z',
      }),
    ).toThrow();
    expect(() =>
      CreateTaskLogTimeBody.parse({
        startedAt: '2027-01-01T11:00:00Z',
        endedAt: '2027-01-01T10:30:00Z',
      }),
    ).toThrow();
  });

  it('validates UpdateTaskLogBody interval when both endpoints are given', () => {
    expect(UpdateTaskLogBody.parse({ note: 'Updated' }).note).toBe('Updated');
    expect(() =>
      UpdateTaskLogBody.parse({
        startedAt: '2027-01-01T11:00:00Z',
        endedAt: '2027-01-01T10:00:00Z',
      }),
    ).toThrow();
  });

  it('parses TaskLogEntry and TaskLogListResponse', () => {
    const entry = TaskLogEntry.parse({
      id: UUID_1,
      spaceId: UUID_2,
      taskId: UUID_3,
      kind: 'time',
      userId: UUID_4,
      occurredAt: '2027-01-01T10:00:00Z',
      source: 'manual',
      startedAt: '2027-01-01T10:00:00Z',
      endedAt: '2027-01-01T10:30:00Z',
      durationSeconds: 1800,
      eventId: null,
      completionId: null,
      fromStatus: null,
      toStatus: null,
      dueDate: null,
      nextDueDate: null,
      taskVersion: null,
      voidedAt: null,
      voidedBy: null,
      note: '',
      createdAt: '2027-01-01T10:30:00Z',
      updatedAt: '2027-01-01T10:30:00Z',
    });
    const list = TaskLogListResponse.parse({
      entries: [entry],
      nextCursor: null,
      stats: {
        completions: 1,
        lastCompletedAt: '2027-01-01T10:30:00Z',
        totalSeconds: 1800,
        unlinkedSeconds: 1800,
      },
    });
    expect(list.entries).toHaveLength(1);
    expect(list.stats.totalSeconds).toBe(1800);
  });

  it('parses action bodies and list query', () => {
    expect(StopTaskTimerBody.parse({}).endedAt).toBeUndefined();
    expect(LogEventTimeBody.parse({ taskId: UUID_1 }).taskId).toBe(UUID_1);
    expect(CompleteTaskBody.parse({ baseVersion: 1 }).baseVersion).toBe(1);
    expect(CloseTaskPeriodBody.parse({ baseVersion: 2, nextDue: '2027-01-08' }).nextDue).toBe(
      '2027-01-08',
    );
    expect(UndoTaskLogBody.parse({}).baseVersion).toBeUndefined();
    expect(TaskLogListQuery.parse({ kinds: 'time,completion' }).kinds).toEqual([
      'time',
      'completion',
    ]);
  });

  it('parses task_log StreamMessage variants', () => {
    const msg = StreamMessage.parse({
      type: 'task_log.created',
      spaceId: UUID_1,
      taskId: UUID_2,
      entryId: UUID_3,
    });
    expect(msg.type).toBe('task_log.created');
  });
});
