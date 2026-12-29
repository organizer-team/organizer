/**
 * Plain text as a BlockNote block tree (capture-classify.md 6): one paragraph block per line, the JSON
 * stored in `documents.content` by a type change into a document (collab seeds the Yjs document from
 * it on the first load, ADR-018). Dependency-free, so the API can build blocks without the editor
 * runtime; `@organizer/editor` reads them (`blocksToYXmlFragment`, `blocksToPlainText`; the collab
 * tests check the round trip).
 */

/** A paragraph block of the BlockNote schema (default props, plain text, no children). */
export interface ParagraphBlock {
  id: string;
  type: 'paragraph';
  props: { textColor: 'default'; backgroundColor: 'default'; textAlignment: 'left' };
  content: { type: 'text'; text: string; styles: Record<string, never> }[];
  children: [];
}

/** `crypto.randomUUID` of the runtime (Node 19+, browsers); the package has no DOM or Node types. */
const randomId = (): string =>
  (globalThis as unknown as { crypto: { randomUUID(): string } }).crypto.randomUUID();

/** One paragraph per line (`\r\n` and `\r` count as line breaks); an empty text gives `[]`. */
export function textToBlocks(text: string, newId: () => string = randomId): ParagraphBlock[] {
  if (text === '') return [];
  return text.split(/\r\n|\r|\n/).map((line) => ({
    id: newId(),
    type: 'paragraph',
    props: { textColor: 'default', backgroundColor: 'default', textAlignment: 'left' },
    content: line === '' ? [] : [{ type: 'text', text: line, styles: {} }],
    children: [],
  }));
}

/**
 * The plain text of `textToBlocks(text)` as `blocksToPlainText` (`@organizer/editor`) computes it: the
 * non-empty lines joined by `\n` (the searched `documents.plain_text`).
 */
export function textToPlainText(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .filter((line) => line !== '')
    .join('\n');
}
