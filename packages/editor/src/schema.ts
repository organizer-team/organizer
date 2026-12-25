import {
  BlockNoteSchema,
  createHeadingBlockSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
  type Block,
  type BlockSchemaFromSpecs,
  type InlineContentSchemaFromSpecs,
  type StyleSchemaFromSpecs,
} from '@blocknote/core';

/**
 * The block schema of Organizer documents, browser-safe (no `@blocknote/server-util`): the web
 * editor, the co-editing server's conversions and the future mobile WebView use this one set.
 * Blocks: paragraph, headings H1–H3, bulleted, numbered and check lists, quote, code block, table,
 * divider. Inline: text and link; styles bold, italic, strikethrough, inline code, text colour.
 * No image, file, video or audio blocks (no file storage yet), no toggles.
 */

/** Name of the Yjs XML fragment holding a document's blocks (see `index.ts`). */
export const BLOCKNOTE_FRAGMENT = 'blocknote';

/** The heading levels offered (H1–H3). */
export const HEADING_LEVELS = [1, 2, 3] as const;

const {
  paragraph,
  bulletListItem,
  numberedListItem,
  checkListItem,
  quote,
  codeBlock,
  table,
  divider,
} = defaultBlockSpecs;
const { bold, italic, strike, code, textColor } = defaultStyleSpecs;

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph,
    heading: createHeadingBlockSpec({ levels: HEADING_LEVELS, allowToggleHeadings: false }),
    bulletListItem,
    numberedListItem,
    checkListItem,
    quote,
    codeBlock,
    table,
    divider,
  },
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: { bold, italic, strike, code, textColor },
});

/** The block types of the schema, in slash-menu order. */
export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'quote',
  'codeBlock',
  'table',
  'divider',
] as const;

/** The style names of the schema. */
export const STYLE_NAMES = ['bold', 'italic', 'strike', 'code', 'textColor'] as const;

/**
 * The keys of BlockNote's default slash-menu items (`getDefaultSlashMenuItems`) that the editor
 * offers, in order: exactly one per block (heading per level). Every other default item (toggles,
 * H4–H6, image, video, audio, file, emoji, page break) is left out.
 */
export const SLASH_MENU_KEYS = [
  'paragraph',
  'heading',
  'heading_2',
  'heading_3',
  'bullet_list',
  'numbered_list',
  'check_list',
  'quote',
  'code_block',
  'table',
  'divider',
] as const;
export type SlashMenuKey = (typeof SLASH_MENU_KEYS)[number];

/**
 * Keeps the slash-menu items whose `key` is in SLASH_MENU_KEYS, in that order (BlockNote's React
 * items carry `key` at runtime though their type omits it).
 */
export function allowedSlashItems<T extends object>(items: readonly T[]): T[] {
  const byKey = new Map<unknown, T>(items.map((i) => [(i as { key?: unknown }).key, i]));
  return SLASH_MENU_KEYS.flatMap((k) => {
    const item = byKey.get(k);
    return item ? [item] : [];
  });
}

type Schema = typeof schema;
/** A block of an Organizer document (`documents.content` is an array of these). */
export type DocumentBlock = Block<
  BlockSchemaFromSpecs<Schema['blockSpecs']>,
  InlineContentSchemaFromSpecs<Schema['inlineContentSpecs']>,
  StyleSchemaFromSpecs<Schema['styleSpecs']>
>;
