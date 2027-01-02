import { describe, expect, it } from 'vitest';
import { SearchQuery, SearchResponse } from './search.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const TS = '2026-12-20T10:00:00Z';

describe('search schemas', () => {
  it('parses SearchQuery and SearchResponse', () => {
    const q = SearchQuery.parse({
      q: '  roadmap  ',
      spaceId: UUID1,
      paraRole: 'project',
      isTask: 'true',
      hasDoc: 'true',
    });
    expect(q.q).toBe('roadmap');
    expect(q.isTask).toBe(true);

    const res = SearchResponse.parse({
      items: [
        {
          id: UUID2,
          spaceId: UUID1,
          parentId: null,
          paraRole: 'project',
          title: 'Q1 Roadmap',
          snippet: '...roadmap...',
          isTask: false,
          hasEvent: false,
          hasDoc: true,
          archivedAt: null,
          updatedAt: TS,
        },
      ],
      nextCursor: null,
    });
    expect(res.items).toHaveLength(1);
  });
});
