import { describe, expect, it } from 'vitest';
import { ActivityEntry, ActivityPage, ActivityQuery } from './activity.js';

const id = '7a0c1f4e-2b1d-4c3e-9f5a-1b2c3d4e5f60';
const at = '2027-01-01T10:00:00.000Z';
const base = {
  at,
  actors: [{ id, name: 'Ann', avatarUrl: null }],
  spaceId: id,
  spaceName: 'Home',
  target: { type: 'task', id, title: 'Water', state: 'live' },
};

describe('ActivityQuery', () => {
  it('needs spaceId unless allSpaces', () => {
    expect(ActivityQuery.safeParse({}).success).toBe(false);
    expect(ActivityQuery.safeParse({ allSpaces: 'true' }).success).toBe(true);
    expect(ActivityQuery.safeParse({ allSpaces: 'false' }).success).toBe(false);
    expect(ActivityQuery.parse({ spaceId: id }).limit).toBe(100);
  });
  it('parses who and types lists', () => {
    const q = ActivityQuery.parse({ spaceId: id, who: `me,${id}`, types: 'completion,link' });
    expect(q.who).toEqual(['me', id]);
    expect(q.types).toEqual(['completion', 'link']);
    expect(ActivityQuery.safeParse({ spaceId: id, types: 'nope' }).success).toBe(false);
    expect(ActivityQuery.safeParse({ spaceId: id, who: 'someone' }).success).toBe(false);
  });
  it('needs tz with a period and from before to', () => {
    expect(ActivityQuery.safeParse({ spaceId: id, from: '2027-01-01' }).success).toBe(false);
    expect(
      ActivityQuery.safeParse({ spaceId: id, from: '2027-01-01', tz: 'Europe/Amsterdam' }).success,
    ).toBe(true);
    expect(
      ActivityQuery.safeParse({ spaceId: id, from: '2027-01-02', to: '2027-01-01', tz: 'UTC' })
        .success,
    ).toBe(false);
    expect(ActivityQuery.safeParse({ spaceId: id, to: '2027-01-02', tz: 'Mars/X' }).success).toBe(
      false,
    );
  });
});

describe('ActivityEntry', () => {
  it('accepts a completion with a routine undo', () => {
    const e = ActivityEntry.parse({
      ...base,
      id: `c:${id}`,
      kind: 'completion',
      details: {
        isRoutine: true,
        dueDate: '2027-01-01',
        nextDueDate: '2027-01-02',
        completionId: id,
      },
      undo: { kind: 'routine', taskId: id, completionId: id, baseVersion: 3 },
      undoBlockedByLater: false,
    });
    expect(e.kind).toBe('completion');
  });
  it('accepts completion_undone without undo; an undone completion has completionId null', () => {
    const e = {
      ...base,
      id: 'r:12',
      kind: 'completion_undone',
      details: { isRoutine: true, dueDate: '2027-01-01', completionId: null },
      undo: null,
      undoBlockedByLater: false,
    };
    expect(ActivityEntry.parse(e).kind).toBe('completion_undone');
    expect(
      ActivityEntry.safeParse({
        ...e,
        undo: { kind: 'task', taskId: id, baseVersion: 2, status: 'todo' },
      }).success,
    ).toBe(false);
    expect(
      ActivityEntry.safeParse({ ...e, details: { ...e.details, isRoutine: false } }).success,
    ).toBe(false);
    expect(
      ActivityEntry.parse({
        ...e,
        kind: 'completion',
        details: { isRoutine: true, dueDate: null, nextDueDate: null, completionId: null },
      }).kind,
    ).toBe('completion');
    expect(ActivityQuery.parse({ spaceId: id, types: 'completion_undone' }).types).toEqual([
      'completion_undone',
    ]);
  });
  it('accepts a one-off undo and rejects a done status', () => {
    const entry = {
      ...base,
      id: 'r:12',
      kind: 'completion',
      details: { isRoutine: false, dueDate: null, nextDueDate: null },
      undo: { kind: 'task', taskId: id, baseVersion: 2, status: 'todo' },
      undoBlockedByLater: false,
    };
    expect(ActivityEntry.safeParse(entry).success).toBe(true);
    expect(
      ActivityEntry.safeParse({ ...entry, undo: { ...entry.undo, status: 'done' } }).success,
    ).toBe(false);
  });
  it('accepts edited, link, trash and archive entries; no undo on them', () => {
    const edited = {
      ...base,
      id: 'r:1',
      kind: 'edited',
      details: { changedFields: ['title'], restoredFrom: 2 },
      undo: null,
      undoBlockedByLater: false,
    };
    const link = {
      ...base,
      id: 'l:5',
      kind: 'link',
      details: {
        op: 'linked',
        owner: { type: 'project', id, title: 'P', state: 'live' },
        other: { type: 'task', id, title: 'Deleted', state: 'deleted' },
      },
      undo: null,
      undoBlockedByLater: false,
    };
    const page = ActivityPage.parse({
      items: [
        edited,
        link,
        { ...edited, kind: 'trash', details: { op: 'trashed' } },
        { ...edited, kind: 'archive', details: { op: 'unarchived' } },
        { ...edited, kind: 'created', details: {} },
      ],
      nextCursor: null,
    });
    expect(page.items).toHaveLength(5);
    expect(
      ActivityEntry.safeParse({
        ...edited,
        undo: { kind: 'task', taskId: id, baseVersion: 2, status: 'todo' },
      }).success,
    ).toBe(false);
    expect(ActivityEntry.safeParse({ ...edited, id: 'x:1' }).success).toBe(false);
  });
});
