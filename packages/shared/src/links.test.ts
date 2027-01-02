import { describe, expect, it } from 'vitest';
import {
  BatchLinksBody,
  CreateLinkBody,
  EntityLink,
  LinkLogEntry,
  PatchLinkBody,
} from './links.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const TS = '2026-12-20T10:00:00Z';

describe('links schemas', () => {
  it('parses EntityLink and LinkLogEntry', () => {
    const link = EntityLink.parse({
      id: UUID1,
      spaceId: UUID2,
      sourceId: UUID1,
      targetId: UUID3,
      position: 'a0',
      createdBy: UUID2,
      createdAt: TS,
    });
    expect(link.sourceId).toBe(UUID1);

    const log = LinkLogEntry.parse({
      id: '7',
      spaceId: UUID2,
      linkId: UUID1,
      sourceId: UUID1,
      targetId: UUID3,
      op: 'create',
      createdBy: UUID2,
      createdAt: TS,
    });
    expect(log.op).toBe('create');
  });

  it('rejects self-links and validates batch/patch', () => {
    expect(CreateLinkBody.safeParse({ sourceId: UUID1, targetId: UUID1 }).success).toBe(false);
    expect(CreateLinkBody.safeParse({ sourceId: UUID1, targetId: UUID2 }).success).toBe(true);
    expect(
      BatchLinksBody.parse({ links: [{ sourceId: UUID1, targetId: UUID2 }] }).links,
    ).toHaveLength(1);
    expect(PatchLinkBody.parse({ position: 'a5' }).position).toBe('a5');
  });
});
