import type { DB } from '@organizer/db';
import type { RevisionKind } from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { ApiError, editConflict, invalidPosition, notFound } from '../errors.js';
import { isValidPosition } from './position.js';
import {
  isItemKind,
  lockLive,
  parentFolderOf,
  requireFolderIn,
  TABLE,
  type Kind,
  type RowOf,
} from './store.js';

/**
 * History (H1–H4): mapping of the `revisions` table to the API. The revision snapshot is turned into
 * the object's API shape by the routes' mappers (toDocument, …), so it never exposes content, ydoc,
 * plain_text or search.
 */

/** M2: `restore` if `restored_from` is set; `checkpoint` for source checkpoint/manual; else `edit`. */
export function revisionKind(restoredFrom: number | null, source: string): RevisionKind {
  if (restoredFrom !== null) return 'restore';
  if (source === 'checkpoint' || source === 'manual') return 'checkpoint';
  return 'edit';
}

const COMMON = {
  // a type change (0010): its revision names the kind (the new kind's snapshot)
  kind: 'kind',
  title: 'title',
  position: 'position',
  home: 'home',
  folder_id: 'folderId',
  deleted_at: 'deletedAt',
  archived_at: 'archivedAt',
} as const;

/**
 * Database column → API field, per kind (M3). `deletedAt` (trash, untrash) and, for documents,
 * `content` (a checkpoint) have no field in the object but are kept: they say what the revision
 * did. Columns not listed (labels, is_pinned, …: not exposed by the API) are dropped.
 */
