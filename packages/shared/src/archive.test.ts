import { describe, expect, it } from 'vitest';
import { ArchiveQuery, ArchiveResponse } from './archive.js';

describe('archive schemas', () => {
  it('parses ArchiveQuery and ArchiveResponse', () => {
    const q = ArchiveQuery.parse({ paraRole: 'project', limit: '20' });
    expect(q.paraRole).toBe('project');
    expect(q.limit).toBe(20);

    const res = ArchiveResponse.parse({ items: [], nextCursor: null });
    expect(res.items).toEqual([]);
  });
});
