import { describe, expect, it } from 'vitest';
import {
  AreaTrashPreview,
  DeleteSpaceForeverBody,
  DocumentTrashPreview,
  EmptyTrashResult,
  ParentTrashedResponse,
  ProjectTrashPreview,
  TrashPage,
  TrashQuery,
} from './trash.js';

const id = '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d';
const id2 = '1c8f8a4f-9d2b-4b68-8e7f-3a1d7b2c3d4e';
const ts = '2026-12-14T10:00:00.000Z';
const base = {
  id,
  spaceId: id2,
  version: 2,
  createdAt: ts,
  updatedAt: ts,
  createdBy: id,
  updatedBy: id,
  archivedAt: null,
  archivedBy: null,
};
const trashInfo = { deletedAt: ts, deletedBy: id, purgeAt: ts };

describe('trash list', () => {
  it('TrashQuery: section, q, paging', () => {
    expect(TrashQuery.parse({ section: 'inbox', q: ' a ' })).toMatchObject({
      section: 'inbox',
      q: 'a',
      limit: 100,
    });
    expect(TrashQuery.safeParse({ section: 'archive' }).success).toBe(false);
    expect(TrashQuery.parse({ section: 'tasks' }).section).toBe('tasks');
    expect(TrashQuery.parse({ section: 'calendar' }).section).toBe('calendar');
    expect(TrashQuery.safeParse({ q: '' }).success).toBe(false);
    expect(TrashQuery.safeParse({ q: 'a\0b' }).success).toBe(false);
  });

  it('TrashPage: purgeAt required, itemsInside optional', () => {
    const entry = { type: 'folder', id, title: 'F', ...trashInfo, itemsInside: 3 };
    expect(TrashPage.parse({ items: [entry], nextCursor: null }).items[0]).toEqual(entry);
    const noPurge = { ...entry, purgeAt: undefined };
    expect(TrashPage.safeParse({ items: [noPurge], nextCursor: null }).success).toBe(false);
    expect(
      TrashPage.safeParse({ items: [{ ...entry, itemsInside: -1 }], nextCursor: null }).success,
    ).toBe(false);
    expect(
      TrashPage.safeParse({ items: [{ ...entry, type: 'space' }], nextCursor: null }).success,
    ).toBe(false);
  });
});

describe('trash previews', () => {
  const link = { linkId: id, position: 'a0', id: id2, title: 'X', archived: false };
  it('project and area previews carry their links; documents their content', () => {
    const project = {
      ...base,
      ...trashInfo,
      title: 'P',
      description: '',
      deadline: null,
      status: 'active',
      completedAt: null,
      position: 'a0',
      column: 0,
      activityAt: '2027-01-01T00:00:00.000Z',
      links: { areas: [{ ...link, type: 'area' }], items: [{ ...link, type: 'task' }] },
    };
    expect(ProjectTrashPreview.parse(project).links.items).toHaveLength(1);
    expect(ProjectTrashPreview.safeParse({ ...project, links: undefined }).success).toBe(false);
    expect(
      AreaTrashPreview.safeParse({
        ...base,
        ...trashInfo,
        title: 'A',
        description: '',
        position: 'a0',
        links: { projects: [{ ...link, type: 'project' }], items: [] },
      }).success,
    ).toBe(false); // a linked project needs its status
    const doc = {
      ...base,
      ...trashInfo,
      home: 'inbox',
      folderId: null,
      title: 'D',
      description: '',
      position: 'a0',
      content: [{ type: 'paragraph' }],
    };
    expect(DocumentTrashPreview.parse(doc).content).toEqual([{ type: 'paragraph' }]);
    expect(DocumentTrashPreview.safeParse({ ...doc, deletedAt: null }).success).toBe(false);
  });
});

describe('delete forever', () => {
  it('EmptyTrashResult', () => {
    const r = { deleted: 2, skipped: [{ type: 'task', id, title: 'T' }] };
    expect(EmptyTrashResult.parse(r)).toEqual(r);
    expect(EmptyTrashResult.safeParse({ deleted: -1, skipped: [] }).success).toBe(false);
  });

  it('DeleteSpaceForeverBody: confirmName kept exactly, nothing else', () => {
    expect(DeleteSpaceForeverBody.parse({ confirmName: ' Team ' })).toEqual({
      confirmName: ' Team ',
    });
    expect(DeleteSpaceForeverBody.safeParse({}).success).toBe(false);
    expect(DeleteSpaceForeverBody.safeParse({ confirmName: 'x', extra: 1 }).success).toBe(false);
  });

  it('ParentTrashedResponse: the topmost trashed folder, optional', () => {
    expect(
      ParentTrashedResponse.parse({ error: 'parent_trashed', folderId: id, folderTitle: 'F' }),
    ).toEqual({ error: 'parent_trashed', folderId: id, folderTitle: 'F' });
    expect(ParentTrashedResponse.parse({ error: 'parent_trashed' })).toEqual({
      error: 'parent_trashed',
    });
    expect(ParentTrashedResponse.safeParse({ error: 'conflict' }).success).toBe(false);
  });
});
