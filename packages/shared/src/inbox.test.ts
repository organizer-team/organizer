import { describe, expect, it } from 'vitest';
import {
  CreateInboxEntryBody,
  firstLineOf,
  InboxEntry,
  InboxItem,
  KindBatchBody,
  KindBatchResponse,
  inboxEntryLabel,
  SearchItem,
  TrashItem,
  UpdateInboxEntryBody,
} from './index.js';

const id = '00000000-0000-4000-8000-000000000001';
const at = '2026-12-28T10:00:00.000Z';
const entry = {
  id,
  spaceId: id,
  version: 1,
  createdAt: at,
  updatedAt: at,
  createdBy: id,
  updatedBy: id,
  archivedAt: null,
  archivedBy: null,
  home: 'inbox',
  folderId: null,
  title: '',
  description: 'Buy milk',
};

describe('inbox entries (capture-classify.md 4)', () => {
  it('InboxEntry: always the Inbox, no folder', () => {
    expect(InboxEntry.parse(entry)).toEqual(entry);
    expect(InboxEntry.safeParse({ ...entry, home: 'resources' }).success).toBe(false);
    expect(InboxEntry.safeParse({ ...entry, folderId: id }).success).toBe(false);
    expect(InboxItem.parse({ ...entry, type: 'inbox', links: [] }).type).toBe('inbox');
  });

  it('CreateInboxEntryBody: title and description optional; home, folderId, position, folder links 400', () => {
    expect(CreateInboxEntryBody.parse({ spaceId: id })).toEqual({ spaceId: id });
    expect(CreateInboxEntryBody.parse({ spaceId: id, title: ' T ' }).title).toBe('T');
    expect(
      CreateInboxEntryBody.parse({ spaceId: id, linkTo: [{ type: 'area', id }] }).linkTo,
    ).toEqual([{ type: 'area', id }]);
    for (const extra of [
      { home: 'inbox' },
      { folderId: null },
      { position: 'a0' },
      { title: 'x'.repeat(201) },
      { description: 'x'.repeat(10001) },
      { text: 'old' },
      { linkTo: [{ type: 'folder', id }] },
    ]) {
      expect(CreateInboxEntryBody.safeParse({ spaceId: id, ...extra }).success).toBe(false);
    }
    expect(UpdateInboxEntryBody.safeParse({ baseVersion: 1, description: 'x' }).success).toBe(true);
    expect(UpdateInboxEntryBody.safeParse({ description: 'x' }).success).toBe(false);
  });

  it('list shapes accept type inbox with firstLine', () => {
    expect(
      TrashItem.parse({
        type: 'inbox',
        id,
        title: '',
        firstLine: 'Buy milk',
        deletedAt: at,
        deletedBy: null,
        purgeAt: at,
      }).firstLine,
    ).toBe('Buy milk');
    expect(
      SearchItem.parse({
        type: 'inbox',
        id,
        spaceId: id,
        spaceName: 'S',
        title: '',
        home: 'inbox',
        folderId: null,
        homePath: [],
        archived: false,
        firstLine: 'x',
      }).type,
    ).toBe('inbox');
  });

  it('inboxEntryLabel: the title, else the first non-blank line, else "Untitled"', () => {
    expect(inboxEntryLabel({ title: 'Idea', description: 'body' })).toBe('Idea');
    expect(inboxEntryLabel({ title: '', description: '\n   \n  Buy milk  \nand bread' })).toBe(
      'Buy milk',
    );
    expect(inboxEntryLabel({ title: '', firstLine: 'From the list' })).toBe('From the list');
    expect(inboxEntryLabel({ title: '', description: ' \n ' })).toBe('Untitled');
    expect(inboxEntryLabel({ title: '' })).toBe('Untitled');
    expect(firstLineOf('x'.repeat(250))).toHaveLength(200);
  });
});

describe('inbox entry limits count code points (ADR-038c)', () => {
  it('10 000 emoji description and a 200 emoji title are accepted, one more is refused', () => {
    const ok = { spaceId: id, title: '😀'.repeat(200), description: '😀'.repeat(10000) };
    expect(CreateInboxEntryBody.safeParse(ok).success).toBe(true);
    expect(CreateInboxEntryBody.safeParse({ ...ok, description: '😀'.repeat(10001) }).success).toBe(
      false,
    );
    expect(CreateInboxEntryBody.safeParse({ ...ok, title: '😀'.repeat(201) }).success).toBe(false);
  });

  it('KindBatchBody: 1–100 entries of any switchable kind, today optional; no fields', () => {
    const e = { id, kind: 'task', baseVersion: 1 };
    expect(KindBatchBody.parse({ items: [e], today: '2026-12-29' }).items).toHaveLength(1);
    expect(KindBatchBody.safeParse({ items: [] }).success).toBe(false);
    expect(KindBatchBody.safeParse({ items: Array(101).fill(e) }).success).toBe(false);
    expect(KindBatchBody.safeParse({ items: [{ ...e, kind: 'project' }] }).success).toBe(false);
    expect(KindBatchBody.safeParse({ items: [{ ...e, fields: {} }] }).success).toBe(false);
    expect(
      KindBatchResponse.parse({
        results: [
          { ok: true, item: entry, previousKind: 'task', carried: [], warnings: [] },
          { error: 'conflict', current: null },
        ],
      }).results,
    ).toHaveLength(2);
  });
});
