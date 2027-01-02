import { z } from 'zod';
import { ListQuery, ParaRole, RegistryEntity, page } from './content.js';

// Space trash (`GET /api/spaces/:spaceId/trash`, `POST /api/spaces/:spaceId/trash/empty`) (Stage 2a).

export const TrashQuery = ListQuery.extend({
  paraRole: ParaRole.optional(),
});
export type TrashQuery = z.infer<typeof TrashQuery>;

export const TrashResponse = page(RegistryEntity);
export type TrashResponse = z.infer<typeof TrashResponse>;

export const EmptyTrashResponse = z.object({
  deletedCount: z.number().int().min(0),
});
export type EmptyTrashResponse = z.infer<typeof EmptyTrashResponse>;
