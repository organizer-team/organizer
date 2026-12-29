import { describe, expect, it } from 'vitest';
import {
  AreaLinksResponse,
  CreateLinkBody,
  EscalateBody,
  HistoryEntry,
  HistoryPage,
  ItemLinksResponse,
  Link,
  LinkBatchBody,
  LinkBatchResponse,
  LinkLogParams,
  ProjectLinksResponse,
  UndoLinkResponse,
  UpdateDocumentBody,
  UpdateEventBody,
  UpdateLinkBody,
} from './index.js';

const id = '00000000-0000-4000-8000-000000000001';
const id2 = '00000000-0000-4000-8000-000000000002';
const at = '2027-01-10T00:00:00.000Z';

describe('CreateLinkBody', () => {
  it.each([
    ['project', 'area', true],
    ['project', 'document', true],
    ['area', 'task', true],
    ['folder', 'event', true],
    ['area', 'area', false],
    ['folder', 'area', false],
    ['project', 'project', false],
    ['folder', 'folder', false],
    ['document', 'task', false],
  ])('%s → %s: %s', (from, to, ok) => {
    expect(
      CreateLinkBody.safeParse({ from: { type: from, id }, to: { type: to, id: id2 } }).success,
    ).toBe(ok);
  });

  it('takes to.type as optional (the API reads the kind from the registry)', () => {
    const body = { from: { type: 'project', id }, to: { id: id2 } };
    expect(CreateLinkBody.safeParse(body).success).toBe(true);
    expect(LinkBatchBody.safeParse({ add: [body] }).success).toBe(true);
    // 0009: projects and areas link inbox entries (ADR-036); an unknown kind is still refused
    expect(CreateLinkBody.safeParse({ ...body, to: { type: 'inbox', id: id2 } }).success).toBe(
      true,
    );
    expect(CreateLinkBody.safeParse({ ...body, to: { type: 'space', id: id2 } }).success).toBe(
      false,
    );
  });

  it('takes an optional position and nothing else', () => {
    const pair = { from: { type: 'project', id }, to: { type: 'task', id: id2 } };
    expect(CreateLinkBody.safeParse({ ...pair, position: 'a1' }).success).toBe(true);
    expect(CreateLinkBody.safeParse({ ...pair, extra: 1 }).success).toBe(false);
    expect(CreateLinkBody.safeParse({ ...pair, position: '' }).success).toBe(false);
  });
});

describe('Link', () => {
  it('has toPosition only when given', () => {
    const l = {
      id,
      spaceId: id,
      from: { type: 'project', id },
      to: { type: 'area', id: id2 },
      position: 'a0',
      toPosition: 'a1',
    };
    expect(Link.parse(l)).toEqual(l);
    const item = { id, spaceId: id, from: l.from, to: { type: 'task', id: id2 }, position: 'a0' };
    expect(Link.parse(item)).toEqual(item);
  });
});

describe('UpdateLinkBody', () => {
  it('needs a position; side is project or area', () => {
    expect(UpdateLinkBody.safeParse({ position: 'a1' }).success).toBe(true);
    expect(UpdateLinkBody.safeParse({ side: 'area', position: 'a1' }).success).toBe(true);
    expect(UpdateLinkBody.safeParse({ side: 'folder', position: 'a1' }).success).toBe(false);
    expect(UpdateLinkBody.safeParse({ side: 'area' }).success).toBe(false);
  });
});

describe('LinkBatchBody', () => {
  const pair = { from: { type: 'area', id }, to: { type: 'event', id: id2 } };
  it('defaults both lists to empty', () => {
    expect(LinkBatchBody.parse({})).toEqual({ add: [], remove: [] });
  });
  it('takes at most 100 entries in total', () => {
    expect(
      LinkBatchBody.safeParse({ add: Array(50).fill(pair), remove: Array(50).fill(id) }).success,
    ).toBe(true);
    expect(
      LinkBatchBody.safeParse({ add: Array(51).fill(pair), remove: Array(50).fill(id) }).success,
    ).toBe(false);
  });
  it('rejects a disallowed pair', () => {
    expect(
      LinkBatchBody.safeParse({ add: [{ from: { type: 'area', id }, to: { type: 'area', id } }] })
        .success,
    ).toBe(false);
  });
  it('results are ok (with or without a link) or an error code', () => {
    const r = { results: [{ ok: true }, { error: 'already_linked' }] };
    expect(LinkBatchResponse.parse(r)).toEqual(r);
  });
});

