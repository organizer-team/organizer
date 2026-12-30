import { describe, expect, it } from 'vitest';
import {
  CreateDocumentBody,
  CreateEventBody,
  CreateFolderBody,
  CreateProjectBody,
  CreateTaskBody,
  AreaListEntry,
  AreasQuery,
  InboxPage,
  MoveFolderBody,
  MoveItemBody,
  Project,
  ProjectListEntry,
  ProjectsQuery,
  ReorderBody,
  ResourceEntry,
  RestoredFolder,
  RestoredTask,
  UpdateFolderBody,
  UpdateProjectBody,
} from './index.js';

const id = '00000000-0000-4000-8000-000000000001';
const at = '2027-01-10T00:00:00.000Z';
const base = {
  id,
  spaceId: id,
  version: 1,
  createdAt: at,
  updatedAt: at,
  createdBy: id,
  updatedBy: id,
  archivedAt: null,
  archivedBy: null,
};

describe('Project', () => {
  it('has a date-only deadline string', () => {
    const p = {
      ...base,
      title: 'P',
      description: '',
      deadline: '2027-03-01',
      status: 'active',
      completedAt: null,
      position: 'a0',
      column: 0,
      activityAt: '2027-01-01T00:00:00.000Z',
    };
    expect(Project.parse(p)).toEqual(p);
    expect(Project.safeParse({ ...p, deadline: '2027-03-01T00:00:00Z' }).success).toBe(false);
  });

  it.each([
    [{ spaceId: id, title: 'P' }, true],
    [{ spaceId: id, title: 'P', deadline: '2027-02-28', areaIds: [id] }, true],
    [{ spaceId: id, title: 'P', deadline: '2027-02-30' }, false],
    [{ spaceId: id, title: '  ' }, false],
    [{ spaceId: id, title: 'P', areaIds: [id, id] }, false],
    [{ spaceId: id, title: 'P', status: 'completed' }, false],
  ])('CreateProjectBody %j → %s', (body, ok) => {
    expect(CreateProjectBody.safeParse(body).success).toBe(ok);
  });

  it('PATCH cannot change status or position', () => {
    expect(UpdateProjectBody.safeParse({ baseVersion: 1, deadline: null }).success).toBe(true);
    expect(UpdateProjectBody.safeParse({ baseVersion: 1, status: 'completed' }).success).toBe(
      false,
    );
    expect(UpdateProjectBody.safeParse({ baseVersion: 1, position: 'a1' }).success).toBe(false);
  });

  it('list status defaults to active', () => {
    expect(ProjectsQuery.parse({}).status).toBe('active');
    expect(ProjectsQuery.safeParse({ status: 'archived' }).success).toBe(false);
  });

  it('list sort, order and include (PA-17, PA-18)', () => {
    expect(ProjectsQuery.parse({})).toEqual({
      limit: 100,
      status: 'active',
      sort: 'manual',
      order: 'asc',
    });
    expect(AreasQuery.parse({})).toEqual({ limit: 100, sort: 'manual', order: 'asc' });
    for (const sort of ['manual', 'deadline', 'title', 'updated', 'created']) {
      expect(ProjectsQuery.parse({ sort, order: 'desc' }).sort).toBe(sort);
    }
    expect(
      AreasQuery.parse({ sort: 'updated', include: 'openTasks', tz: 'Europe/Amsterdam' }),
    ).toEqual({
      limit: 100,
      sort: 'updated',
      order: 'asc',
      include: 'openTasks',
      tz: 'Europe/Amsterdam',
    });
    // `today` is gone: an unknown key is ignored like any other (non-strict query)
    expect('today' in ProjectsQuery.parse({ today: '2027-01-01' })).toBe(false);
    for (const bad of [
      { sort: 'position' },
      { order: 'up' },
      { include: 'tasks' },
      { include: 'openTasks' },
      { include: 'openTasks', tz: 'Mars/Base' },
      { tz: 'Mars/Base' },
    ]) {
      expect([bad, ProjectsQuery.safeParse(bad).success]).toEqual([bad, false]);
      expect([bad, AreasQuery.safeParse(bad).success]).toEqual([bad, false]);
    }
    expect(AreasQuery.safeParse({ sort: 'deadline' }).success).toBe(false);
  });

  it('list entries: card fields are optional', () => {
    const project = {
      id,
      spaceId: id,
      version: 1,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
      createdBy: id,
      updatedBy: id,
      archivedAt: null,
      archivedBy: null,
      title: 'P',
      description: '',
      deadline: null,
      status: 'active',
      completedAt: null,
      position: 'a0',
      column: 0,
      activityAt: '2027-01-01T00:00:00.000Z',
    };
    expect(ProjectListEntry.safeParse(project).success).toBe(true);
    const card = {
      openTasks: [{ id, title: 'T', dueDate: '2027-01-01', overdue: true, isRoutine: false }],
      openTaskCount: 12,
      docCount: 0,
      upcomingEventCount: 1,
    };
    expect(
      ProjectListEntry.safeParse({ ...project, ...card, areas: [{ id, title: 'A' }] }).success,
    ).toBe(true);
    const area = Object.fromEntries(
      Object.entries(project).filter(([k]) => !['deadline', 'status', 'completedAt'].includes(k)),
    );
    expect(
      AreaListEntry.safeParse({
        ...area,
        ...card,
        projects: [{ id, title: 'P', deadline: null }],
      }).success,
    ).toBe(true);
    expect(ProjectListEntry.safeParse({ ...project, openTaskCount: -1 }).success).toBe(false);
    expect(
      ProjectListEntry.safeParse({
        ...project,
        openTasks: Array.from({ length: 11 }, () => card.openTasks[0]),
      }).success,
    ).toBe(false);
    expect(
      ProjectListEntry.safeParse({
        ...project,
        openTasks: [{ id, title: 'T', dueDate: null, overdue: false }],
      }).success,
    ).toBe(false);
  });
});