export const COLUMN_FIELDS: Record<Kind, Readonly<Record<string, string>>> = {
  project: {
    title: 'title',
    description: 'description',
    deadline: 'deadline',
    status: 'status',
    completed_at: 'completedAt',
    position: 'position',
    deleted_at: 'deletedAt',
    archived_at: 'archivedAt',
  },
  area: {
    title: 'title',
    description: 'description',
    position: 'position',
    deleted_at: 'deletedAt',
    archived_at: 'archivedAt',
  },
  folder: {
    title: 'title',
    parent_id: 'parentId',
    position: 'position',
    deleted_at: 'deletedAt',
    archived_at: 'archivedAt',
  },
  document: { ...COMMON, content: 'content' },
  task: {
    ...COMMON,
    description: 'description',
    status: 'status',
    completed_at: 'completedAt',
    // never in changed_fields (meta_changed_fields excludes it, it moves with status)
    completed_by: 'completedBy',
    due_date: 'dueDate',
    assignee_id: 'assigneeId',
    priority: 'priority',
    repeat_rule: 'repeatRule',
    repeat_start: 'repeatStart',
    repeat_mode: 'repeatMode',
  },
  // start_at, end_at, recurrence_end_at are derived and never in changed_fields (para-model g)
  event: {
    ...COMMON,
    description: 'description',
    all_day: 'allDay',
    start_local: 'startLocal',
    end_local: 'endLocal',
    start_date: 'startDate',
    end_date: 'endDate',
    timezone: 'timezone',
    rrule: 'rrule',
    exceptions: 'exceptions',
    location: 'location',
  },
  // inbox entries (0009): home and folder never change (always the Inbox)
  inbox: {
    kind: 'kind',
    home: 'home',
    title: 'title',
    description: 'description',
    deleted_at: 'deletedAt',
    archived_at: 'archivedAt',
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
  /** The snapshot's kind (`revisions.entity_type`); absent in container history rows (their own kind). */
  entity_type?: Kind;
}

/** The summary of a revision in API form (without the snapshot). */
export function toSummary(kind: Kind, r: RevisionRow) {
  // an item's history lists every kind it had (capture-classify.md 7): each revision in its own kind
  const own = r.entity_type ?? kind;
  return {
    version: r.version,
    authorIds: r.author_ids,
    changedFields: apiFields(own, r.changed_fields),
    createdAt: new Date(r.created_at).toISOString(),
    kind: revisionKind(r.restored_from, r.source),
    entityKind: own,
    // a "Save version" (manual checkpoint) is marked; absent for every other revision (a collab
    // content restore is also written with an initiator, source 'manual', but has restored_from)
    ...(r.source === 'manual' && r.restored_from === null ? { manual: true as const } : {}),
  };
}

/**
 * The text of document `id` as of `version` (the version preview of the history panel): the content
 * of the latest revision at or before it that has content, `[]` if there is none (never
 * checkpointed). The revision `version` itself must exist (404). RLS: any member.
 */
export async function documentContentAt(
  trx: Transaction<DB>,
  id: string,
  version: number,
): Promise<unknown[]> {
  await getRevision(trx, 'document', id, version);
  const { rows } = await sql<{ content: unknown[] }>`
    select content from revisions
     where entity_type = 'document' and entity_id = ${id} and version <= ${version}
       and content is not null
     order by version desc
     limit 1`.execute(trx);
  return rows[0]?.content ?? [];
}

/**
 * Revisions of an object, newest first, below version `before` (if given). `kind` null: every kind
 * of the id (an item's history across type changes, capture-classify.md 7; one version line per id,
 * ADR-035). RLS: any member (also the revisions of a kind the item no longer has).
 */
export async function listRevisions(
  trx: Transaction<DB>,
  kind: Kind | null,
  id: string,
  before: number | undefined,
  limit: number,
): Promise<RevisionRow[]> {
  const { rows } = await sql<RevisionRow>`
    select version, author_ids, changed_fields, created_at, source, restored_from, snapshot,
           entity_type::text as entity_type
      from revisions
     where entity_id = ${id}
       ${kind === null ? sql`` : sql`and entity_type = ${kind}::entity_type`}
       ${before === undefined ? sql`` : sql`and version < ${before}`}
     order by version desc
     limit ${limit}`.execute(trx);
  return rows;
}

/** One revision of an object, or 404. `kind` null: of any kind (an item's history, see `listRevisions`). */
export async function getRevision(
  trx: Transaction<DB>,
  kind: Kind | null,
  id: string,
  version: number,
): Promise<RevisionRow> {
  const { rows } = await sql<RevisionRow>`
    select version, author_ids, changed_fields, created_at, source, restored_from, snapshot,
           entity_type::text as entity_type
      from revisions
     where entity_id = ${id} and version = ${version}
       ${kind === null ? sql`` : sql`and entity_type = ${kind}::entity_type`}`.execute(trx);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/**
 * Restore version `version` as a new version (H2, M1, M4), in the caller's transaction: the row is
 * locked; `baseVersion` above the current version is 422, below it 409 conflict (every API field
 * changed since `baseVersion`; nothing changes); an unknown version is 404 (checked first). The
 * snapshot's folder (documents: `folder_id`; folders: `parent_id`; a task or event snapshot from a
 * folder, before 0008, restores into Tasks / the Calendar), when it differs from the current one and
 * is visible, must be a live folder of the same space (409 parent_trashed, 422 cross_space, like a
 * move). A snapshot folder that is not visible (deleted forever, or in a space the user cannot see:
 * indistinguishable) is replaced by `restore_revision`: an item goes to the Inbox (`movedToInbox`), a
 * folder to the Resources root (`movedToRoot`); both flags are read from the restored row. Its position
 * must be a valid key (400 invalid_position). `restore_revision` raises 42501 (403) for a viewer. If the
 * snapshot equals the current state nothing is written and the current row is returned. Documents:
 * metadata only (title, home, folder, position); content, Yjs state and `has_unversioned_changes` are
 * never touched (content is restored through the co-editing server, ADR-018). `beforeRestore` runs after
 * every check, right before `restore_revision`, in the same transaction.
 */
export async function restoreVersion<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  version: number,
  baseVersion: number,
  toApi: (row: RowOf[K]) => unknown,
  beforeRestore?: (rev: RevisionRow) => Promise<void>,
): Promise<{ row: RowOf[K]; movedToInbox: boolean; movedToRoot: boolean }> {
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
  // tasks and events have no folder (0008): a snapshot from a folder restores into the kind's home
  // (restore_revision), never checked or reported as moved
  const folderKey = kind === 'folder' ? 'parent_id' : kind === 'document' ? 'folder_id' : null;
  const folder = folderKey === null ? null : (rev.snapshot[folderKey] ?? null);
  const position = rev.snapshot.position;
  if (folder !== null && typeof folder !== 'string') throw notFound();
  if (typeof position !== 'string' || !isValidPosition(position)) throw invalidPosition();
  if (folder !== null && folder !== parentFolderOf(kind, row)) {
    const { rows } = await sql<{ id: string }>`select id from folders where id = ${folder}`.execute(
      trx,
    );
    if (rows.length > 0) await requireFolderIn(trx, row.space_id, folder);
  }
  // e.g. events: the derived instants of the snapshot, written first so the new revision has them
  if (beforeRestore) await beforeRestore(rev);
  await sql`select restore_revision(${kind}::entity_type, ${id}, ${version})`.execute(trx);
  const taskAggs =
    kind === 'task'
      ? sql`, (select count(*)::int from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as completions_count,
              (select max(c.occurred_at) from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as last_completed_at`
      : sql``;
  const { rows } = isItemKind(kind)
    ? await sql<RowOf[K]>`
        select t.*, e.title, e.description ${taskAggs} from ${sql.table(TABLE[kind])} t
          join entities e on e.id = t.id
         where t.id = ${id}`.execute(trx)
    : await sql<RowOf[K]>`
        select * from ${sql.table(TABLE[kind])} where id = ${id}`.execute(trx);
  const restored = rows[0]!;
  // the snapshot had a folder, the restored row has none: restore_revision replaced a gone folder
  const lost = folder !== null && parentFolderOf(kind, restored) === null;
  return {
    row: restored,
    movedToInbox: lost && isItemKind(kind),
    movedToRoot: lost && kind === 'folder',
  };
}

/**
 * One row of a container's history (projects, areas, folders): a revision (`src` 0) or a `link_log`
 * entry (`src` 1) that names the container as owner or target. `at` is `created_at` as fixed-width
 * UTC text with microseconds (the exact cursor key); `n` is the version or the log id.
 */
export interface HistoryRow extends RevisionRow {
  src: 0 | 1;
  n: string;
  at: string;
  op: 'linked' | 'unlinked' | null;
  t_type: 'project' | 'area' | 'document' | 'task' | 'event' | 'inbox' | null;
  t_id: string | null;
  log_by: string | null;
}

/** The merged sort key of a history row: `[at, src, n]` (newest first). */
export type HistoryKey = readonly [string, number, number];

/**
 * History of a project, area or folder (para-model g): its revisions and the `link_log` entries where
 * it is the owner or the target (a project ↔ area change appears in both), newest first by
 * `created_at`, then link entries before revisions of the same instant, then the higher version or log
 * id. `before` is the sort key of the last row of the previous page. RLS: any member.
 */
export async function listHistory(
  trx: Transaction<DB>,
  kind: 'project' | 'area' | 'folder',
  id: string,
  before: HistoryKey | undefined,
  limit: number,
): Promise<HistoryRow[]> {
  const at = (col: string) =>
    sql`to_char(${sql.ref(col)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const { rows } = await sql<HistoryRow>`
    select x.* from (
      select 0 as src, r.version::bigint as n, r.created_at, ${at('r.created_at')} as at,
             r.version, r.author_ids, r.changed_fields, r.source::text as source, r.restored_from,
             '{}'::jsonb as snapshot, null::text as op, null::text as t_type, null::uuid as t_id,
             null::uuid as log_by
        from revisions r
       where r.entity_type = ${kind}::entity_type and r.entity_id = ${id}
      union all
      select 1, l.id, l.created_at, ${at('l.created_at')}, null, '{}', '{}', null, null, '{}'::jsonb,
             l.op,
             case when l.owner_id = ${id} then l.target_type else l.owner_type end::text,
             case when l.owner_id = ${id} then l.target_id else l.owner_id end,
             l.created_by
        from link_log l
       where l.owner_id = ${id} or l.target_id = ${id}
    ) x
    ${
      before === undefined
        ? sql``
        : sql`where (x.created_at, x.src, x.n) < (${before[0]}::timestamptz, ${before[1]}, ${before[2]}::bigint)`
    }
    order by x.created_at desc, x.src desc, x.n desc
    limit ${limit}`.execute(trx);
  return rows;
}

/** A history row in API form: a revision summary or a link entry (`HistoryEntry`). */
export function toHistoryEntry(kind: Kind, r: HistoryRow) {
  if (Number(r.src) === 0) return toSummary(kind, r);
  return {
    kind: 'link' as const,
    op: r.op!,
    target: { type: r.t_type!, id: r.t_id! },
    authorIds: r.log_by === null ? [] : [r.log_by],
    createdAt: new Date(r.created_at).toISOString(),
    logId: Number(r.n),
  };
}

/** The cursor key of a history row. */
export const historyKey = (r: HistoryRow): HistoryKey => [r.at, Number(r.src), Number(r.n)];
