import { describe, expect, it } from 'vitest';
import {
  CreateDocumentBody,
  CreateEventBody,
  CreateTaskBody,
  DocumentMeta,
  EventsQuery,
  ListQuery,
  TaskListEntry,
  TasksListQuery,
  TasksListResponse,
  UpdateEventBody,
  UpdateTaskBody,
} from './content.js';
import { FormerMembersResponse, MembersQuery, NotAMemberResponse } from './api.js';

const space = '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f';

describe('content request schemas', () => {
  it('ListQuery: limit defaults to 100, 1..100', () => {
    expect(ListQuery.parse({})).toEqual({ limit: 100 });
    expect(ListQuery.parse({ limit: '5' }).limit).toBe(5);
    for (const limit of ['0', '101', 'x', '1.5']) {
      expect(ListQuery.safeParse({ limit }).success).toBe(false);
    }
  });

  it('TasksListQuery: defaults, comma lists, dates, flags', () => {
    expect(TasksListQuery.parse({})).toEqual({ limit: 100, sort: 'due', order: 'asc' });
    expect(
      TasksListQuery.parse({
        status: 'todo,done',
        assignee: `me,none,former,${space}`,
        dueBefore: '2027-01-31',
        dueAfter: '2027-01-01',
        includeDone: 'true',
        sort: 'title',
        order: 'desc',
      }),
    ).toMatchObject({
      status: ['todo', 'done'],
      assignee: ['me', 'none', 'former', space],
      includeDone: true,
      sort: 'title',
      order: 'desc',
    });
    expect(TasksListQuery.parse({ folderId: space, subfolders: 'true' }).subfolders).toBe(true);
    expect(TasksListQuery.parse({ noDue: 'true' }).noDue).toBe(true);
    for (const bad of [
      { status: 'cancelled' },
      { status: 'todo,' },
      { status: '' },
      { assignee: 'someone' },
      { dueBefore: '2027-01-01T00:00:00Z' },
      { dueAfter: '2027-02-30' },
      { noDue: 'yes' },
      { includeDone: '1' },
      { sort: 'position' },
      { order: 'up' },
      { projectId: space, areaId: space },
      { projectId: space, folderId: space },
      { areaId: space, folderId: space },
      { subfolders: 'true' },
      { noDue: 'true', dueBefore: '2027-01-01' },
      { noDue: 'true', dueAfter: '2027-01-01' },
      { projectId: 'x' },
    ]) {
      expect([bad, TasksListQuery.safeParse(bad).success]).toEqual([bad, false]);
    }
    expect(TasksListQuery.safeParse({ noDue: 'false', dueBefore: '2027-01-01' }).success).toBe(
      true,
    );
  });

  it('TaskListEntry and TasksListResponse', () => {
    const entry = {
      id: space,
      title: 'T',
      status: 'in_progress',
      done: false,
      dueDate: '2027-01-31',
      home: 'resources',
      folderId: space,
      homePath: [{ id: space, title: 'F' }],
      assignee: { id: space, name: 'Ann', former: true },
      repeatRule: 'FREQ=DAILY',
      repeatMode: 'ask',
      version: 1,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };
    expect(TaskListEntry.parse(entry)).toEqual(entry);
    expect(TaskListEntry.safeParse({ ...entry, assignee: null, dueDate: null }).success).toBe(true);
    expect(TaskListEntry.safeParse({ ...entry, dueDate: '2027-01-31T00:00:00Z' }).success).toBe(
      false,
    );
    expect(TaskListEntry.safeParse({ ...entry, status: 'cancelled' }).success).toBe(false);
    expect(TasksListResponse.parse({ items: [entry], nextCursor: null }).items).toHaveLength(1);
  });

  it('members: former members query and response; not_a_member', () => {
    expect(MembersQuery.parse({})).toEqual({});
    expect(MembersQuery.parse({ former: 'true' })).toEqual({ former: true });
    expect(MembersQuery.parse({ former: 'false' })).toEqual({ former: false });
    expect(MembersQuery.safeParse({ former: 'yes' }).success).toBe(false);
    const m = { userId: space, name: 'Ann', email: 'a@x', leftAt: '2027-01-01T00:00:00.000Z' };
    expect(FormerMembersResponse.parse({ members: [m] }).members[0]).toEqual(m);
    expect(FormerMembersResponse.safeParse({ members: [{ ...m, leftAt: null }] }).success).toBe(
      false,
    );
    expect(NotAMemberResponse.parse({ error: 'not_a_member' })).toEqual({ error: 'not_a_member' });
  });

  it('EventsQuery: from and to required, to > from, at most a year', () => {
    const ok = { from: '2027-01-01T00:00:00Z', to: '2027-12-31T00:00:00Z' };
    expect(EventsQuery.safeParse(ok).success).toBe(true);
    expect(EventsQuery.safeParse({ from: ok.from }).success).toBe(false);
    expect(EventsQuery.safeParse({ from: ok.to, to: ok.from }).success).toBe(false);
    expect(EventsQuery.safeParse({ from: ok.from, to: ok.from }).success).toBe(false);
    expect(EventsQuery.safeParse({ from: ok.from, to: '2028-01-03T00:00:00Z' }).success).toBe(
      false,
    );
  });

  it('task bodies: dueDate (date or null), status, plain description, assigneeId', () => {
    const ok = {
      spaceId: space,
      title: 'x',
      dueDate: '2027-01-31',
      status: 'in_progress',
      description: 'd'.repeat(10000),
      assigneeId: space,
    };
    expect(CreateTaskBody.safeParse(ok).success).toBe(true);
    expect(CreateTaskBody.safeParse({ ...ok, dueDate: null, assigneeId: null }).success).toBe(true);
    for (const bad of [
      { dueAt: '2027-01-31T00:00:00Z' },
      { dueDate: '2027-01-31T00:00:00Z' },
      { status: 'cancelled' },
      { description: 'd'.repeat(10001) },
      { description: [] },
      { assigneeId: 'me' },
    ]) {
      expect([bad, CreateTaskBody.safeParse({ ...ok, ...bad }).success]).toEqual([bad, false]);
      expect([bad, UpdateTaskBody.safeParse({ baseVersion: 1, ...bad }).success]).toEqual([
        bad,
        false,
      ]);
    }
    expect(
      UpdateTaskBody.safeParse({ baseVersion: 1, dueDate: null, assigneeId: null }).success,
    ).toBe(true);
  });

  it('CreateTaskBody: trimmed non-empty title, no unknown keys', () => {
    expect(CreateTaskBody.parse({ spaceId: space, title: ' x ' }).title).toBe('x');
    expect(CreateTaskBody.safeParse({ spaceId: space, title: '  ' }).success).toBe(false);
    expect(CreateTaskBody.safeParse({ spaceId: space, title: 'x', done: true }).success).toBe(
      false,
    );
    expect(CreateTaskBody.safeParse({ spaceId: space, title: 'x', priority: 4 }).success).toBe(
      false,
    );
  });

  it('create and update bodies take no areaId (items are created in the Inbox)', () => {
    expect(CreateTaskBody.safeParse({ spaceId: space, title: 'x', areaId: space }).success).toBe(
      false,
    );
    expect(CreateDocumentBody.safeParse({ spaceId: space, title: '', areaId: space }).success).toBe(
      false,
    );
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, areaId: space }).success).toBe(false);
  });

  it('DocumentMeta: an item has a home (inbox or resources) and a nullable folderId', () => {
    const ts = '2027-01-10T00:00:00.000Z';
    const doc = {
      id: space,
      spaceId: space,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
      createdBy: null,
      updatedBy: null,
      archivedAt: null,
      archivedBy: null,
      home: 'inbox',
      folderId: null,
      title: '',
      position: 'a0',
    };
    expect(DocumentMeta.parse(doc)).toEqual(doc);
    expect(DocumentMeta.safeParse({ ...doc, home: 'resources', folderId: space }).success).toBe(
      true,
    );
    expect(DocumentMeta.safeParse({ ...doc, home: 'area' }).success).toBe(false);
    expect(DocumentMeta.safeParse({ ...doc, folderId: undefined }).success).toBe(false);
  });

  it('UpdateTaskBody: baseVersion is required and positive', () => {
    expect(UpdateTaskBody.safeParse({ title: 'x' }).success).toBe(false);
    expect(UpdateTaskBody.safeParse({ baseVersion: 0, title: 'x' }).success).toBe(false);
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, status: 'done' }).success).toBe(true);
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, status: 'finished' }).success).toBe(false);
    // position, home and folder change only through …/move
    expect(UpdateTaskBody.safeParse({ baseVersion: 1, position: 'a1' }).success).toBe(false);
  });

  it('CreateEventBody: timed or all-day fields, end not before start, a known zone (required)', () => {
    const base = { spaceId: space, title: 'e', timezone: 'Europe/Berlin' };
    const ok = (b: object) => CreateEventBody.safeParse({ ...base, ...b }).success;
    expect(ok({ startLocal: '2027-01-01T10:00', endLocal: '2027-01-01T10:00' })).toBe(true);
    expect(ok({ startLocal: '2027-01-01T10:00', endLocal: '2027-01-01T09:59' })).toBe(false);
    expect(ok({ startLocal: '2027-01-01T10:00' })).toBe(false);
    expect(ok({ startLocal: '2027-01-01T24:00', endLocal: '2027-01-02T01:00' })).toBe(false);
    expect(ok({ startLocal: '2027-02-30T10:00', endLocal: '2027-02-30T11:00' })).toBe(false);
    expect(ok({ startLocal: '2027-01-01T10:00:00', endLocal: '2027-01-01T11:00:00' })).toBe(false);
    expect(ok({ allDay: true, startDate: '2027-01-01', endDate: '2027-01-03' })).toBe(true);
    expect(ok({ allDay: true, startDate: '2027-01-03', endDate: '2027-01-01' })).toBe(false);
    expect(ok({ startDate: '2027-01-01', endDate: '2027-01-03' })).toBe(false);
    expect(
      ok({
        allDay: true,
        startDate: '2027-01-01',
        endDate: '2027-01-01',
        startLocal: '2027-01-01T10:00',
      }),
    ).toBe(false);
    const timed = { startLocal: '2027-01-01T10:00', endLocal: '2027-01-01T11:00' };
    expect(ok({ ...timed, timezone: 'Mars/Base' })).toBe(false);
    expect(CreateEventBody.safeParse({ spaceId: space, title: 'e', ...timed }).success).toBe(false);
    // the instants are read only; the old names are rejected
    expect(ok({ ...timed, startsAt: '2027-01-01T10:00:00Z' })).toBe(false);
    expect(ok({ ...timed, endsAt: '2027-01-01T10:00:00Z' })).toBe(false);
    expect(ok({ ...timed, rrule: 'FREQ=WEEKLY;UNTIL=20270301T100000' })).toBe(true);
    expect(ok({ ...timed, rrule: 'FREQ=HOURLY' })).toBe(false);
    expect(ok({ ...timed, description: 'x'.repeat(10000) })).toBe(true);
    expect(ok({ ...timed, description: 'x'.repeat(10001) })).toBe(false);
    expect(ok({ ...timed, description: [] })).toBe(false);
  });

  it('UpdateEventBody: the old instant names are rejected', () => {
    expect(
      UpdateEventBody.safeParse({ baseVersion: 1, startLocal: '2027-01-01T10:00' }).success,
    ).toBe(true);
    expect(
      UpdateEventBody.safeParse({ baseVersion: 1, startsAt: '2027-01-01T10:00:00Z' }).success,
    ).toBe(false);
    expect(UpdateEventBody.safeParse({ baseVersion: 1, rrule: null }).success).toBe(true);
  });
});
