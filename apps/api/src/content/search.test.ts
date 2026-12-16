import { describe, expect, it } from 'vitest';
import { likePattern, makeSnippet } from './search.js';

describe('search helpers', () => {
  it('likePattern escapes \\, % and _ and wraps in %', () => {
    expect(likePattern('ab')).toBe('%ab%');
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });

  it('makeSnippet: UTF-16 offsets; only a truly cut word is dropped; ends trimmed', () => {
    expect(makeSnippet('😀 ab cd', 2, 2, '', '')).toEqual({ text: '😀 ab cd', match: [3, 5] });
    // both edges cut inside a word: the partial words go
    expect(makeSnippet('lo world ab here tex', 9, 2, 'l', 't')).toEqual({
      text: 'world ab here',
      match: [6, 8],
    });
    // the window starts and ends exactly at word boundaries: nothing dropped
    expect(makeSnippet('lo world ab here tex', 9, 2, ' ', ' ')).toEqual({
      text: 'lo world ab here tex',
      match: [9, 11],
    });
    // whitespace at the edges is trimmed, offsets follow
    expect(makeSnippet('  ab cd \n', 2, 2, 'x', '')).toEqual({ text: 'ab cd', match: [0, 2] });
    // the match is never trimmed, even at an edge
    expect(makeSnippet('abcd', 0, 2, 'x', 'y')).toEqual({ text: 'abcd', match: [0, 2] });
    // a match longer than the window is clipped at its end
    expect(makeSnippet('жжж', 0, 5, 'x', 'ж')).toEqual({ text: 'жжж', match: [0, 3] });
  });
});
