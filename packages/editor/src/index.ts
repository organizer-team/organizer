import {
  BlockNoteSchema,
  type Block,
  type BlockSchemaFromSpecs,
  type InlineContentSchemaFromSpecs,
  type StyleSchemaFromSpecs,
} from '@blocknote/core';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import type * as Y from 'yjs';

/**
 * The BlockNote side of co-edited documents (ADR-004, ADR-018): the block schema, the name of the
 * Yjs XML fragment that holds the document, and server-side conversions (`@blocknote/server-util`).
 * Nothing else may hard-code the fragment name.
 */

/**
 * Name of the Yjs XML fragment holding a document's blocks: `ydoc.getXmlFragment(BLOCKNOTE_FRAGMENT)`
 * on every client and on the server. server-util's own default ("prosemirror") gives an empty document.
 */
export const BLOCKNOTE_FRAGMENT = 'blocknote';

/** The block schema of Organizer documents (BlockNote's default blocks, inline content and styles). */
export const schema = BlockNoteSchema.create();

type Schema = typeof schema;
/** A block of an Organizer document (`documents.content` is an array of these). */
export type DocumentBlock = Block<
  BlockSchemaFromSpecs<Schema['blockSpecs']>,
  InlineContentSchemaFromSpecs<Schema['inlineContentSpecs']>,
  StyleSchemaFromSpecs<Schema['styleSpecs']>
>;

const createEditor = () => ServerBlockNoteEditor.create({ schema });
let editor: ReturnType<typeof createEditor> | undefined;
/** One headless editor per process, created on first use (it loads jsdom). */
function serverEditor(): ReturnType<typeof createEditor> {
  editor ??= createEditor();
  return editor;
}

/** The document's XML fragment (named BLOCKNOTE_FRAGMENT). */
export function blocknoteFragment(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(BLOCKNOTE_FRAGMENT);
}

/** The blocks of a Yjs document (the JSON stored in `documents.content`); an empty doc gives `[]`. */
export function yDocToBlocks(doc: Y.Doc): DocumentBlock[] {
  return serverEditor().yDocToBlocks(doc, BLOCKNOTE_FRAGMENT);
}

/**
 * Writes `blocks` into `fragment` (appended to what it holds; clear it first to replace). Call it
 * inside one `doc.transact` together with the clearing, so clients get a single update.
 */
export function blocksToYXmlFragment(blocks: unknown[], fragment: Y.XmlFragment): Y.XmlFragment {
  return serverEditor().blocksToYXmlFragment(blocks as DocumentBlock[], fragment);
}

/**
 * The plain text of a block tree (`documents.plain_text`, the source of the `search` column): the
 * text of every block, nested blocks included, in document order, one block per line (table cells
 * separated by a tab). Inline text and links are concatenated; styles and block props are ignored.
 * The only implementation: the co-editing server stores it with every content store (ADR-018).
 */
export function blocksToPlainText(blocks: unknown[]): string {
  const lines: string[] = [];
  const walk = (list: unknown[]) => {
    for (const block of list) {
      if (block === null || typeof block !== 'object') continue;
      const b = block as { content?: unknown; children?: unknown };
      const text = contentText(b.content);
      if (text !== '') lines.push(text);
      if (Array.isArray(b.children)) walk(b.children);
    }
  };
  walk(blocks);
  return lines.join('\n');
}

/** Text of a block's `content`: inline content (an array) or table content (`rows[].cells[]`). */
function contentText(content: unknown): string {
  if (Array.isArray(content)) return inlineText(content);
  if (content === null || typeof content !== 'object') return '';
  const rows = (content as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return '';
  return rows
    .map((row) => {
      const cells = (row as { cells?: unknown } | null)?.cells;
      if (!Array.isArray(cells)) return '';
      return cells
        .map((cell) =>
          Array.isArray(cell)
            ? inlineText(cell)
            : inlineText((cell as { content?: unknown } | null)?.content),
        )
        .filter((t) => t !== '')
        .join('\t');
    })
    .filter((t) => t !== '')
    .join('\n');
}

function inlineText(inline: unknown): string {
  if (!Array.isArray(inline)) return '';
  let out = '';
  for (const item of inline) {
    if (typeof item === 'string') out += item;
    else if (item !== null && typeof item === 'object') {
      const i = item as { text?: unknown; content?: unknown };
      if (typeof i.text === 'string') out += i.text;
      else out += inlineText(i.content); // a link: { type: 'link', href, content: [text…] }
    }
  }
  return out;
}
