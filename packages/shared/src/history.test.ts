import { describe, expect, it } from 'vitest';
import { TrashedSpacesResponse } from './api.js';
import {
  DocumentRevision,
  RestoreRevisionBody,
  RevisionDetail,
  RevisionParams,
  RevisionsPage,
  RevisionSummary,
  RevisionVersion,
  ItemRevision,
  TaskRevision,
} from './content.js';

const id = '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f';
const ts = '2027-01-10T00:00:00.000Z';
const summary = {
  version: 2,
  authorIds: [id],
  changedFields: ['title'],
  createdAt: ts,
  kind: 'edit',
  entityKind: 'task',
};
const base = {
  id,
  spaceId: id,
  version: 2,
  createdAt: ts,
  updatedAt: ts,
  createdBy: id,
  updatedBy: null,
  archivedAt: null,
  archivedBy: null,
};
const task = {
  ...base,
  home: 'resources',
  folderId: id,
  title: 'T',
  description: '',
  status: 'done',
  done: true,
  completedAt: ts,
  completedBy: null,
  dueDate: null,
  assigneeId: null,
  priority: 1,
  position: 'a0',
  repeatRule: null,
  repeatStart: null,
  repeatMode: 'by_schedule',
  repeatCount: 0,
  completionsCount: 0,
  lastCompletedAt: null,
};

describe('history schemas', () => {
  it('RevisionVersion: positive integers only', () => {
    expect(RevisionVersion.parse('1')).toBe(1);
    expect(RevisionVersion.parse('2147483647')).toBe(2147483647);
    for (const v of ['0', '-1', 'abc', '1.5', '', '01', '+1', '2147483648', '1e3']) {
      expect([v, RevisionVersion.safeParse(v).success]).toEqual([v, false]);
    }
    expect(RevisionParams.parse({ id, version: '3' })).toEqual({ id, version: 3 });
    expect(RevisionParams.safeParse({ id: 'x', version: '3' }).success).toBe(false);
  });

  it('RevisionSummary and RevisionsPage', () => {
    expect(RevisionSummary.parse(summary)).toEqual(summary);
    for (const kind of ['edit', 'restore', 'checkpoint']) {
      expect(RevisionSummary.safeParse({ ...summary, kind }).success).toBe(true);
    }
    expect(RevisionSummary.safeParse({ ...summary, kind: 'create' }).success).toBe(false);
    expect(RevisionSummary.safeParse({ ...summary, version: 0 }).success).toBe(false);
    expect(RevisionSummary.safeParse({ ...summary, authorIds: ['x'] }).success).toBe(false);
    expect(RevisionsPage.parse({ items: [summary], nextCursor: null }).items).toHaveLength(1);
    expect(RevisionsPage.safeParse({ items: [summary] }).success).toBe(false);
    for (const entityKind of ['inbox', 'document', 'event', 'project', 'area', 'folder']) {
      expect(RevisionSummary.safeParse({ ...summary, entityKind }).success).toBe(true);
    }
    expect(RevisionSummary.safeParse({ ...summary, entityKind: 'space' }).success).toBe(false);
    expect(RevisionSummary.safeParse({ ...summary, entityKind: undefined }).success).toBe(false);
  });

  it('ItemRevision: the snapshot in the shape of its entityKind', () => {
    expect(ItemRevision.parse({ ...summary, snapshot: task }).snapshot).toEqual(task);
    const doc = {
      ...base,
      home: 'inbox',
      folderId: null,
      title: '',
      description: '',
      position: 'a0',
    };
    expect(
      ItemRevision.parse({ ...summary, entityKind: 'document', snapshot: doc }).snapshot,
    ).toEqual(doc);
    expect(ItemRevision.safeParse({ ...summary, snapshot: doc }).success).toBe(false);
    expect(
      ItemRevision.safeParse({ ...summary, entityKind: 'project', snapshot: doc }).success,
    ).toBe(false);
  });

  it('RevisionDetail keeps the whole snapshot of its kind', () => {
    expect(TaskRevision.parse({ ...summary, snapshot: task })).toEqual({
      ...summary,
      snapshot: task,
    });
    expect(RevisionDetail.parse({ ...summary, snapshot: task }).snapshot).toEqual(task);
    const doc = {
      ...base,
      home: 'inbox',
      folderId: null,
      title: '',
      description: '',
      position: 'a0',
    };
    expect(DocumentRevision.parse({ ...summary, snapshot: doc }).snapshot).toEqual(doc);
    expect(RevisionDetail.parse({ ...summary, snapshot: doc }).snapshot).toEqual(doc);
    expect(
      DocumentRevision.safeParse({ ...summary, snapshot: { ...doc, home: 'area' } }).success,
    ).toBe(false);
    expect(RevisionDetail.safeParse(summary).success).toBe(false);
  });

  it('RestoreRevisionBody: baseVersion required, nothing else', () => {
    expect(RestoreRevisionBody.parse({ baseVersion: 3 })).toEqual({ baseVersion: 3 });
    expect(RestoreRevisionBody.safeParse({}).success).toBe(false);
    expect(RestoreRevisionBody.safeParse({ baseVersion: 0 }).success).toBe(false);
    expect(RestoreRevisionBody.safeParse({ baseVersion: 1, title: 'x' }).success).toBe(false);
  });

  it('TrashedSpacesResponse', () => {
    const s = { id, name: 'Team', deletedAt: ts, deletedBy: id, purgeAt: ts };
    expect(TrashedSpacesResponse.parse({ spaces: [s] })).toEqual({ spaces: [s] });
    // purgeAt is required (TR-04)
    const noPurge = { ...s, purgeAt: undefined };
    expect(TrashedSpacesResponse.safeParse({ spaces: [noPurge] }).success).toBe(false);
    expect(TrashedSpacesResponse.safeParse({ spaces: [{ ...s, deletedAt: null }] }).success).toBe(
      false,
    );
  });
});
