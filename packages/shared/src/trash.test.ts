import { describe, expect, it } from 'vitest';
import { EmptyTrashResponse, TrashQuery, TrashResponse } from './trash.js';

describe('trash schemas', () => {
  it('parses TrashQuery, TrashResponse, and EmptyTrashResponse', () => {
    const q = TrashQuery.parse({ paraRole: 'inbox', limit: '10' });
    expect(q.paraRole).toBe('inbox');

    const res = TrashResponse.parse({ items: [], nextCursor: null });
    expect(res.items).toEqual([]);

    expect(EmptyTrashResponse.parse({ deletedCount: 4 }).deletedCount).toBe(4);
  });
});
