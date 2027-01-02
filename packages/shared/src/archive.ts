import { z } from 'zod';
import { ListQuery, ParaRole, RegistryEntity, page } from './content.js';

// Space archive (`GET /api/spaces/:spaceId/archive`) for unified `registry` schema (Stage 2a).

export const ArchiveQuery = ListQuery.extend({
  paraRole: ParaRole.optional(),
});
export type ArchiveQuery = z.infer<typeof ArchiveQuery>;

export const ArchiveResponse = page(RegistryEntity);
export type ArchiveResponse = z.infer<typeof ArchiveResponse>;
