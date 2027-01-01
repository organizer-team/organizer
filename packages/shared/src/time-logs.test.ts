import { describe, expect, it } from 'vitest';
import {
  CreateTaskTimeLogBody,
  EventTimeLogResponse,
  LinkEventTimeLogBody,
  TaskTimeLog,
  TaskTimeLogsResponse,
  UpdateTaskTimeLogBody,
} from './time-logs.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

describe('time-logs schemas', () => {
  it('parses a valid CreateTaskTimeLogBody', () => {
    const parsed = CreateTaskTimeLogBody.parse({
      startedAt: '2026-12-30T09:00:00Z',
      endedAt: '2026-12-30T10:30:00Z',
      durationSeconds: 5400,
      eventId: UUID_1,
      note: 'Focused work',
    });
    expect(parsed.durationSeconds).toBe(5400);
    expect(parsed.eventId).toBe(UUID_1);
  });

  it('rejects CreateTaskTimeLogBody when endedAt <= startedAt', () => {
    expect(() =>
      CreateTaskTimeLogBody.parse({
        startedAt: '2026-12-30T10:00:00Z',
        endedAt: '2026-12-30T10:00:00Z',
      }),
    ).toThrow();
    expect(() =>
      CreateTaskTimeLogBody.parse({
        startedAt: '2026-12-30T11:00:00Z',
        endedAt: '2026-12-30T10:00:00Z',
      }),
    ).toThrow();
  });

  it('rejects non-positive durationSeconds and overlong note', () => {
    expect(() =>
      CreateTaskTimeLogBody.parse({
        startedAt: '2026-12-30T09:00:00Z',
        endedAt: '2026-12-30T10:00:00Z',
        durationSeconds: 0,
      }),
    ).toThrow();
    expect(() =>
      CreateTaskTimeLogBody.parse({
        startedAt: '2026-12-30T09:00:00Z',
        endedAt: '2026-12-30T10:00:00Z',
        note: 'x'.repeat(2001),
      }),
    ).toThrow();
  });

  it('validates UpdateTaskTimeLogBody interval when both endpoints are given', () => {
    expect(
      UpdateTaskTimeLogBody.parse({
        note: 'Updated note',
      }),
    ).toEqual({ note: 'Updated note' });

    expect(() =>
      UpdateTaskTimeLogBody.parse({
        startedAt: '2026-12-30T10:00:00Z',
        endedAt: '2026-12-30T09:00:00Z',
      }),
    ).toThrow();
  });

  it('parses TaskTimeLog, TaskTimeLogsResponse, EventTimeLogResponse, and LinkEventTimeLogBody', () => {
    const log = TaskTimeLog.parse({
      id: UUID_1,
      spaceId: UUID_2,
      taskId: UUID_3,
      startedAt: '2026-12-30T09:00:00.000Z',
      endedAt: '2026-12-30T10:00:00.000Z',
      durationSeconds: 3600,
      eventId: UUID_4,
      eventTitle: 'Design review',
      completionId: null,
      taskTitle: 'Ship Stage 8',
      note: '',
      createdBy: UUID_1,
      createdAt: '2026-12-30T10:00:00.000Z',
      updatedBy: UUID_1,
      updatedAt: '2026-12-30T10:00:00.000Z',
    });

    const listRes = TaskTimeLogsResponse.parse({
      logs: [log],
      totalDurationSeconds: 3600,
    });
    expect(listRes.totalDurationSeconds).toBe(3600);

    const eventRes = EventTimeLogResponse.parse({ log });
    expect(eventRes.log?.taskTitle).toBe('Ship Stage 8');

    const emptyEventRes = EventTimeLogResponse.parse({ log: null });
    expect(emptyEventRes.log).toBeNull();

    const linkBody = LinkEventTimeLogBody.parse({ taskId: UUID_3, note: 'From calendar' });
    expect(linkBody.taskId).toBe(UUID_3);
  });
});
