import { describe, expect, it } from 'vitest';
import {
  ArchiveBody,
  ArchiveContainerBody,
  ArchiveEntry,
  ArchivePage,
  ArchivePreview,
  ArchiveProjectResult,
  ArchiveQuery,
  RestoreBody,
  UnarchivedFolder,
  UnarchivedTask,
} from './index.js';

const id = '00000000-0000-4000-8000-000000000001';
const at = '2026-12-14T10:00:00.000Z';
const base = {
  id,
  spaceId: id,
  version: 2,
  createdAt: at,
  updatedAt: at,
  createdBy: id,
  updatedBy: id,
  archivedAt: at,
  archivedBy: id,
};

describe('archive bodies', () => {
  it('archive takes only baseVersion', () => {
    expect(ArchiveBody.parse({ baseVersion: 3 })).toEqual({ baseVersion: 3 });
    expect(ArchiveBody.safeParse({}).success).toBe(false);
    expect(ArchiveBody.safeParse({ baseVersion: 1, x: 1 }).success).toBe(false);
  });

  it('the container body defaults linkedItems to keep', () => {
    expect(ArchiveContainerBody.parse({ baseVersion: 1 })).toEqual({
      baseVersion: 1,
      linkedItems: 'keep',
    });
    for (const linkedItems of ['keep', 'archive', 'inbox']) {
      expect(ArchiveContainerBody.safeParse({ baseVersion: 1, linkedItems }).success).toBe(true);
    }
    expect(ArchiveContainerBody.safeParse({ baseVersion: 1, linkedItems: 'trash' }).success).toBe(
      false,
    );
  });

  it('restore takes an optional toInbox flag', () => {
    expect(RestoreBody.parse({})).toEqual({});
    expect(RestoreBody.parse({ toInbox: true })).toEqual({ toInbox: true });
    expect(RestoreBody.safeParse({ toInbox: 'yes' }).success).toBe(false);
    expect(RestoreBody.safeParse({ home: 'inbox' }).success).toBe(false);
  });
});

describe('archive answers', () => {
  it('preview counts', () => {
    expect(ArchivePreview.parse({ unique: 2, shared: 0 })).toEqual({ unique: 2, shared: 0 });
    expect(ArchivePreview.safeParse({ unique: -1, shared: 0 }).success).toBe(false);
  });

  it('container result: object, affected, shared', () => {
    const project = {
      ...base,
      title: 'P',
      description: '',
      deadline: null,
      status: 'active',
      completedAt: null,
      position: 'a0',
      column: 0,
      activityAt: '2027-01-01T00:00:00.000Z',
    };
    expect(ArchiveProjectResult.parse({ object: project, affected: 1, shared: 2 }).affected).toBe(
      1,
    );
    expect(ArchiveProjectResult.safeParse({ object: project, affected: 1 }).success).toBe(false);
  });

  it('unarchived items carry movedToInbox only as true', () => {
    const task = {
      ...base,
      archivedAt: null,
      archivedBy: null,
      home: 'inbox',
      folderId: null,
      title: 'T',
      description: '',
      status: 'todo',
      done: false,
      completedAt: null,
      completedBy: null,
      dueDate: null,
      assigneeId: null,
      priority: 0,
      position: 'a0',
      repeatRule: null,
      repeatStart: null,
      repeatMode: 'by_schedule',
      repeatCount: 0,
    };
    expect(UnarchivedTask.parse({ ...task, movedToInbox: true }).movedToInbox).toBe(true);
    expect(UnarchivedTask.parse(task).movedToInbox).toBeUndefined();
    expect(UnarchivedTask.safeParse({ ...task, movedToInbox: false }).success).toBe(false);
  });

  it('unarchived folders carry movedToRoot only as true', () => {
    const folder = { ...base, parentId: null, title: 'F', position: 'a0' };
    expect(UnarchivedFolder.parse({ ...folder, movedToRoot: true }).movedToRoot).toBe(true);
    expect(UnarchivedFolder.parse(folder).movedToRoot).toBeUndefined();
    expect(UnarchivedFolder.safeParse({ ...folder, movedToRoot: false }).success).toBe(false);
  });
});

describe('Archive list', () => {
  it('query: section, q, paging', () => {
    expect(ArchiveQuery.parse({})).toEqual({ limit: 100 });
    expect(ArchiveQuery.parse({ section: 'resources', q: ' x ', limit: '5' })).toEqual({
      section: 'resources',
      q: 'x',
      limit: 5,
    });
    expect(ArchiveQuery.safeParse({ section: 'trash' }).success).toBe(false);
    expect(ArchiveQuery.parse({ section: 'tasks' }).section).toBe('tasks');
    expect(ArchiveQuery.parse({ section: 'calendar' }).section).toBe('calendar');
    expect(ArchiveQuery.safeParse({ q: '' }).success).toBe(false);
    expect(ArchiveQuery.safeParse({ q: 'a\0b' }).success).toBe(false);
  });

  it('entries', () => {
    const e = { type: 'folder', id, title: 'F', archivedAt: at, archivedBy: null };
    expect(ArchiveEntry.parse(e)).toEqual(e);
    expect(ArchivePage.parse({ items: [e], nextCursor: null }).items).toHaveLength(1);
    expect(ArchiveEntry.safeParse({ ...e, type: 'space' }).success).toBe(false);
    expect(ArchiveEntry.safeParse({ ...e, archivedAt: null }).success).toBe(false);
  });
});
