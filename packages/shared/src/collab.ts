import { z } from 'zod';

/**
 * Contracts of the co-editing server (`apps/collab`, Hocuspocus; ADR-018): document names and the
 * stateless messages sent over a document's connection.
 */

/** Prefix of a co-edited document's name: `document:<uuid>`. */
export const DOCUMENT_NAME_PREFIX = 'document:';

const Uuid = z.uuid();

/** The Hocuspocus document name of document `id` (`document:<uuid>`, lower case). */
export function documentName(id: string): string {
  if (!Uuid.safeParse(id).success) throw new Error('document id must be a UUID');
  return `${DOCUMENT_NAME_PREFIX}${id.toLowerCase()}`;
}

/**
 * The document id of a name `document:<uuid>` (returned in lower case), or null for any other name
 * (other prefix, not a UUID, extra characters).
 */
export function parseDocumentName(name: string): string | null {
  if (!name.startsWith(DOCUMENT_NAME_PREFIX)) return null;
  const id = name.slice(DOCUMENT_NAME_PREFIX.length);
  return Uuid.safeParse(id).success ? id.toLowerCase() : null;
}

/** Stateless request: create a checkpoint ("Save version") now. Editor or owner. */
export const CheckpointRequest = z.object({ type: z.literal('checkpoint') });
/**
 * Stateless request: restore the content the document had at `version` (the latest content
 * revision at or before it; a metadata-only version restores the content valid then) into the live
 * document. Editor or owner; fails with `others_connected` while another user is connected to the
 * document, `not_found` for a version below 1, above the current one (or above 2^31-1), or before any content.
 */
export const RestoreRequest = z.object({
  type: z.literal('restore'),
  version: z.number().int().positive().max(2_147_483_647), // a PostgreSQL int
});
/** A stateless message a client sends (JSON string). */
export const CollabRequest = z.discriminatedUnion('type', [CheckpointRequest, RestoreRequest]);
export type CollabRequest = z.infer<typeof CollabRequest>;

/** Error codes of a stateless request. */
export const CollabErrorCode = z.enum([
  /**
   * The connection is read-only (a viewer; checked before the message is parsed, so any message), or
   * the requester or a contributor lost membership during the checkpoint or restore.
   */
  'forbidden',
  /**
   * Restore: the version is below 1, above the current one (or above 2^31-1), or has no content at or before it; or
   * the document is gone or in the trash.
   */
  'not_found',
  /** Restore: another user has a connection open on the document. */
  'others_connected',
  /** Not JSON, an unknown `type`, or a malformed request (editors and owners only; a viewer gets `forbidden`). */
  'unknown_message',
  /** The server failed (details only in its log); the request can be retried. */
  'internal',
]);
export type CollabErrorCode = z.infer<typeof CollabErrorCode>;

/** A stateless reply of the server, sent only to the requesting connection (JSON string). */
export const CollabReply = z.discriminatedUnion('type', [
  /**
   * `version`: the new version, or the current one if nothing changed since the last checkpoint;
   * `created`: whether a revision was written (false: no changes since the last version, or archived).
   */
  z.object({
    type: z.literal('checkpoint_done'),
    version: z.number().int(),
    created: z.boolean(),
  }),
  /** `version`: the version created by the restore. */
  z.object({ type: z.literal('restore_done'), version: z.number().int() }),
  z.object({ type: z.literal('error'), code: CollabErrorCode }),
]);
export type CollabReply = z.infer<typeof CollabReply>;
