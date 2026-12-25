import { describe, expect, it } from 'vitest';
import {
  hasTextRun,
  ResolveBody,
  ResolveResult,
  SearchItem,
  SearchPage,
  SearchQuery,
} from './index.js';

const id = '00000000-0000-4000-8000-000000000001';

describe('search', () => {
  it('SearchQuery: q 2–200 characters (code points), spaceId a uuid, list defaults', () => {
    expect(SearchQuery.parse({ q: 'ab' })).toEqual({ q: 'ab', limit: 100 });
    expect(SearchQuery.parse({ q: 'ab', spaceId: id, limit: '10', cursor: 'x' })).toEqual({
      q: 'ab',
      spaceId: id,
      limit: 10,
      cursor: 'x',
    });
    expect(SearchQuery.parse({ q: 'x'.repeat(200) }).q).toHaveLength(200);
    expect(SearchQuery.parse({ q: '😀😀' }).q).toBe('😀😀');
    for (const q of ['', 'a', '😀', 'a\0b', 'x'.repeat(201), undefined, ['ab', 'cd']]) {
      expect(SearchQuery.safeParse({ q }).success).toBe(false);
    }
    expect(SearchQuery.safeParse({ q: 'ab', spaceId: 'nope' }).success).toBe(false);
    // normalised to NFC before the length check (a decomposed ü is one code point after it)
    expect(SearchQuery.parse({ q: 'ünï'.normalize('NFD') }).q).toBe('ünï'.normalize('NFC'));
    // u + U+0308 is one code point after NFC: too short
    expect(SearchQuery.safeParse({ q: 'u\u0308' }).success).toBe(false);
    expect(SearchQuery.parse({ q: 'u\u0308x' }).q).toBe('\u00fcx');
    expect(SearchQuery.safeParse({ q: 'ab', limit: '101' }).success).toBe(false);
  });

  it('SearchItem and SearchPage', () => {
    const item = {
      type: 'document',
      id,
      spaceId: id,
      spaceName: 'S',
      title: 'T',
      home: 'resources',
      folderId: id,
      homePath: [{ id, title: 'F' }],
      archived: false,
      snippet: { text: 'a match', match: [2, 7] },
    };
    expect(SearchItem.parse(item)).toEqual(item);
    const noSnippet: Record<string, unknown> = { ...item };
    delete noSnippet.snippet;
    expect(
      SearchPage.parse({ items: [noSnippet], nextCursor: null, textSearched: true }).items[0],
    ).toEqual(noSnippet);
    expect(
      SearchPage.parse({ items: [], nextCursor: null, textSearched: false }).textSearched,
    ).toBe(false);
    expect(SearchPage.safeParse({ items: [], nextCursor: null }).success).toBe(false);
    expect(SearchPage.safeParse({ items: [], nextCursor: null, textSearched: 'no' }).success).toBe(
      false,
    );
    expect(SearchItem.safeParse({ ...item, type: 'space' }).success).toBe(false);
    expect(SearchItem.safeParse({ ...item, home: 'archive' }).success).toBe(false);
    expect(SearchItem.safeParse({ ...item, home: undefined }).success).toBe(false);
    expect(SearchItem.parse({ ...item, home: 'inbox', folderId: null }).folderId).toBeNull();
    expect(SearchItem.safeParse({ ...item, snippet: { text: 'x', match: [3, 2] } }).success).toBe(
      false,
    );
  });

  it('hasTextRun: a run of 3 letters or digits (Unicode)', () => {
    for (const q of [
      'abc',
      '123',
      'x abc y',
      'ünï',
      'жук',
      '中文字',
      '٣٣٣',
      'ⅻⅻⅻ',
      'a_bcd',
      'हिंदी',
      'كَتَبَ',
    ]) {
      expect([q, hasTextRun(q)]).toEqual([q, true]);
    }
    for (const q of [
      'ab',
      ' ab',
      'a b',
      '!!!',
      'a-b-c',
      'a_b_c',
      '😀😀😀',
      '²²²',
      'a%bc',
      '\u0301\u0301\u0301',
      'ünï'.normalize('NFD'),
    ]) {
      expect([q, hasTextRun(q)]).toEqual([q, false]);
    }
  });

  it('ResolveBody: 1–100 uuids, duplicates allowed, nothing else', () => {
    expect(ResolveBody.parse({ ids: [id, id] })).toEqual({ ids: [id, id] });
    expect(ResolveBody.safeParse({ ids: [] }).success).toBe(false);
    expect(ResolveBody.safeParse({ ids: Array(101).fill(id) }).success).toBe(false);
    expect(ResolveBody.safeParse({ ids: ['x'] }).success).toBe(false);
    expect(ResolveBody.safeParse({ ids: [id], extra: 1 }).success).toBe(false);
  });

  it('ResolveResult: data only for ok, archived, trashed', () => {
    const ok = { id, status: 'ok', type: 'task', title: 'T', spaceId: id };
    expect(
      ResolveResult.parse({ items: [ok, { id, status: 'purged' }, { id, status: 'no_access' }] })
        .items,
    ).toHaveLength(3);
    expect(ResolveResult.safeParse({ items: [{ ...ok, status: 'no_access' }] }).success).toBe(
      false,
    );
    expect(ResolveResult.safeParse({ items: [{ id, status: 'trashed' }] }).success).toBe(false);
  });
});
