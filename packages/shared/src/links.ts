import { z } from 'zod';
import { Position, Timestamp } from './content.js';

// Unified entity links and link log (Stage 2a).

export const EntityLink = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  sourceId: z.uuid(),
  targetId: z.uuid(),
  position: z.string(),
  createdBy: z.uuid().nullable(),
  createdAt: Timestamp,
});
export type EntityLink = z.infer<typeof EntityLink>;

export const LinkLogOp = z.enum(['create', 'delete']);
export type LinkLogOp = z.infer<typeof LinkLogOp>;

export const LinkLogEntry = z.object({
  id: z.string(),
  spaceId: z.uuid(),
  linkId: z.uuid(),
  sourceId: z.uuid(),
  targetId: z.uuid(),
  op: LinkLogOp,
  createdBy: z.uuid().nullable(),
  createdAt: Timestamp,
});
export type LinkLogEntry = z.infer<typeof LinkLogEntry>;

export const EntityLinksResponse = z.object({
  links: z.array(EntityLink),
});
export type EntityLinksResponse = z.infer<typeof EntityLinksResponse>;

export const CreateLinkBody = z
  .strictObject({
    sourceId: z.uuid(),
    targetId: z.uuid(),
    position: Position.optional(),
  })
  .refine((b) => b.sourceId !== b.targetId, 'cannot link an entity to itself');
export type CreateLinkBody = z.infer<typeof CreateLinkBody>;

export const BatchLinksBody = z.strictObject({
  links: z.array(CreateLinkBody).min(1).max(200),
});
export type BatchLinksBody = z.infer<typeof BatchLinksBody>;

export const BatchLinksResponse = z.object({
  links: z.array(EntityLink),
});
export type BatchLinksResponse = z.infer<typeof BatchLinksResponse>;

export const PatchLinkBody = z.strictObject({
  position: Position,
});
export type PatchLinkBody = z.infer<typeof PatchLinkBody>;
