import type { DB } from '@organizer/db';
import type { LinkedItemsAction } from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { ApiError, archived, editConflict, forbidden, notFound } from '../errors.js';
import { apiFields } from './history.js';
import {
  appendInResources,
  appendPosition,
  isItemKind,
  lockLive,
  TABLE,
  type ItemKind,
  type Kind,
  type RowOf,
} from './store.js';

/**
 * Archive (ADR-021, para-model c, i.3). The database enforces read only (t1_archived, 409 archived),
 * refuses new links to archived ends (t5_link_check) and runs the project/area archive dialog
 * (`archive_preview`, `archive_container`). Every function runs inside `withUserTx`, so RLS decides
 * visibility (404) and write permission (403: a viewer).
 */

/**
 * `baseVersion` check like PATCH (E2): above the current version 422 invalid_request; below it 409
 * conflict with the current object and the API fields changed since (or `version` if only fields the
 * API does not expose changed).
 */
async function checkBaseVersion<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  row: RowOf[K],
  baseVersion: number,
  toApi: (row: RowOf[K]) => unknown,
): Promise<void> {
  if (baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (baseVersion < row.version) {
    const { rows } = await sql<{ f: string[] }>`
      select changed_fields_since(${row.id}, ${baseVersion}) as f`.execute(trx);
    const fields = apiFields(kind, rows[0]?.f ?? []);
    throw editConflict(toApi(row), fields.length > 0 ? fields : ['version']);
  }
}

/** The database state of a content object: live, archived, trashed, or null (not visible). */
async function stateOf(trx: Transaction<DB>, kind: Kind, id: string): Promise<string | null> {
  const { rows } = await sql<{ s: string | null }>`
    select entity_state(${kind}::entity_type, ${id}) as s`.execute(trx);
  return rows[0]?.s ?? null;
}

/**
 * `POST /api/documents|tasks|events|folders/:id/archive` `{ baseVersion }`: sets `archived_at` (a new
 * version). 404 not visible, 403 a viewer, 422 / 409 conflict for `baseVersion`, 409 archived if it is
 * already archived (itself or under an archived folder).
 */
export async function archiveRow<K extends ItemKind | 'folder'>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  baseVersion: number,
  toApi: (row: RowOf[K]) => unknown,
): Promise<RowOf[K]> {
  const row = await lockLive(trx, kind, id);
  // FOR UPDATE (not only lockLive's no key update): conflicts with the FOR KEY SHARE that
  // t5_link_check takes, so a concurrent link to this row waits for the archive and then sees it.
  await sql`select 1 from ${sql.table(TABLE[kind])} where id = ${id} for update`.execute(trx);
  await checkBaseVersion(trx, kind, row, baseVersion, toApi);
  if (row.archived_at !== null || (await stateOf(trx, kind, id)) === 'archived') throw archived();
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])} set archived_at = now()
     where id = ${id} returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  if (isItemKind(kind)) {
    const r = row as RowOf[ItemKind];
    return { ...rows[0], title: r.title, description: r.description } as RowOf[K];
  }
  return rows[0];
}

/** `GET /api/projects|areas/:id/archive-preview` (the row is checked visible by the caller). */
export async function archivePreview(
  trx: Transaction<DB>,
  kind: 'project' | 'area',
  id: string,
): Promise<{ unique: number; shared: number }> {
  const { rows } = await sql<{ unique_count: number; shared_count: number }>`
    select unique_count, shared_count from archive_preview(${kind}::entity_type, ${id})`.execute(
    trx,
  );
  return { unique: rows[0]?.unique_count ?? 0, shared: rows[0]?.shared_count ?? 0 };
}

/**
 * `POST /api/projects|areas/:id/archive` `{ baseVersion, linkedItems }`: `archive_container` in the
 * caller's transaction (c.3). The `baseVersion` and archived checks run here first, so a stale version
 * gets the PATCH-shaped 409; the function repeats them under its own lock.
 */
