import { z } from 'zod';

/** Kinds of change notifications on `GET /api/stream`. */
export const ChangeKind = z.enum([
  'area',
  'document',
  'task',
  'event',
  'space',
  'member',
  'invite',
]);
export type ChangeKind = z.infer<typeof ChangeKind>;

export const ChangeOp = z.enum(['created', 'updated', 'deleted', 'restored']);
export type ChangeOp = z.infer<typeof ChangeOp>;

const changeTypes = ChangeKind.options.flatMap((k) =>
  ChangeOp.options.map((o) => `${k}.${o}` as `${ChangeKind}.${ChangeOp}`),
);

/** `<kind>.<op>`, e.g. `task.updated`. */
export const ChangeType = z.enum(
  changeTypes as [`${ChangeKind}.${ChangeOp}`, ...`${ChangeKind}.${ChangeOp}`[]],
);
export type ChangeType = z.infer<typeof ChangeType>;

/**
 * A change in a space; carries no entity data (the client refetches). `id` is the object id, the
 * member's user id (`member.*`) or the invite id (`invite.*`); `version` is null for members and invites.
 */
export const ChangeMessage = z.object({
  type: ChangeType,
  id: z.uuid(),
  spaceId: z.uuid(),
  version: z.number().int().nullable(),
});
export type ChangeMessage = z.infer<typeof ChangeMessage>;

/** One Server-Sent Events message of `GET /api/stream` (the JSON of a `data:` line). */
export const StreamMessage = z.union([
  /** First message of every stream: refetch the visible screens. */
  z.object({ type: z.literal('ready') }),
  /** The server's database listener reconnected; notifications may be lost: refetch. */
  z.object({ type: z.literal('resync') }),
  /** The user lost access to the space (removed, or the space was trashed). */
  z.object({ type: z.literal('access_revoked'), spaceId: z.uuid() }),
  /** The access token expired; the stream ends. Reconnect with a fresh token. */
  z.object({ type: z.literal('token_expired') }),
  ChangeMessage,
]);
export type StreamMessage = z.infer<typeof StreamMessage>;
