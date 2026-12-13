import type { DB, Documents, Events, Json, Tasks } from '@organizer/db';
import { sql, type RawBuilder, type Selectable, type Transaction } from 'kysely';
import type { z } from 'zod';
import {
  ApiError,
  crossSpace,
  editConflict,
  forbidden,
  invalidRequest,
  notFound,
  parentTrashed,
} from '../errors.js';
import { conflictingFields, requestedFields } from './conflict.js';
import { isValidPosition, positionAfter } from './position.js';

/**
 * Shared data access for the content routes. Every function runs inside `withUserTx`, so RLS
 * decides what is visible and writable; these helpers only turn "not visible" into 404 and
 * "visible but not writable" into 403.
 *
 * Homes (ADR-019): every item has one home, the Inbox (`home = 'inbox'`) or Resources
 * (`home = 'resources'`, `folder_id` null = the Resources root). Trash (E1): an item is live
 * (`item_is_active`) when its own `deleted_at` is null, its folder chain is live (`folder_state`)
 * and its space is not in the trash. Children of a trashed folder or space are never marked; they
 * are hidden with it, and return when it is restored.
 */

export type Kind = 'document' | 'task' | 'event';

export const TABLE = {
  document: 'documents',
  task: 'tasks',
  event: 'events',
} as const;

export interface RowOf {
  document: Selectable<Documents>;
  task: Selectable<Tasks>;
  event: Selectable<Events>;
}

type Loaded<K extends Kind> = RowOf[K] & { _live: boolean };

/** Validates a request part; any failure is 400 invalid_request. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest();
  return result.data;
}

/** SQL: the item `t` is live (itself, its folder chain and its space not in the trash). */
export function liveExpr(kind: Kind): RawBuilder<boolean> {
  return sql<boolean>`item_is_active(${kind}::entity_type, t.id)`;
}

/** The row as visible under RLS (in or out of the trash) with its liveness. */
async function loadRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  lock = false,
): Promise<Loaded<K> | undefined> {
  const { rows } = await sql<Loaded<K>>`
    select t.*, ${liveExpr(kind)} as "_live" from ${sql.table(TABLE[kind])} t
     where t.id = ${id}
     ${lock ? sql`for update of t` : sql``}`.execute(trx);
  return rows[0];
}

/** The row without its liveness flag (the mappers read only named columns, so it is harmless). */
const stripLive = <K extends Kind>(row: Loaded<K>): RowOf[K] => row;

/** A live row, or 404 (not visible, or hidden by the trash). */
export async function getLive<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  const row = await loadRow(trx, kind, id);
  if (!row || !row._live) throw notFound();
  return stripLive(row);
}

/**
 * A live row locked `for update`: 404 if not visible or trashed; 403 if visible but the update
 * policy hides it from `select … for update` (e.g. a viewer).
 */
export async function lockLive<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  await getLive(trx, kind, id);
  const row = await loadRow(trx, kind, id, true);
  if (!row) throw forbidden();
  if (!row._live) throw notFound();
  return stripLive(row);
}