describe('folders', () => {
  it('create, PATCH (title only), move', () => {
    expect(CreateFolderBody.safeParse({ spaceId: id, title: 'F', parentId: null }).success).toBe(
      true,
    );
    expect(UpdateFolderBody.safeParse({ baseVersion: 1, parentId: id }).success).toBe(false);
    expect(MoveFolderBody.safeParse({ parentId: null }).success).toBe(true);
    expect(MoveFolderBody.safeParse({ home: 'inbox' }).success).toBe(false);
    expect(ReorderBody.safeParse({}).success).toBe(false);
    // card columns (0011): position and/or column 0|1
    expect(ReorderBody.safeParse({ position: 'a1' }).success).toBe(true);
    expect(ReorderBody.safeParse({ column: 1 }).success).toBe(true);
    expect(ReorderBody.safeParse({ column: 0, position: 'a1' }).success).toBe(true);
    expect(ReorderBody.safeParse({ column: 2 }).success).toBe(false);
    expect(ReorderBody.safeParse({ column: '1' }).success).toBe(false);
  });
});

describe('item placement', () => {
  // [body, document, task and event]: tasks and events take no folder and no Resources (0008)
  it.each([
    [{}, true, true],
    [{ home: 'resources' }, true, false],
    [{ folderId: id }, true, false],
    [{ home: 'resources', folderId: id }, true, false],
    [{ home: 'inbox', folderId: id }, false, false],
    [{ linkTo: [{ type: 'project', id }] }, true, true],
    [{ linkTo: [{ type: 'folder', id }] }, false, false],
    [{ home: 'resources', linkTo: [{ type: 'area', id }] }, true, false],
    [{ home: 'inbox', linkTo: [{ type: 'area', id }] }, false, false],
    [{ home: 'inbox', linkTo: [] }, true, true],
  ])('create body %j → document %s, task and event %s', (extra, docOk, itemOk) => {
    expect(CreateDocumentBody.safeParse({ spaceId: id, title: '', ...extra }).success).toBe(docOk);
    expect(CreateTaskBody.safeParse({ spaceId: id, title: 'T', ...extra }).success).toBe(itemOk);
    expect(
      CreateEventBody.safeParse({
        spaceId: id,
        title: 'E',
        timezone: 'UTC',
        startLocal: '2027-01-10T09:00',
        endLocal: '2027-01-10T10:00',
        ...extra,
      }).success,
    ).toBe(itemOk);
  });

  it('move body', () => {
    expect(MoveItemBody.safeParse({ home: 'inbox' }).success).toBe(true);
    expect(MoveItemBody.safeParse({ folderId: id, position: 'a0' }).success).toBe(true);
    expect(MoveItemBody.safeParse({ home: 'inbox', folderId: id }).success).toBe(false);
    expect(MoveItemBody.safeParse({ baseVersion: 1 }).success).toBe(false);
    expect(MoveItemBody.safeParse({ folderId: null }).success).toBe(false);
    expect(MoveItemBody.safeParse({ folderId: null, home: 'resources' }).success).toBe(true);
  });

  it('restore answers carry movedToInbox / movedToRoot only as true', () => {
    const f = { ...base, parentId: null, title: 'F', position: 'a0' };
    expect(RestoredFolder.parse({ ...f, movedToRoot: true })).toMatchObject({ movedToRoot: true });
    expect(RestoredFolder.parse(f)).not.toHaveProperty('movedToRoot');
    expect(RestoredFolder.safeParse({ ...f, movedToRoot: false }).success).toBe(false);
    const task = {
      ...base,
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
    expect(RestoredTask.parse({ ...task, movedToInbox: true })).toMatchObject({
      movedToInbox: true,
    });
  });
});

describe('lists', () => {
  const doc = {
    ...base,
    home: 'resources',
    folderId: null,
    title: 'D',
    description: '',
    position: 'a0',
  };
  it('resource entries: folder or typed item', () => {
    expect(
      ResourceEntry.parse({
        ...base,
        entry: 'folder',
        parentId: null,
        title: 'F',
        position: 'a0',
        folderCount: 3,
        itemCount: 8,
      }),
    ).toMatchObject({ entry: 'folder', folderCount: 3, itemCount: 8 });
    expect(
      ResourceEntry.safeParse({
        ...base,
        entry: 'folder',
        parentId: null,
        title: 'F',
        position: 'a0',
      }).success,
    ).toBe(false);
    expect(
      ResourceEntry.parse({ ...doc, entry: 'item', type: 'document', links: [] }),
    ).toMatchObject({
      entry: 'item',
      type: 'document',
      links: [],
    });
    // the server always sends an item's links
    expect(ResourceEntry.safeParse({ ...doc, entry: 'item', type: 'document' }).success).toBe(
      false,
    );
    expect(ResourceEntry.safeParse({ ...doc, entry: 'link', type: 'document' }).success).toBe(
      false,
    );
    expect(
      ResourceEntry.parse({
        entry: 'link',
        linkId: id,
        position: 'a1',
        item: { ...doc, type: 'document' },
      }),
    ).toMatchObject({ entry: 'link', linkId: id });
  });

  it('inbox items carry their type and links', () => {
    const link = { id, title: 'Trip', kind: 'project' };
    expect(
      InboxPage.parse({
        items: [{ ...doc, home: 'inbox', type: 'document', links: [link] }],
        nextCursor: null,
      }).items[0],
    ).toMatchObject({ type: 'document', links: [link] });
    expect(InboxPage.safeParse({ items: [doc], nextCursor: null }).success).toBe(false);
    expect(
      InboxPage.safeParse({
        items: [{ ...doc, home: 'inbox', type: 'document' }],
        nextCursor: null,
      }).success,
    ).toBe(false);
    expect(
      InboxPage.safeParse({
        items: [{ ...doc, home: 'inbox', type: 'document', links: [{ ...link, kind: 'folder' }] }],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });
});
