import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  BLOCKNOTE_FRAGMENT,
  blocksToPlainText,
  blocknoteFragment,
  blocksToYXmlFragment,
  yDocToBlocks,
} from './index.js';

const blocks = [
  {
    id: 'h1',
    type: 'heading',
    props: { level: 2 },
    content: [{ type: 'text', text: 'Title', styles: {} }],
  },
  {
    id: 'p1',
    type: 'paragraph',
    content: [{ type: 'text', text: 'Hello', styles: { bold: true } }],
  },
];

describe('editor conversions', () => {
  it('uses the fragment name "blocknote"', () => {
    expect(BLOCKNOTE_FRAGMENT).toBe('blocknote');
    const doc = new Y.Doc();
    expect(blocknoteFragment(doc)).toBe(doc.getXmlFragment('blocknote'));
  });

  it('an empty document has no blocks', () => {
    expect(yDocToBlocks(new Y.Doc())).toEqual([]);
  });

  it('round-trips blocks through the "blocknote" fragment', () => {
    const doc = new Y.Doc();
    doc.transact(() => blocksToYXmlFragment(blocks, blocknoteFragment(doc)));
    expect(doc.getXmlFragment('blocknote').length).toBeGreaterThan(0);
    expect(doc.getXmlFragment('prosemirror').length).toBe(0);
    const out = yDocToBlocks(doc);
    expect(out.map((b) => [b.id, b.type])).toEqual([
      ['h1', 'heading'],
      ['p1', 'paragraph'],
    ]);
    expect(out[1]!.content).toEqual([{ type: 'text', text: 'Hello', styles: { bold: true } }]);
    // the JSON survives a second round trip unchanged (as stored in documents.content)
    const again = new Y.Doc();
    const json = JSON.parse(JSON.stringify(out)) as unknown[];
    blocksToYXmlFragment(json, blocknoteFragment(again));
    expect(yDocToBlocks(again)).toEqual(out);
  });
});

describe('blocksToPlainText', () => {
  it('an empty document gives an empty string', () => {
    expect(blocksToPlainText([])).toBe('');
  });

  it('joins blocks by line, nested blocks, links and table cells included', () => {
    const tree = [
      {
        type: 'heading',
        content: [
          { type: 'text', text: 'Big ', styles: {} },
          { type: 'text', text: 'title', styles: { bold: true } },
        ],
        children: [],
      },
      {
        type: 'bulletListItem',
        content: [
          { type: 'text', text: 'see ', styles: {} },
          {
            type: 'link',
            href: 'https://x',
            content: [{ type: 'text', text: 'link', styles: {} }],
          },
        ],
        children: [{ type: 'paragraph', content: [{ type: 'text', text: 'nested', styles: {} }] }],
      },
      { type: 'paragraph', content: [] },
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            {
              cells: [
                [{ type: 'text', text: 'a', styles: {} }],
                { type: 'tableCell', content: [{ type: 'text', text: 'b', styles: {} }] },
              ],
            },
          ],
        },
      },
      { type: 'image', props: { url: 'x' } },
    ];
    expect(blocksToPlainText(tree)).toBe('Big title\nsee link\nnested\na\tb');
  });

  it('matches the text of blocks read back from a Yjs document', () => {
    const doc = new Y.Doc();
    blocksToYXmlFragment(blocks, blocknoteFragment(doc));
    expect(blocksToPlainText(yDocToBlocks(doc))).toBe('Title\nHello');
  });
});
