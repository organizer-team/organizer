import { z } from 'zod';
import { HomePathEntry, ListQuery, page } from './content.js';

// Global search and batch resolve (para-model i.6, i.7; NV-05, DC-11, PA-12 c3).

const codePoints = (s: string) => Array.from(s).length;

/**
 * `GET /api/search?q=&spaceId=&limit=&cursor=`: `q` normalised to NFC first (so a decomposed `ü`
 * matches the composed one and counts as a letter), then 2–200 characters (Unicode code points, not
 * trimmed, no NUL: PostgreSQL text cannot hold it), matched literally as a case-insensitive
 * substring; `spaceId` lists that space's matches first within title matches and within text
 * matches (it does not filter). Paginated like every list. Document text is searched only when `q` has
 * a run of 3 letters or digits (`hasTextRun`), else titles only (`textSearched: false`).
 */
export const SearchQuery = ListQuery.extend({
  q: z
    .string()
    .transform((s) => s.normalize('NFC'))
    .refine((s) => codePoints(s) >= 2 && codePoints(s) <= 200 && !s.includes('\0')),
  spaceId: z.uuid().optional(),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchItemType = z.enum([
  'project',
  'area',
  'folder',
  'document',
  'task',
  'event',
  'inbox',
]);
export type SearchItemType = z.infer<typeof SearchItemType>;

/**
 * Up to 160 characters of a document's or inbox entry's text around the first match; `match` is `[start, end)` of the
 * match in `text`, in UTF-16 code units (JavaScript string indexes), for highlighting.
 */
export const SearchSnippet = z.object({
  text: z.string(),
  match: z
    .tuple([z.number().int().min(0), z.number().int().min(0)])
    .refine(([start, end]) => start <= end),
});
export type SearchSnippet = z.infer<typeof SearchSnippet>;

/**
 * Where a result lives (NV-05 place filter): an item's own home (`inbox` | `resources` | `tasks` |
 * `calendar`), a folder
 * `resources`, a project `project`, an area `area`. Archived rows keep their real home (`archived`).
 */
export const SearchHome = z.enum(['inbox', 'resources', 'tasks', 'calendar', 'project', 'area']);
export type SearchHome = z.infer<typeof SearchHome>;

/**
 * One result. `home`: see `SearchHome`; `folderId`: an item's folder, a folder's parent (null: the
 * Inbox, the Resources root, projects and areas). `homePath`: the folders above it, root first (items in Resources and folders; `[]`
 * otherwise). `archived`: the effective state (own `archivedAt` or inside an archived folder).
 * `snippet`: only for documents whose text matches; it can be absent even then, when the match's
 * position cannot be mapped (lower() changed the text's length before it, e.g. 'İ' under an ICU
 * collation).
 */
export const SearchItem = z.object({
  type: SearchItemType,
  id: z.uuid(),
  spaceId: z.uuid(),
  spaceName: z.string(),
  title: z.string(),
  home: SearchHome,
  folderId: z.uuid().nullable(),
  homePath: z.array(HomePathEntry),
  archived: z.boolean(),
  /** Tasks only: the due date (`YYYY-MM-DD` or null) and whether it is done. */
  dueDate: z.string().nullable().optional(),
  done: z.boolean().optional(),
  /** Inbox entries: the first non-blank line of the text (for an entry without a title). */
  firstLine: z.string().optional(),
  snippet: SearchSnippet.optional(),
});
export type SearchItem = z.infer<typeof SearchItem>;

/**
 * Whether `q` searches document text (2026-12-16, ADR-026): it holds a run of at least 3 consecutive
 * letters or digits (Unicode Alphabetic, which includes letter numbers and the vowel signs of Indic,
 * Thai and Arabic scripts, and decimal digits: the characters pg_trgm makes trigrams of under a
 * UTF-8 libc ctype; `search_candidates` checks the same). Otherwise titles only.
 */
export const hasTextRun = (q: string): boolean => /[\p{Alphabetic}\p{Nd}]{3}/u.test(q);

/**
 * A page of results. `textSearched`: whether document text was searched for this `q` (`hasTextRun`;
 * false: titles only, so a client can say "type one more character to search in document text").
 */
export const SearchPage = page(SearchItem).extend({ textSearched: z.boolean() });
export type SearchPage = z.infer<typeof SearchPage>;

/** `POST /api/items/resolve`: 1–100 ids, duplicates allowed. */
export const ResolveBody = z.strictObject({ ids: z.array(z.uuid()).min(1).max(100) });
export type ResolveBody = z.infer<typeof ResolveBody>;

export const ResolveStatus = z.enum(['ok', 'trashed', 'archived', 'no_access', 'purged']);
export type ResolveStatus = z.infer<typeof ResolveStatus>;

/** `type`, `title` and `spaceId` only for `ok`, `archived` and `trashed` (the reader is a member). */
export const ResolvedItem = z.discriminatedUnion('status', [
  z.strictObject({
    id: z.uuid(),
    status: z.enum(['ok', 'archived', 'trashed']),
    type: SearchItemType,
    title: z.string(),
    spaceId: z.uuid(),
  }),
  z.strictObject({ id: z.uuid(), status: z.enum(['no_access', 'purged']) }),
]);
export type ResolvedItem = z.infer<typeof ResolvedItem>;

/** The answer, one entry per requested id in the input order. */
export const ResolveResult = z.object({ items: z.array(ResolvedItem) });
export type ResolveResult = z.infer<typeof ResolveResult>;
