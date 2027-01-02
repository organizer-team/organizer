import { z } from 'zod';
import {
  ListQuery,
  ParaRole,
  RevisionEntityType,
  RevisionOp,
  RevisionSource,
  Timestamp,
  page,
} from './content.js';

// Space activity feed (`GET /api/spaces/:spaceId/activity`) for unified `registry` schema (Stage 2a).

export const ActivityEntry = z.object({
  id: z.string(),
  spaceId: z.uuid(),
  entityType: RevisionEntityType,
  entityId: z.uuid(),
  version: z.number().int(),
  op: RevisionOp,
  source: RevisionSource,
  changedFields: z.array(z.string()),
  actorId: z.uuid().nullable(),
  createdAt: Timestamp,
  restoredFrom: z.number().int().nullable(),
  undidVersion: z.number().int().nullable(),
  title: z.string().nullable().optional(),
  paraRole: ParaRole.nullable().optional(),
});
export type ActivityEntry = z.infer<typeof ActivityEntry>;

export const ActivityQuery = ListQuery.extend({
  entityType: RevisionEntityType.optional(),
  entityId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  op: RevisionOp.optional(),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

export const ActivityResponse = page(ActivityEntry);
export type ActivityResponse = z.infer<typeof ActivityResponse>;
