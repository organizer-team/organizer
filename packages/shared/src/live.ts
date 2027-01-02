import { z } from 'zod';

/** Kinds of change notifications on `GET /api/stream` (Stage 2a). */
export const ChangeKind = z.enum([
  'registry',
  'calendar',
  'task_status',
  'task_instance',
  'link',
  'space',
  'member',
  'invite',
]);
export type ChangeKind = z.infer<typeof ChangeKind>;

export const ChangeOp = z.enum(['created', 'updated', 'deleted', 'restored']);
export type ChangeOp = z.infer<typeof ChangeOp>;

/** The kinds that can be archived (`registry`). */
export const ArchivableKind = z.enum(['registry']);
export type ArchivableKind = z.infer<typeof ArchivableKind>;

export const ArchiveOp = z.enum(['archived', 'unarchived']);
export type ArchiveOp = z.infer<typeof ArchiveOp>;

type ChangeTypeName = `${ChangeKind}.${ChangeOp}` | `${ArchivableKind}.${ArchiveOp}`;

const changeTypes: ChangeTypeName[] = [
  ...ChangeKind.options.flatMap((k) => ChangeOp.options.map((o) => `${k}.${o}` as const)),
  ...ArchivableKind.options.flatMap((k) => ArchiveOp.options.map((o) => `${k}.${o}` as const)),
];

/** `<kind>.<op>`, e.g. `registry.updated`, `calendar.created`, `task_instance.updated`. */
export const ChangeType = z.enum(changeTypes as [ChangeTypeName, ...ChangeTypeName[]]);
export type ChangeType = z.infer<typeof ChangeType>;

/**
 * A change in a space; carries no entity data (the client refetches).
 * `version` is present for versioned tables (`registry`, `spaces`, `task_instances`) and
 * null/omitted for hard deletes or unversioned tables (`calendar`, `task_status`, `link`, `member`, `invite`).
 */
export const ChangeMessage = z.object({
  type: ChangeType,
  id: z.uuid(),
  spaceId: z.uuid(),
  version: z.number().int().nullable().optional(),
});
export type ChangeMessage = z.infer<typeof ChangeMessage>;

/**
 * The text of a registry document was stored by the co-editing server (`apps/collab`).
 * Sent to every member of the space, viewers included.
 */
export const RegistryContentMessage = z.object({
  type: z.literal('registry.content'),
  id: z.uuid(),
  spaceId: z.uuid(),
  /** `registry.content_updated_at` (ISO 8601, UTC). */
  contentUpdatedAt: z.iso.datetime(),
});
export type RegistryContentMessage = z.infer<typeof RegistryContentMessage>;

/** A notification on the database channel `organizer_changes`. */
export const LiveNotification = z.union([ChangeMessage, RegistryContentMessage]);
export type LiveNotification = z.infer<typeof LiveNotification>;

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
  RegistryContentMessage,
]);
export type StreamMessage = z.infer<typeof StreamMessage>;