describe('undo and history', () => {
  it('LinkLogParams takes a positive integer', () => {
    expect(LinkLogParams.parse({ logId: '42' })).toEqual({ logId: 42 });
    for (const v of ['0', '-1', 'x', '01', '1.5']) {
      expect(LinkLogParams.safeParse({ logId: v }).success).toBe(false);
    }
  });
  it('UndoLinkResponse: link or null', () => {
    expect(UndoLinkResponse.parse({ link: null })).toEqual({ link: null });
    expect(UndoLinkResponse.safeParse({}).success).toBe(false);
  });
  it('HistoryEntry is a revision summary or a link entry', () => {
    const rev = {
      version: 1,
      authorIds: [id],
      changedFields: [],
      createdAt: at,
      kind: 'edit',
      entityKind: 'project',
    };
    const link = {
      kind: 'link',
      op: 'linked',
      target: { type: 'area', id },
      authorIds: [],
      createdAt: at,
      logId: 3,
    };
    expect(HistoryPage.parse({ items: [link, rev], nextCursor: null }).items).toEqual([link, rev]);
    expect(HistoryEntry.safeParse({ ...link, op: 'moved' }).success).toBe(false);
    expect(HistoryEntry.safeParse({ ...link, target: { type: 'folder', id } }).success).toBe(false);
  });
});

describe('link lists', () => {
  const entry = { linkId: id, position: 'a0', id: id2, title: 'X' };
  it('project, area and item views', () => {
    expect(
      ProjectLinksResponse.parse({
        areas: [{ ...entry, type: 'area', otherPosition: 'a1' }],
        items: [{ ...entry, type: 'task' }],
        hiddenArchivedCount: 0,
      }).items,
    ).toHaveLength(1);
    expect(
      AreaLinksResponse.safeParse({
        projects: [{ ...entry, type: 'project' }],
        items: [],
        hiddenArchivedCount: 0,
      }).success,
    ).toBe(false); // a project needs its status
    expect(
      ItemLinksResponse.parse({
        home: { type: 'resources', folderPath: [{ id, title: 'F' }] },
        projects: [{ ...entry, type: 'project', status: 'active', archived: true }],
        areas: [],
      }).home.folderPath,
    ).toHaveLength(1);
    // an item chip says whether the project or area is archived
    expect(
      ItemLinksResponse.safeParse({
        home: { type: 'inbox', folderPath: [] },
        projects: [{ ...entry, type: 'project', status: 'active' }],
        areas: [],
      }).success,
    ).toBe(false);
    // item lists have no hiddenArchivedCount (archived chips are listed with `archived`)
    expect(
      ItemLinksResponse.parse({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
    ).not.toHaveProperty('hiddenArchivedCount');
    // hiddenArchivedCount is required and a count
    expect(ProjectLinksResponse.safeParse({ areas: [], items: [] }).success).toBe(false);
    expect(
      ProjectLinksResponse.safeParse({ areas: [], items: [], hiddenArchivedCount: -1 }).success,
    ).toBe(false);
  });
});

describe('PATCH of items', () => {
  it('no longer takes position', () => {
    expect(UpdateDocumentBody.safeParse({ baseVersion: 1, position: 'a1' }).success).toBe(false);
    expect(UpdateEventBody.safeParse({ baseVersion: 1, position: 'a1' }).success).toBe(false);
  });
});

describe('EscalateBody (capture-classify.md 5.5)', () => {
  const area = '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f';
  it.each([
    [{ to: 'project', title: 'P' }, true],
    [{ to: 'area', title: 'A', description: 'd', baseVersion: 2 }, true],
    [{ to: 'project', title: 'P', deadline: '2027-01-01', areaIds: [area] }, true],
    [{ to: 'project', title: 'P', deadline: null }, true],
    [{ to: 'area', title: 'A', deadline: '2027-01-01' }, false],
    [{ to: 'area', title: 'A', deadline: null }, false],
    [{ to: 'area', title: 'A', areaIds: [] }, false],
    [{ to: 'folder', title: 'F' }, false],
    [{ to: 'project', title: '  ' }, false],
    [{ to: 'project' }, false],
    [{ to: 'project', title: 'P', baseVersion: 0 }, false],
    [{ to: 'project', title: 'P', spaceId: area }, false],
  ])('%j → %s', (body, ok) => {
    expect(EscalateBody.safeParse(body).success).toBe(ok);
  });
});
