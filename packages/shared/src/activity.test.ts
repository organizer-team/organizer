import { describe, expect, it } from 'vitest';
import { ActivityEntry, ActivityQuery, ActivityResponse } from './activity.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-20T10:00:00Z';

describe('activity schemas', () => {
  it('parses ActivityEntry, ActivityQuery, and ActivityResponse', () => {
    const entry = ActivityEntry.parse({
      id: '12',
      spaceId: UUID1,
      entityType: 'registry',
      entityId: UUID2,
      version: 3,
      op: 'update',
      source: 'user',
      changedFields: ['title', 'para_role'],
      actorId: UUID1,
      createdAt: TS,
      restoredFrom: null,
      undidVersion: null,
      title: 'Note',
      paraRole: 'resource',
    });
    expect(entry.entityType).toBe('registry');

    const q = ActivityQuery.parse({ entityType: 'registry', op: 'update', limit: '25' });
    expect(q.limit).toBe(25);

    const res = ActivityResponse.parse({ items: [entry], nextCursor: null });
    expect(res.items).toHaveLength(1);
  });
});
