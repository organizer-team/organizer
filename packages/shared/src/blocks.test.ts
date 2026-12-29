import { describe, expect, it } from 'vitest';
import { textToBlocks, textToPlainText } from './blocks.js';

describe('textToBlocks', () => {
  it('makes one paragraph per line, empty lines as empty paragraphs', () => {
    let n = 0;
    const blocks = textToBlocks('one\r\n\ntwo', () => `id${++n}`);
    expect(blocks.map((b) => b.id)).toEqual(['id1', 'id2', 'id3']);
    expect(blocks.map((b) => b.content)).toEqual([
      [{ type: 'text', text: 'one', styles: {} }],
      [],
      [{ type: 'text', text: 'two', styles: {} }],
    ]);
    expect(blocks.every((b) => b.type === 'paragraph' && b.children.length === 0)).toBe(true);
  });

  it('gives no block for an empty text', () => {
    expect(textToBlocks('')).toEqual([]);
  });

  it('gives the plain text of the editor (non-empty lines)', () => {
    expect(textToPlainText('one\n\ntwo\r\n')).toBe('one\ntwo');
  });
});
