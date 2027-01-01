import { z } from 'zod';

/** Kinds of change notifications on `GET /api/stream`. */
export const ChangeKind = z.enum([
  'project',
  'area',
  'folder',
  'document',
  'task',
  'event',
  'inbox',
  'link',
  'space',
  'member',
  'invite',
]);
export type ChangeKind = z.infer<typeof ChangeKind>;

export const ChangeOp = z.enum(['created', 'updated', 'deleted', 'restored']);
export type ChangeOp = z.infer<typeof ChangeOp>;

/** The kinds that can be archived (ADR-021): the seven content kinds (0009: inbox entries). */
export const ArchivableKind = z.enum([
  'project',
  'area',
  'folder',
  'document',
  'task',
  'event',
  'inbox',
]);
export type ArchivableKind = z.infer<typeof ArchivableKind>;

/** Archive ops (para-model h): `archived_at` null → set (`archived`), set → null (`unarchived`). */
export const ArchiveOp = z.enum(['archived', 'unarchived']);
export type ArchiveOp = z.infer<typeof ArchiveOp>;

type ChangeTypeName = `${ChangeKind}.${ChangeOp}` | `${ArchivableKind}.${ArchiveOp}`;

const changeTypes: ChangeTypeName[] = [
  ...ChangeKind.options.flatMap((k) => ChangeOp.options.map((o) => `${k}.${o}` as const)),
  ...ArchivableKind.options.flatMap((k) => ArchiveOp.options.map((o) => `${k}.${o}` as const)),
];

/** `<kind>.<op>`, e.g. `task.updated`, `folder.archived`. */
export const ChangeType = z.enum(changeTypes as [ChangeTypeName, ...ChangeTypeName[]]);
export type ChangeType = z.infer<typeof ChangeType>;

/**
 * A change in a space; carries no entity data (the client refetches). `id` is the object id, the
 * link id (`link.*`: created, updated, deleted), the member's user id (`member.*`) or the invite id
 * (`invite.*`); `version` is null for links, members and invites.
 */
export const ChangeMessage = z.object({
  type: ChangeType,
  id: z.uuid(),
  spaceId: z.uuid(),
  version: z.number().int().nullable(),
});
export type ChangeMessage = z.infer<typeof ChangeMessage>;

/**
 * The text of a document was stored by the co-editing server (`apps/collab`, ADR-018); sent to every
 * member of the space, viewers included. Client contract: mark the document stale and refetch it at
 * most every ~5 s, and only while it is visible.
 */
export const DocumentContentMessage = z.object({
  type: z.literal('document.content'),
  id: z.uuid(),
  spaceId: z.uuid(),
  /** `documents.content_updated_at` (ISO 8601, UTC). */
  contentUpdatedAt: z.iso.datetime(),
});
export type DocumentContentMessage = z.infer<typeof DocumentContentMessage>;

/**
 * An item changed its kind (capture-classify.md 8; `change_item_kind`, also a cross-kind version
 * restore): the only message of a type change (no `<old>.deleted`, no `<new>.created`). `kind` is the
 * new kind, `version` the entity version. Client contract: refetch the visible lists and counts; an open
 * view of that id re-resolves its kind (same id, same URL).
 */
export const EntityKindChangedMessage = z.object({
  type: z.literal('entity.kind_changed'),
  id: z.uuid(),
  spaceId: z.uuid(),
  kind: z.enum(['inbox', 'document', 'task', 'event']),
  version: z.number().int(),
});
export type EntityKindChangedMessage = z.infer<typeof EntityKindChangedMessage>;

/** A change in a task's journal (`task_log`, ADR-041). */
export const TaskLogMessage = z.object({
  type: z.enum(['task_log.created', 'task_log.updated', 'task_log.deleted']),
  spaceId: z.uuid(),
  taskId: z.uuid(),
  entryId: z.uuid(),
});
export type TaskLogMessage = z.infer<typeof TaskLogMessage>;

/**
 * A notification on the database channel `organizer_changes`: a change, a document content store, a
 * type change or a task log change.
 */
export const LiveNotification = z.union([
  ChangeMessage,
  DocumentContentMessage,
  EntityKindChangedMessage,
  TaskLogMessage,
]);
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
  DocumentContentMessage,
  EntityKindChangedMessage,
  TaskLogMessage,
]);
export type StreamMessage = z.infer<typeof StreamMessage>;