/** 404 unless the space is visible and not in the trash. */
export async function requireLiveSpace(trx: Transaction<DB>, spaceId: string): Promise<void> {
  const row = await trx
    .selectFrom('spaces')
    .select('id')
    .where('id', '=', spaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw notFound();
}

/** The home of an item: Inbox, or Resources (`folderId` null = the Resources root). */
export interface Home {
  home: 'inbox' | 'resources';
  folderId: string | null;
}

/**
 * `folderId` must be a live folder of `spaceId`: 422 cross_space if it is not a folder of that
 * space (or not visible), 409 parent_trashed if it or a folder above it is trashed.
 */
export async function requireFolderIn(
  trx: Transaction<DB>,
  spaceId: string,
  folderId: string,
): Promise<void> {
  const { rows } = await sql<{ space_id: string; state: string | null }>`
    select space_id, folder_state(id) as state from folders where id = ${folderId}`.execute(trx);
  const row = rows[0];
  if (!row || row.space_id !== spaceId) throw crossSpace();
  if (row.state !== 'live') throw parentTrashed();
}

/**
 * Position after the last sibling in the same home (Inbox, or the same Resources folder), trashed
 * siblings included. The CHECK on `position` keeps stored keys valid; invalid ones are skipped
 * anyway, and if no key can follow the last one, the item gets the first key (ties are ordered by
 * id), never a 500.
 */
export async function appendPosition(
  trx: Transaction<DB>,
  kind: Kind,
  spaceId: string,
  home: Home,
): Promise<string> {
  const { rows } = await sql<{ p: string | null }>`
    select max(position) filter (where is_valid_position(position)) as p
      from ${sql.table(TABLE[kind])}
     where space_id = ${spaceId} and home = ${home.home}::item_home
       and folder_id is not distinct from ${home.folderId}::uuid`.execute(trx);
  const last = rows[0]?.p ?? null;
  try {
    return positionAfter(last !== null && isValidPosition(last) ? last : null);
  } catch {
    return positionAfter(null);
  }
}

/** Two API values are the same (JSON-equal, or the same instant for timestamps). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (JSON.stringify(a) === JSON.stringify(b)) return true;
  const ts = /^\d{4}-\d{2}-\d{2}T/;
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    ts.test(a) &&
    ts.test(b) &&
    Date.parse(a) === Date.parse(b)
  );
}

/**
 * Live folders of a space (every folder with no trashed folder above it), computed once per query
 * as `live_folders(id)`; lists use it instead of calling `folder_state` per row.
 */
export function liveFoldersCte(spaceId: string) {
  return sql`with recursive live_folders (id) as (
      select f.id from folders f
       where f.space_id = ${spaceId} and f.parent_id is null and f.deleted_at is null
      union all
      select f.id from folders f join live_folders l on f.parent_id = l.id where f.deleted_at is null
    )`;
}

/** SQL: the item `t` (not trashed itself) is in the Inbox, the Resources root or a live folder. */
export const inLiveHome = sql<boolean>`(t.folder_id is null or t.folder_id in (select id from live_folders))`;

/**
 * PATCH with a field-level conflict check (E2), in the caller's transaction with the row locked.
 * `baseVersion` above the current version: 422 invalid_request. A requested field whose columns
 * changed since `baseVersion`: 409 conflict with the current object, nothing changed. Otherwise
 * `buildSet(row)` gives the columns to write (empty: no-op, the current row is returned).
 */
export async function patchRow<K extends Kind, Api>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  body: { baseVersion: number } & Record<string, unknown>,
  fieldColumns: Readonly<Record<string, readonly string[]>>,
  toApi: (row: RowOf[K]) => Api,
  buildSet: (row: RowOf[K]) => Promise<Record<string, unknown>>,
): Promise<RowOf[K]> {
  const row = await lockLive(trx, kind, id);
  if (body.baseVersion > row.version) {
    throw new ApiError(422, 'invalid_request');
  }
  if (body.baseVersion < row.version) {
    const { rows } = await sql<{ f: string[] }>`
      select changed_fields_since(${id}, ${body.baseVersion}) as f`.execute(trx);
    // A field already holding the requested value is no conflict (the edit is a no-op for it).
    const current = toApi(row) as Record<string, unknown>;
    const effective = requestedFields(body).filter((f) => !sameValue(body[f], current[f]));
    const conflicts = conflictingFields(effective, rows[0]?.f ?? [], fieldColumns);
    if (conflicts.length > 0) throw editConflict(toApi(row), conflicts);
  }
  const set = await buildSet(row);
  const entries = Object.entries(set);
  if (entries.length === 0) return row;
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])}
       set ${sql.join(entries.map(([col, value]) => sql`${sql.ref(col)} = ${value}`))}
     where id = ${id} returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  return rows[0];
}

/** DELETE: move a live row to the trash. 404 if not live, 403 if not allowed. */
export async function trashRow(trx: Transaction<DB>, kind: Kind, id: string): Promise<void> {
  await getLive(trx, kind, id);
  const { rows } = await sql`
    update ${sql.table(TABLE[kind])} set deleted_at = now()
     where id = ${id} and deleted_at is null returning id`.execute(trx);
  if (rows.length === 0) throw forbidden();
}

/**
 * POST …/restore: take a row out of the trash. 404 if not visible or not itself in the trash;
 * 409 parent_trashed while its folder (or space) is still not live; 403 if not allowed.
 */
export async function restoreRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  const row = await loadRow(trx, kind, id);
  if (!row || row.deleted_at === null) throw notFound();
  const { rows: live } = await sql<{ live: boolean }>`
    select (${row.folder_id}::uuid is null or folder_state(${row.folder_id}::uuid) = 'live')
       and exists (select 1 from spaces s where s.id = ${row.space_id} and s.deleted_at is null)
       as live`.execute(trx);
  if (!live[0]?.live) throw parentTrashed();
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])} set deleted_at = null
     where id = ${id} and deleted_at is not null returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  return rows[0];
}

/** A JSON value for a jsonb column (pg would send a JS array as a PostgreSQL array). */
export const jsonb = (value: unknown) => sql<Json>`${JSON.stringify(value)}::jsonb`;
