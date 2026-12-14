import { describe, expect, it } from 'vitest';
import {
  CreateDocumentBody,
  CreateEventBody,
  CreateTaskBody,
  DocumentMeta,
  EventsQuery,
  ListQuery,
  TasksQuery,
  UpdateTaskBody,
} from './content.js';

const space = '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f';

describe('content request schemas', () => {
  it('ListQuery: limit defaults to 100, 1..100', () => {
    expect(ListQuery.parse({})).toEqual({ limit: 100 });
    expect(ListQuery.parse({ limit: '5' }).limit).toBe(5);
    for (const limit of ['0', '101', 'x', '1.5']) {
      expect(ListQuery.safeParse({ limit }).success).toBe(false);
    }
  });

  it('TasksQuery: done is true|false, due filters are timestamps', () => {
    expect(TasksQuery.safeParse({ done: 'true', dueBefore: '2027-01-01T00:00:00Z' }).success).toBe(
      true,
    );
    expect(TasksQuery.safeParse({ done: 'yes' }).success).toBe(false);
    expect(TasksQuery.safeParse({ dueAfter: 'tomorrow' }).success).toBe(false);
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

  it('CreateEventBody: endsAt >= startsAt, valid time zone', () => {
    const base = { spaceId: space, title: 'e', startsAt: '2027-01-01T10:00:00Z' };
    expect(CreateEventBody.safeParse({ ...base, endsAt: '2027-01-01T10:00:00Z' }).success).toBe(
      true,
    );
    expect(CreateEventBody.safeParse({ ...base, endsAt: '2027-01-01T09:00:00Z' }).success).toBe(
      false,
    );
    expect(
      CreateEventBody.safeParse({ ...base, endsAt: base.startsAt, timezone: 'Mars/Base' }).success,
    ).toBe(false);
    expect(
      CreateEventBody.safeParse({ ...base, endsAt: base.startsAt, timezone: 'Europe/Berlin' })
        .success,
    ).toBe(true);
  });
});
