import type { Areas, DB, Documents, Events, Json, Tasks } from '@organizer/db';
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
 * Trash (E1): a row is live when its own `deleted_at` is null and its area chain up to the
 * space is live (`area_is_live`). Children of a trashed area or space are never marked; they
 * are hidden because their area is not live, and return when it is restored.
 */

export type Kind = 'area' | 'document' | 'task' | 'event';

export const TABLE = {
  area: 'areas',
  document: 'documents',
  task: 'tasks',
  event: 'events',
} as const;

export interface RowOf {
  area: Selectable<Areas>;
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

/** The column holding an object's parent: the parent area for areas, the area otherwise. */
export const parentColumn = (kind: Kind) => (kind === 'area' ? 'parent_id' : 'area_id');

/** SQL: the row `t` is live (itself and its area chain not in the trash). */
export function liveExpr(kind: Kind): RawBuilder<boolean> {
  return kind === 'area'
    ? sql<boolean>`area_is_live(t.id)`
    : sql<boolean>`(t.deleted_at is null and area_is_live(t.area_id))`;
}

/** The row as visible under RLS (in or out of the trash) with its liveness; spaces excluded. */
async function loadRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  lock = false,
): Promise<Loaded<K> | undefined> {
  const { rows } = await sql<Loaded<K>>`
    select t.*, ${liveExpr(kind)} as "_live" from ${sql.table(TABLE[kind])} t
     where t.id = ${id} ${kind === 'area' ? sql`and t.parent_id is not null` : sql``}
     ${lock ? sql`for update of t` : sql``}`.execute(trx);
  return rows[0];
}

/** The row without its liveness flag (the mappers read only named columns, so it is harmless). */
const stripLive = <K extends Kind>(row: Loaded<K>): RowOf[K] => row;

/** A live row, or 404 (not visible, a space, or in the trash). */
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
    .selectFrom('areas')
    .select('id')
    .where('id', '=', spaceId)
    .where('parent_id', 'is', null)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw notFound();
}

/**
 * `areaId` must be a live area (or the space itself) of `spaceId`: 422 cross_space if it is not
 * an area of that space (or not visible), 409 parent_trashed if it or an ancestor is trashed.
 */
export async function requireAreaIn(
  trx: Transaction<DB>,
  spaceId: string,
  areaId: string,
): Promise<void> {
  const { rows } = await sql<{ space_id: string; live: boolean }>`
    select space_id, area_is_live(id) as live from areas where id = ${areaId}`.execute(trx);
  const row = rows[0];
  if (!row || row.space_id !== spaceId) throw crossSpace();
  if (!row.live) throw parentTrashed();
}

/**
 * Position after the last sibling (same parent area), trashed siblings included. The CHECK on
 * `position` keeps stored keys valid; invalid ones are skipped anyway, and if no key can follow
 * the last one, the item gets the first key (ties are ordered by id), never a 500.
 */
export async function appendPosition(
  trx: Transaction<DB>,
  kind: Kind,
  parentId: string,
): Promise<string> {
  const { rows } = await sql<{ p: string | null }>`
    select max(position) filter (where is_valid_position(position)) as p
      from ${sql.table(TABLE[kind])}
     where ${sql.ref(parentColumn(kind))} = ${parentId}`.execute(trx);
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
 * Live areas of a space (the space root and every area under it with no trashed ancestor),
 * computed once per query as `live_areas(id)`; lists join it instead of calling `area_is_live`
 * per row.
 */
export function liveAreasCte(spaceId: string) {
  return sql`with recursive live_areas (id) as (
      select a.id from areas a where a.id = ${spaceId} and a.parent_id is null and a.deleted_at is null
      union all
      select a.id from areas a join live_areas l on a.parent_id = l.id where a.deleted_at is null
    )`;
}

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
 * 409 parent_trashed while its parent area (or space) is still not live; 403 if not allowed.
 */
export async function restoreRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  const row = await loadRow(trx, kind, id);
  if (!row || row.deleted_at === null) throw notFound();
  const parent = (row as unknown as Record<string, string>)[parentColumn(kind)]!;
  const { rows: live } = await sql<{ live: boolean }>`
    select area_is_live(${parent}) as live`.execute(trx);
  if (!live[0]?.live) throw parentTrashed();
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])} set deleted_at = null
     where id = ${id} and deleted_at is not null returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  return rows[0];
}

/** A JSON value for a jsonb column (pg would send a JS array as a PostgreSQL array). */
export const jsonb = (value: unknown) => sql<Json>`${JSON.stringify(value)}::jsonb`;
