import type { DB } from '@organizer/db';
import type { RevisionKind } from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { ApiError, editConflict, invalidPosition, notFound } from '../errors.js';
import { isValidPosition } from './position.js';
import { lockLive, parentColumn, requireAreaIn, TABLE, type Kind, type RowOf } from './store.js';

/**
 * History (H1–H4): mapping of the `revisions` table to the API. The revision snapshot is turned into
 * the object's API shape by the routes' mappers (toArea, …), so it never exposes content, ydoc,
 * plain_text or search.
 */

/** M2: `restore` if `restored_from` is set; `checkpoint` for source checkpoint/manual; else `edit`. */
export function revisionKind(restoredFrom: number | null, source: string): RevisionKind {
  if (restoredFrom !== null) return 'restore';
  if (source === 'checkpoint' || source === 'manual') return 'checkpoint';
  return 'edit';
}

const COMMON = { title: 'title', position: 'position', deleted_at: 'deletedAt' } as const;

/**
 * Database column → API field, per kind (M3). `deletedAt` (trash, untrash) and, for documents,
 * `content` (a checkpoint) have no field in the object but are kept: they say what the revision
 * did. Columns not listed (labels, links, color, …: not exposed by the API) are dropped.
 */
export const COLUMN_FIELDS: Record<Kind, Readonly<Record<string, string>>> = {
  area: { ...COMMON, parent_id: 'parentId' },
  document: { ...COMMON, area_id: 'areaId', content: 'content' },
  task: {
    ...COMMON,
    area_id: 'areaId',
    description: 'description',
    status: 'status',
    completed_at: 'completedAt',
    due_at: 'dueAt',
    priority: 'priority',
  },
  event: {
    ...COMMON,
    area_id: 'areaId',
    description: 'description',
    start_at: 'startsAt',
    end_at: 'endsAt',
    all_day: 'allDay',
    location: 'location',
    timezone: 'timezone',
  },
};

/** Column names → API field names (unknown columns dropped, duplicates removed, order kept). */
export function apiFields(kind: Kind, columns: readonly string[]): string[] {
  const map = COLUMN_FIELDS[kind];
  const out: string[] = [];
  for (const c of columns) {
    const f = map[c];
    if (f !== undefined && !out.includes(f)) out.push(f);
  }
  return out;
}

/** A `revisions` row as the history routes read it. */
export interface RevisionRow {
  version: number;
  author_ids: string[];
  changed_fields: string[];
  created_at: Date;
  source: string;
  restored_from: number | null;
  snapshot: Record<string, unknown>;
}

/** The summary of a revision in API form (without the snapshot). */
export function toSummary(kind: Kind, r: RevisionRow) {
  return {
    version: r.version,
    authorIds: r.author_ids,
    changedFields: apiFields(kind, r.changed_fields),
    createdAt: new Date(r.created_at).toISOString(),
    kind: revisionKind(r.restored_from, r.source),
  };
}

/** Revisions of an object, newest first, below version `before` (if given). RLS: any member. */
export async function listRevisions(
  trx: Transaction<DB>,
  kind: Kind,
  id: string,
  before: number | undefined,
  limit: number,
): Promise<RevisionRow[]> {
  const { rows } = await sql<RevisionRow>`
    select version, author_ids, changed_fields, created_at, source, restored_from, snapshot
      from revisions
     where entity_type = ${kind}::entity_type and entity_id = ${id}
       ${before === undefined ? sql`` : sql`and version < ${before}`}
     order by version desc
     limit ${limit}`.execute(trx);
  return rows;
}

/** One revision of an object, or 404. */
export async function getRevision(
  trx: Transaction<DB>,
  kind: Kind,
  id: string,
  version: number,
): Promise<RevisionRow> {
  const { rows } = await sql<RevisionRow>`
    select version, author_ids, changed_fields, created_at, source, restored_from, snapshot
      from revisions
     where entity_type = ${kind}::entity_type and entity_id = ${id} and version = ${version}`.execute(
    trx,
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

/**
 * Restore version `version` as a new version (H2, M1, M4), in the caller's transaction: the row is
 * locked; `baseVersion` above the current version is 422, below it 409 conflict (every API field
 * changed since `baseVersion`; nothing changes); an unknown version is 404 (checked first). The snapshot's parent must
 * be a live area of the same space when it differs from the current one (409 parent_trashed, 422
 * cross_space, like a move; a cycle is 422 from the database), its position a valid key (400
 * invalid_position). `restore_revision` raises 42501 (403) for a viewer. If the snapshot equals the
 * current state nothing is written and the current row is returned. Documents: metadata only (title,
 * area, position); content, Yjs state and `has_unversioned_changes` are never touched (content is
 * restored through the co-editing server, ADR-018).
 */
export async function restoreVersion<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  version: number,
  baseVersion: number,
  toApi: (row: RowOf[K]) => unknown,
): Promise<RowOf[K]> {
  const row = await lockLive(trx, kind, id);
  const rev = await getRevision(trx, kind, id, version); // unknown version: 404 before any conflict
  if (baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (baseVersion < row.version) {
    const { rows } = await sql<{ f: string[] }>`
      select changed_fields_since(${id}, ${baseVersion}) as f`.execute(trx);
    const fields = apiFields(kind, rows[0]?.f ?? []);
    // Only fields the API does not expose changed: still a conflict, reported as `version`.
    throw editConflict(toApi(row), fields.length > 0 ? fields : ['version']);
  }
  const col = parentColumn(kind);
  const parent = rev.snapshot[col];
  const position = rev.snapshot.position;
  if (typeof parent !== 'string') throw notFound(); // a space's revision: never restored here
  if (typeof position !== 'string' || !isValidPosition(position)) throw invalidPosition();
  if (parent !== (row as unknown as Record<string, unknown>)[col]) {
    await requireAreaIn(trx, row.space_id, parent);
  }
  await sql`select restore_revision(${kind}::entity_type, ${id}, ${version})`.execute(trx);
  const { rows } = await sql<RowOf[K]>`
    select * from ${sql.table(TABLE[kind])} where id = ${id}`.execute(trx);
  return rows[0]!;
}
