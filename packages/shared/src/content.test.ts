import { describe, expect, it } from 'vitest';
import {
  CreateEntityBody,
  EntityListQuery,
  IsoDate,
  LocalDateTime,
  MoveEntityBody,
  PatchEntityBody,
  RegistryEntity,
  ResolveItemsBody,
  Revision,
  TimeZone,
} from './content.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const TS = '2026-12-20T10:00:00Z';

describe('primitives', () => {
  it('validates IsoDate', () => {
    expect(IsoDate.safeParse('2026-02-28').success).toBe(true);
    expect(IsoDate.safeParse('2026-02-29').success).toBe(false);
    expect(IsoDate.safeParse('2024-02-29').success).toBe(true);
    expect(IsoDate.safeParse('2026-13-01').success).toBe(false);
  });

  it('validates LocalDateTime', () => {
    expect(LocalDateTime.safeParse('2026-12-20T09:30').success).toBe(true);
    expect(LocalDateTime.safeParse('2026-12-20T09:30:00').success).toBe(true);
    expect(LocalDateTime.safeParse('2026-12-20T09:30:00Z').success).toBe(false);
  });

  it('validates TimeZone', () => {
    expect(TimeZone.safeParse('UTC').success).toBe(true);
    expect(TimeZone.safeParse('Europe/Berlin').success).toBe(true);
    expect(TimeZone.safeParse('Not/A_Zone').success).toBe(false);
  });
});

describe('RegistryEntity', () => {
  it('parses a full entity with task, event, and project blocks', () => {
    const parsed = RegistryEntity.parse({
      id: UUID1,
      spaceId: UUID2,
      parentId: null,
      paraRole: 'project',
      title: 'Launch v2',
      description: 'Unified registry launch',
      position: 'a0',
      column: 0,
      homeChangedAt: TS,
      activityAt: TS,
      hasDoc: true,
      contentText: 'Hello world',
      contentUpdatedAt: TS,
      isTask: true,
      task: {
        defaultAssigneeIds: [UUID3],
        repeatRule: 'FREQ=WEEKLY;BYDAY=MO',
        repeatStart: '2026-12-21',
        repeatMode: 'by_schedule',
      },
      event: {
        calendarId: UUID3,
        allDay: false,
        startLocal: '2026-12-21T09:00',
        endLocal: '2026-12-21T10:00',
        startDate: null,
        endDate: null,
        timezone: 'Europe/Berlin',
        rrule: null,
        exceptions: {},
        location: 'Room A',
        startAt: TS,
        endAt: TS,
        recurrenceEndAt: null,
      },
      project: {
        projectStatus: 'active',
        deadline: '2027-01-15',
      },
      version: 3,
      createdAt: TS,
      createdBy: UUID3,
      updatedAt: TS,
      updatedBy: UUID3,
      archivedAt: null,
      archivedBy: null,
      deletedAt: null,
      deletedBy: null,
    });
    expect(parsed.paraRole).toBe('project');
    expect(parsed.task?.repeatMode).toBe('by_schedule');
    expect(parsed.event?.calendarId).toBe(UUID3);
    expect(parsed.project?.projectStatus).toBe('active');
  });

  it('validates CreateEntityBody, PatchEntityBody, MoveEntityBody', () => {
    expect(
      CreateEntityBody.parse({
        title: '  New task  ',
        paraRole: 'inbox',
        isTask: true,
        dueDate: '2026-12-25',
      }).title,
    ).toBe('New task');

    expect(
      PatchEntityBody.parse({
        baseVersion: 2,
        title: 'Renamed',
        event: null,
      }).event,
    ).toBeNull();

    expect(
      MoveEntityBody.parse({
        baseVersion: 2,
        parentId: UUID1,
        paraRole: 'area',
        column: 1,
      }).column,
    ).toBe(1);
  });

  it('parses EntityListQuery boolean flags', () => {
    const q = EntityListQuery.parse({
      parentId: 'root',
      paraRole: 'project',
      isTask: 'true',
      hasDoc: 'false',
      limit: '50',
    });
    expect(q.parentId).toBe('root');
    expect(q.isTask).toBe(true);
    expect(q.hasDoc).toBe(false);
    expect(q.limit).toBe(50);
  });

  it('parses Revision and ResolveItemsBody', () => {
    const rev = Revision.parse({
      id: '42',
      spaceId: UUID2,
      entityType: 'registry',
      entityId: UUID1,
      version: 2,
      op: 'update',
      source: 'user',
      changedFields: ['title'],
      snapshot: { title: 'Updated' },
      authorIds: [UUID3],
      contributorIds: [],
      createdBy: UUID3,
      createdAt: TS,
      restoredFrom: null,
      undidVersion: null,
    });
    expect(rev.entityType).toBe('registry');
    expect(ResolveItemsBody.parse({ ids: [UUID1] }).ids).toHaveLength(1);
  });
});
