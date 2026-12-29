import type { DB, SpaceRole } from '@organizer/db';
import { sql, type Kysely } from 'kysely';

/**
 * The only database access of the co-editing server: the SECURITY DEFINER functions collab_* of
 * db/schema.sql, run as organizer_collab (no table privileges, never `app.user_id`; ADR-018).
 */
export interface CollabStore {
  resolveUser(sub: string): Promise<string | null>;
  checkAccess(userId: string, docId: string): Promise<SpaceRole | null>;
  /**
   * The stored Yjs state (null if never stored) and the document's space; for a document never stored
   * by collab (state null, e.g. created by a type change) also its block tree `content` (else null),
   * to seed the Yjs state from. Throws NotFoundError for a missing, trashed or dormant document.
   */
  loadDocument(
    docId: string,
  ): Promise<{ state: Uint8Array | null; spaceId: string; content: unknown[] | null }>;
  /**
   * The first Yjs state of a document never stored (collab_seed_document): ydoc only, while it is
   * still null (no version, no revision, no notification; content and the unversioned flag untouched).
   * Returns false when a state was already there (nothing written). NotFoundError for a missing,
   * trashed or dormant document.
   */
  seedDocument(docId: string, ydoc: Uint8Array): Promise<boolean>;
  /**
   * Stores the content (collab_store_document). `editedAt` is the time of the last edit the state
   * contains: an archived document accepts it only if that is not later than its archive time (a
   * final store of edits made before the archive); NotFoundError otherwise.
   */
  storeDocument(
    docId: string,
    ydoc: Uint8Array,
    content: unknown[],
    plainText: string,
    editedAt: Date,
  ): Promise<void>;
  /**
   * collab_create_checkpoint, in one transaction after collab_lock_document_version: `created` is
   * true when the version moved (a revision was written), false when there was nothing to checkpoint
   * (or the document is archived); `version` is the version after the call.
   */
  createCheckpoint(
    docId: string,
    createdBy: string | null,
    contributorIds: string[],
    restoredFromVersion?: number,
  ): Promise<{ version: number; created: boolean }>;
  /**
   * The content of the document as of `version` (collab_load_content_at); NotFoundError for a
   * version below 1 or above the current one, no content at or before it, or a missing document.
   */
  loadContentAt(docId: string, version: number): Promise<unknown[]>;
  ping(): Promise<void>;
}

/** The document does not exist or is in the trash, or the requested version has no content (P0002). */
export class NotFoundError extends Error {
  constructor() {
    super('not found');
    this.name = 'NotFoundError';
  }
}

/**
 * collab_create_checkpoint refused the initiator (`createdBy`) as not a member of the space (22023,
 * e.g. removed meanwhile). Contributors who are not members are dropped by the function, never refused.
 */
export class NotMemberError extends Error {
  constructor() {
    super('not a member');
    this.name = 'NotMemberError';
  }
}

function mapError(err: unknown): never {
  if ((err as { code?: unknown }).code === 'P0002') throw new NotFoundError();
  throw err;
}

export function createCollabStore(db: Kysely<DB>): CollabStore {
  return {
    async resolveUser(sub) {
      const { rows } = await sql<{ id: string | null }>`
        select collab_resolve_user(${sub}) as id`.execute(db);
      return rows[0]?.id ?? null;
    },
    async checkAccess(userId, docId) {
      const { rows } = await sql<{ role: SpaceRole | null }>`
        select collab_check_access(${userId}::uuid, ${docId}::uuid) as role`.execute(db);
      return rows[0]?.role ?? null;
    },
    async loadDocument(docId) {
      const { rows } = await sql<{
        ydoc: Buffer | null;
        space_id: string;
        content: unknown[] | null;
      }>`
        select ydoc, space_id, content from collab_load_document(${docId}::uuid)`
        .execute(db)
        .catch(mapError);
      const row = rows[0];
      if (!row) throw new NotFoundError();
      return {
        state: row.ydoc === null ? null : new Uint8Array(row.ydoc),
        spaceId: row.space_id,
        content: Array.isArray(row.content) ? row.content : null,
      };
    },
    async seedDocument(docId, ydoc) {
      const { rows } = await sql<{ seeded: boolean }>`
        select collab_seed_document(${docId}::uuid, ${Buffer.from(ydoc)}) as seeded`
        .execute(db)
        .catch(mapError);
      return rows[0]?.seeded === true;
    },
    async storeDocument(docId, ydoc, content, plainText, editedAt) {
      await sql`select collab_store_document(${docId}::uuid, ${Buffer.from(ydoc)},
                                             ${JSON.stringify(content)}::jsonb, ${plainText}::text,
                                             ${editedAt.toISOString()}::timestamptz)`
        .execute(db)
        .catch(mapError);
    },
    async createCheckpoint(docId, createdBy, contributorIds, restoredFromVersion) {
      return db
        .transaction()
        .execute(async (trx) => {
          const before = await sql<{ version: number }>`
            select collab_lock_document_version(${docId}::uuid) as version`.execute(trx);
          const { rows } = await sql<{ version: number }>`
            select collab_create_checkpoint(${docId}::uuid, ${createdBy}::uuid,
                                            ${contributorIds}::uuid[],
                                            ${restoredFromVersion ?? null}::int) as version`.execute(
            trx,
          );
          const version = rows[0]!.version;
          return { version, created: version !== before.rows[0]!.version };
        })
        .catch((err: unknown) => {
          if ((err as { code?: unknown }).code === '22023') throw new NotMemberError();
          return mapError(err);
        });
    },
    async loadContentAt(docId, version) {
      const { rows } = await sql<{ content: unknown[] }>`
        select collab_load_content_at(${docId}::uuid, ${version}::int) as content`
        .execute(db)
        .catch((err: unknown) => {
          // a version outside the int range (the request schema already bounds it): no such version
          if ((err as { code?: unknown }).code === '22003') throw new NotFoundError();
          return mapError(err);
        });
      return rows[0]!.content;
    },
    async ping() {
      await sql`select 1`.execute(db);
    },
  };
}
