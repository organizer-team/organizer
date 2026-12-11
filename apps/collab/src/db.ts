import type { DB, SpaceRole } from '@organizer/db';
import { sql, type Kysely } from 'kysely';

/**
 * The only database access of the co-editing server: the SECURITY DEFINER functions collab_* of
 * db/schema.sql, run as organizer_collab (no table privileges, never `app.user_id`; ADR-018).
 */
export interface CollabStore {
  resolveUser(sub: string): Promise<string | null>;
  checkAccess(userId: string, docId: string): Promise<SpaceRole | null>;
  /** The stored Yjs state, null if never stored. Throws NotFoundError for a missing or trashed document. */
  loadDocument(docId: string): Promise<Uint8Array | null>;
  storeDocument(
    docId: string,
    ydoc: Uint8Array,
    content: unknown[],
    plainText: string,
  ): Promise<void>;
  createCheckpoint(
    docId: string,
    createdBy: string | null,
    contributorIds: string[],
    restoredFromVersion?: number,
  ): Promise<number>;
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
 * collab_create_checkpoint refused the initiator or a contributor as not a member of the space
 * (22023, e.g. removed meanwhile).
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
      const { rows } = await sql<{ ydoc: Buffer | null }>`
        select collab_load_document(${docId}::uuid) as ydoc`
        .execute(db)
        .catch(mapError);
      const ydoc = rows[0]?.ydoc ?? null;
      return ydoc === null ? null : new Uint8Array(ydoc);
    },
    async storeDocument(docId, ydoc, content, plainText) {
      await sql`select collab_store_document(${docId}::uuid, ${Buffer.from(ydoc)},
                                             ${JSON.stringify(content)}::jsonb, ${plainText}::text)`
        .execute(db)
        .catch(mapError);
    },
    async createCheckpoint(docId, createdBy, contributorIds, restoredFromVersion) {
      const { rows } = await sql<{ version: number }>`
        select collab_create_checkpoint(${docId}::uuid, ${createdBy}::uuid,
                                        ${contributorIds}::uuid[],
                                        ${restoredFromVersion ?? null}::int) as version`
        .execute(db)
        .catch((err: unknown) => {
          if ((err as { code?: unknown }).code === '22023') throw new NotMemberError();
          return mapError(err);
        });
      return rows[0]!.version;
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
