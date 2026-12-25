import { describe, expect, it } from 'vitest';
import {
  allowedSlashItems,
  BLOCK_TYPES,
  HEADING_LEVELS,
  schema,
  SLASH_MENU_KEYS,
  STYLE_NAMES,
} from './schema.js';

describe('document schema', () => {
  it('has exactly the supported blocks (no image, file, video, audio, toggle)', () => {
    expect(Object.keys(schema.blockSpecs).sort()).toEqual([...BLOCK_TYPES].sort());
    for (const t of ['image', 'file', 'video', 'audio', 'toggleListItem']) {
      expect(schema.blockSpecs).not.toHaveProperty(t);
    }
  });

  it('offers headings H1–H3 only, without toggle headings', () => {
    expect(HEADING_LEVELS).toEqual([1, 2, 3]);
    const level = schema.blockSchema.heading.propSchema.level as { values?: readonly number[] };
    expect(level.values).toEqual([1, 2, 3]);
    expect(schema.blockSchema.heading.propSchema).not.toHaveProperty('isToggleable');
  });

  it('has text and link inline content and the five styles', () => {
    expect(Object.keys(schema.inlineContentSpecs).sort()).toEqual(['link', 'text']);
    expect(Object.keys(schema.styleSpecs).sort()).toEqual([...STYLE_NAMES].sort());
  });

  it('slash menu keys: one item per block, headings per level', () => {
    expect(SLASH_MENU_KEYS).toEqual([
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
    ]);
  });

  it('allowedSlashItems keeps the allowed keys in order and drops the rest', () => {
    const items = ['image', 'divider', 'heading', 'emoji', 'paragraph', 'heading_4'].map((key) => ({
      key,
    }));
    expect(allowedSlashItems(items).map((i) => i.key)).toEqual(['paragraph', 'heading', 'divider']);
  });
});
