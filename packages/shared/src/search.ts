import { z } from 'zod';
import { ListQuery, ParaRole, Timestamp, page } from './content.js';

// Space search (`GET /api/search`) for unified `registry` schema (Stage 2a).

export const SearchQuery = ListQuery.extend({
  q: z.string().trim().min(1).max(200),
  spaceId: z.uuid().optional(),
  paraRole: ParaRole.optional(),
  isTask: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasEvent: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasDoc: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchHit = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  paraRole: ParaRole,
  title: z.string(),
  snippet: z.string().nullable(),
  isTask: z.boolean(),
  hasEvent: z.boolean(),
  hasDoc: z.boolean(),
  archivedAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchResponse = page(SearchHit);
export type SearchResponse = z.infer<typeof SearchResponse>;