export async function archiveContainer<K extends 'project' | 'area'>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  baseVersion: number,
  action: LinkedItemsAction,
  toApi: (row: RowOf[K]) => unknown,
): Promise<{ row: RowOf[K]; affected: number; shared: number }> {
  const row = await lockLive(trx, kind, id);
  await checkBaseVersion(trx, kind, row, baseVersion, toApi);
  if (row.archived_at !== null) throw archived();
  const { rows } = await sql<{ affected: number; shared: number }>`
    select affected, shared from archive_container(${kind}::entity_type, ${id}, ${baseVersion}, ${action})`.execute(
    trx,
  );
  const { rows: after } = await sql<RowOf[K]>`
    select * from ${sql.table(TABLE[kind])} where id = ${id}`.execute(trx);
  return { row: after[0]!, affected: rows[0]?.affected ?? 0, shared: rows[0]?.shared ?? 0 };
}

/**
 * `POST /api/<kind>/:id/unarchive` (c.4): clears `archived_at` (a new version). 404 if not visible or
 * not itself archived; 403 a viewer. Projects and areas keep their links; a folder returns with its
 * contents; if a folder above it is still archived it moves to the Resources root (appended) in the
 * same update and `movedToRoot` is true. An item returns to its home; if its folder chain is archived or
 * trashed, or the folder no longer exists for the user, it moves to the Inbox (appended) in the same
 * update and `movedToInbox` is true. An item is found even under a trashed folder (it is not in the
 * trash itself), so it can come back to the Inbox.
 */
export async function unarchiveRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<{ row: RowOf[K]; movedToInbox: boolean; movedToRoot: boolean }> {
  // Items: not in the trash themselves and the space live; other kinds: visible (no trashed folder
  // above a folder).
  const found = isItemKind(kind)
    ? sql<boolean>`(t.deleted_at is null
         and exists (select 1 from spaces s where s.id = t.space_id and s.deleted_at is null))`
    : sql<boolean>`coalesce(entity_state(${kind}::entity_type, t.id) in ('live', 'archived'), false)`;
  const load = async (lock: boolean) => {
    const { rows } = await sql<RowOf[K] & { _ok: boolean; _fstate: string | null }>`
      select t.*, ${isItemKind(kind) ? sql`e.title, e.description,` : sql``} ${found} as "_ok",
             ${
               isItemKind(kind)
                 ? sql`folder_state(t.folder_id)`
                 : kind === 'folder'
                   ? sql`folder_state(t.parent_id)`
                   : sql`null::text`
             } as "_fstate"
        from ${sql.table(TABLE[kind])} t
        ${isItemKind(kind) ? sql`join entities e on e.id = t.id` : sql``}
       where t.id = ${id}
        ${lock ? sql`for no key update of t` : sql``}`.execute(trx);
    return rows[0];
  };
  const row = await load(false);
  if (!row || !row._ok || row.archived_at === null) throw notFound();
  const locked = await load(true);
  if (!locked) throw forbidden();
  if (!locked._ok || locked.archived_at === null) throw notFound();
  let move = false;
  let toRoot = false;
  let set = sql``;
  if (kind === 'folder') {
    const folder = locked as unknown as RowOf['folder'] & { _fstate: string | null };
    toRoot = folder.parent_id !== null && folder._fstate !== 'live';
    if (toRoot) {
      const position = await appendInResources(trx, folder.space_id, null);
      set = sql`, parent_id = null, position = ${position}`;
    }
  }
  if (isItemKind(kind)) {
    const item = locked as unknown as RowOf[ItemKind] & { _fstate: string | null };
    move = item.folder_id !== null && item._fstate !== 'live';
    if (move) {
      const position = await appendPosition(trx, kind, item.space_id, {
        home: 'inbox',
        folderId: null,
      });
      set = sql`, home = 'inbox', folder_id = null, position = ${position}`;
    }
  }
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])} set archived_at = null ${set}
     where id = ${id} returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  const out = isItemKind(kind)
    ? ({
        ...rows[0],
        title: (row as RowOf[ItemKind]).title,
        description: (row as RowOf[ItemKind]).description,
      } as RowOf[K])
    : rows[0];
  return { row: out, movedToInbox: move, movedToRoot: toRoot };
}
