import { z } from 'zod';

/** A member's role in a space, weakest to strongest: viewer, editor, owner. */
export const SpaceRole = z.enum(['owner', 'editor', 'viewer']);
export type SpaceRole = z.infer<typeof SpaceRole>;

/** `GET /api/me`: the signed-in user and their personal space. */
export const MeResponse = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(80),
  email: z.string().min(1),
  /** The token's `email_verified` claim at the last sign-in (missing = false); invites need it. */
  emailVerified: z.boolean(),
  personalSpaceId: z.uuid(),
});
export type MeResponse = z.infer<typeof MeResponse>;

/** One space (top-level area) the user is a member of. */
export const SpaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  role: SpaceRole,
  isPersonal: z.boolean(),
});
export type SpaceSummary = z.infer<typeof SpaceSummary>;

/** `GET /api/spaces`: personal space first, then by name. */
export const SpacesResponse = z.object({ spaces: z.array(SpaceSummary) });
export type SpacesResponse = z.infer<typeof SpacesResponse>;
