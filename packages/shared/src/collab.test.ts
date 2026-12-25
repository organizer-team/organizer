import { describe, expect, it } from 'vitest';
import {
  CollabReply,
  CollabRequest,
  documentName,
  DocumentContentMessage,
  LiveNotification,
  parseDocumentName,
  StreamMessage,
} from './index.js';

const id = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('document names', () => {
  it('builds and parses document:<uuid>', () => {
    expect(documentName(id)).toBe(`document:${id}`);
    expect(parseDocumentName(`document:${id}`)).toBe(id);
    expect(parseDocumentName(`document:${id.toUpperCase()}`)).toBe(id);
  });

  it.each([
    '',
    id,
    `doc:${id}`,
    `document:${id}x`,
    `document: ${id}`,
    'document:not-a-uuid',
    `Document:${id}`,
    `document:${id}/x`,
  ])('rejects %j', (name) => {
    expect(parseDocumentName(name)).toBeNull();
  });

  it('documentName rejects a non-UUID', () => {
    expect(() => documentName('x')).toThrow();
  });
});

describe('stateless messages', () => {
  it.each([{ type: 'checkpoint' }, { type: 'restore', version: 12 }])('accepts %j', (m) => {
    expect(CollabRequest.parse(m)).toEqual(m);
  });

  it.each([
    { type: 'restore' },
    { type: 'restore', version: 0 },
    { type: 'restore', version: 1.5 },
    { type: 'restore', version: 2 ** 31 },
    { type: 'restore', revisionId: 12 },
    { type: 'restore', version: '12' },
    { type: 'nope' },
    {},
  ])('rejects request %j', (m) => {
    expect(CollabRequest.safeParse(m).success).toBe(false);
  });

  it.each([
    { type: 'checkpoint_done', version: 3, created: true },
    { type: 'restore_done', version: 5 },
    { type: 'error', code: 'forbidden' },
    { type: 'error', code: 'not_found' },
    { type: 'error', code: 'others_connected' },
    { type: 'error', code: 'unknown_message' },
    { type: 'error', code: 'internal' },
  ])('accepts reply %j', (m) => {
    expect(CollabReply.parse(m)).toEqual(m);
  });

  it('rejects an unknown error code', () => {
    expect(CollabReply.safeParse({ type: 'error', code: 'x' }).success).toBe(false);
  });
});

describe('document.content', () => {
  const msg = {
    type: 'document.content',
    id,
    spaceId: id,
    contentUpdatedAt: '2026-12-11T10:00:00.123Z',
  };

  it('is a stream message and a live notification', () => {
    expect(DocumentContentMessage.parse(msg)).toEqual(msg);
    expect(StreamMessage.parse(msg)).toEqual(msg);
    expect(LiveNotification.parse(msg)).toEqual(msg);
  });

  it('needs contentUpdatedAt', () => {
    expect(StreamMessage.safeParse({ ...msg, contentUpdatedAt: undefined }).success).toBe(false);
    expect(StreamMessage.safeParse({ ...msg, contentUpdatedAt: 'yesterday' }).success).toBe(false);
  });
});
