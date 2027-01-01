import type {
  Areas,
  DB,
  Documents,
  Events,
  Folders,
  InboxEntries,
  ItemHome,
  Json,
  Projects,
  Tasks,
} from '@organizer/db';
import { sql, type RawBuilder, type Selectable, type Transaction } from 'kysely';
import type { z } from 'zod';
import { KIND_HOME } from '@organizer/shared';
import {
  ApiError,
  archived,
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
 * PARA (ADR-019): a space holds projects, areas (flat), folders (Resources, nested) and items. Every
 * item has one home (capture-classify.md 3): the Inbox (`home = 'inbox'`), or its kind's home:
 * documents Resources (`home = 'resources'`, `folder_id` null = the Resources root), tasks `tasks`,
 * events `calendar` (no folder). Trash (E1): an object is visible (`visibleExpr`) when it is not in the trash
 * itself, its folder chain (items: `folder_id`; folders: the folder and its parents) has no trashed
 * folder, and its space is not in the trash. Children of a trashed folder or space are never marked;
 * they are hidden with it, and return when it is restored. Archive (ADR-021) works the same way:
 * archiving a folder marks only the folder. "Visible" (GET by id) includes archived rows (they are
 * read only: the database answers 409 archived to every edit); "active" (`activeExpr`, lists) excludes
 * them and everything under an archived folder.
 */

/** The item kinds; `inbox` (0009) is an inbox entry (table inbox_entries, always in the Inbox). */
export type ItemKind = 'document' | 'task' | 'event' | 'inbox';
export type Kind = 'project' | 'area' | 'folder' | ItemKind;

export const TABLE = {
  project: 'projects',
  area: 'areas',
  folder: 'folders',
  document: 'documents',
  task: 'tasks',
  event: 'events',
  inbox: 'inbox_entries',
} as const;

/** The path segment of each kind in `/api/<path>/:id` (inbox entries: `inbox-entries`). */
export const PATH = {
  project: 'projects',
  area: 'areas',
  folder: 'folders',
  document: 'documents',
  task: 'tasks',
  event: 'events',
  inbox: 'inbox-entries',
} as const;

/**
 * SQL: the first line of an inbox entry's text (`t.text`) that is not blank, trimmed, at most 200
 * characters; '' when there is none. Lists that show only a title send it as `firstLine`, so a client
 * can label an entry without a title (`inboxEntryLabel` in `@organizer/shared`).
 */
export const firstLineExpr = (alias = 'e') =>
  sql<string>`coalesce(left(btrim(substring(${sql.ref(`${alias}.description`)} from '[^\\n]*\\S[^\\n]*'), E' \\t\\r'), 200), '')`;

export const ITEM_KINDS: readonly ItemKind[] = ['document', 'task', 'event', 'inbox'];
export const isItemKind = (kind: Kind): kind is ItemKind =>
  kind === 'document' || kind === 'task' || kind === 'event' || kind === 'inbox';

export interface EntityText {
  title: string;
  description: string;
}

export interface RowOf {
  project: Selectable<Projects>;
  area: Selectable<Areas>;
  folder: Selectable<Folders>;
  document: Selectable<Documents> & EntityText;
  task: Selectable<Tasks> &
    EntityText & {
      completions_count?: number | string;
      last_completed_at?: Date | string | null;
    };
  event: Selectable<Events> & EntityText;
  inbox: Selectable<InboxEntries> & EntityText;
}

/** Inserts the shared entities row (with title & description) before inserting a new item's kind row. */
export async function insertItemEntity(
  trx: Transaction<DB>,
  kind: ItemKind,
  spaceId: string,
  title: string,
  description = '',
): Promise<string> {
  const row = await trx
    .insertInto('entities')
    .values({ space_id: spaceId, kind, title, description })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

type Loaded<K extends Kind> = RowOf[K] & { _live: boolean };

/** Validates a request part; any failure is 400 invalid_request. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest();
  return result.data;
}

const spaceLive = sql<boolean>`exists (select 1 from spaces s where s.id = t.space_id and s.deleted_at is null)`;

/**
 * SQL: the row `t` of `kind` is visible (GET by id answers 200): not in the trash itself, no trashed
 * folder above it (items, folders) and its space not in the trash. Archived rows are visible. The one
 * per-row expression of every get, update, delete, move and revision route.
 */
export function visibleExpr(kind: Kind): RawBuilder<boolean> {
  if (isItemKind(kind)) {
    return sql<boolean>`coalesce(item_state(${kind}::entity_type, t.id) in ('live', 'archived'), false)`;
  }
  if (kind === 'folder') {
    return sql<boolean>`(coalesce(folder_state(t.id) in ('live', 'archived'), false) and ${spaceLive})`;
  }
  return sql<boolean>`(t.deleted_at is null and ${spaceLive})`;
}

/**
 * SQL: the row `t` is active (shown in working views): visible, not archived and no archived folder
 * above it.
 */
export function activeExpr(kind: Kind): RawBuilder<boolean> {
  if (isItemKind(kind)) return sql<boolean>`item_is_active(${kind}::entity_type, t.id)`;
  if (kind === 'folder') return sql<boolean>`(folder_state(t.id) = 'live' and ${spaceLive})`;
  return sql<boolean>`(t.deleted_at is null and t.archived_at is null and ${spaceLive})`;
}

/**
 * SQL for lists: the row `t` is active. Needs `liveFoldersCte` in the same query (computed once
 * instead of `folder_state` per row); means the same as `activeExpr` EXCEPT the space check, which
 * it leaves out: every list route calls `requireLiveSpace` first (a test checks that both agree).
 */
export function activeInList(kind: Kind): RawBuilder<boolean> {
  if (isItemKind(kind)) {
    return sql<boolean>`(t.deleted_at is null and t.archived_at is null and (t.folder_id is null or t.folder_id in (select id from live_folders)))`;
  }
  if (kind === 'folder') return sql<boolean>`(t.id in (select id from live_folders))`;
  return sql<boolean>`(t.deleted_at is null and t.archived_at is null)`;
}

/**
 * SQL for lists: the row `t` is archived (itself, or for items under an archived folder) and not in
 * the trash (itself or under a trashed folder). Needs `liveFoldersCte` (`folder_flags`); the space
 * check is the caller's (`requireLiveSpace`). Used for `hiddenArchivedCount`.
 */
export function archivedInList(kind: Kind): RawBuilder<boolean> {
  if (isItemKind(kind)) {
    return sql<boolean>`(t.deleted_at is null
      and (t.folder_id is null or t.folder_id in (select id from folder_flags where not trashed))
      and (t.archived_at is not null
           or coalesce(t.folder_id in (select id from folder_flags where archived), false)))`;
  }
  if (kind === 'folder') {
    return sql<boolean>`(t.id in (select id from folder_flags where archived and not trashed))`;
  }
  return sql<boolean>`(t.deleted_at is null and t.archived_at is not null)`;
}

/** The row as visible under RLS (in or out of the trash) with its liveness. */
async function loadRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  lock = false,
): Promise<Loaded<K> | undefined> {
  const taskExtras =
    kind === 'task'
      ? sql`, (select count(*)::int from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as completions_count,
              (select max(c.occurred_at) from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as last_completed_at`
      : sql``;
  const { rows } = isItemKind(kind)
    ? await sql<Loaded<K>>`
        select t.*, e.title, e.description${taskExtras}, ${visibleExpr(kind)} as "_live"
          from ${sql.table(TABLE[kind])} t
          join entities e on e.id = t.id
         where t.id = ${id}
         ${lock ? sql`for no key update of t` : sql``}`.execute(trx)
    : await sql<Loaded<K>>`
        select t.*, ${visibleExpr(kind)} as "_live" from ${sql.table(TABLE[kind])} t
         where t.id = ${id}
         ${lock ? sql`for no key update of t` : sql``}`.execute(trx);
  return rows[0];
}

/** The row without its liveness flag (the mappers read only named columns, so it is harmless). */
const stripLive = <K extends Kind>(row: Loaded<K>): RowOf[K] => row;

/** A visible row, or 404 (not visible under RLS, or hidden by the trash). Archived rows are visible. */
export async function getLive<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  const row = await loadRow(trx, kind, id);
  if (!row || !row._live) throw notFound();
  return stripLive(row);
}

/** An active row (visible and not archived, no archived folder above it), or 404. */
export async function getActive<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  const taskExtras =
    kind === 'task'
      ? sql`, (select count(*)::int from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as completions_count,
              (select max(c.occurred_at) from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as last_completed_at`
      : sql``;
  const { rows } = isItemKind(kind)
    ? await sql<RowOf[K] & { _active: boolean }>`
        select t.*, e.title, e.description${taskExtras}, ${activeExpr(kind)} as "_active"
          from ${sql.table(TABLE[kind])} t
          join entities e on e.id = t.id
         where t.id = ${id}`.execute(trx)
    : await sql<RowOf[K] & { _active: boolean }>`
        select t.*, ${activeExpr(kind)} as "_active" from ${sql.table(TABLE[kind])} t
         where t.id = ${id}`.execute(trx);
  if (!rows[0]?._active) throw notFound();
  return rows[0];
}

/**
 * A visible row locked `for no key update`: 404 if not visible or trashed; 403 if visible but the
 * update policy hides it from the locking select (e.g. a viewer). Not `for update`: that would block
 * the KEY SHARE lock a concurrent foreign-key check (e.g. another folder moved under this one) takes,
 * and with the folder advisory lock two moves could deadlock. The exception is `archiveRow`
 * (`content/archive.ts`), which takes `FOR UPDATE` after this on purpose: an archive must block the
 * KEY SHARE locks of `t5_link_check` and `archive_place_check`, so a concurrent link to the row or
 * create into the folder waits for the archive and then sees it.
 */
export async function lockLive<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  await getLive(trx, kind, id);
  const row = await loadRow(trx, kind, id, true);
  if (!row) {
    // The row was visible a moment ago: a type change committed while we waited for the lock (the
    // old kind's row is now dormant, hidden by RLS) is a conflict, not a permission problem.
    const now = await sql<{
      kind: string;
    }>`select kind::text as kind from entities where id = ${id}`.execute(trx);
    const current = now.rows[0]?.kind;
    if (current !== undefined && current !== kind) {
      throw new ApiError(409, 'conflict', { current: null, conflictingFields: ['kind'] });
    }
    throw forbidden();
  }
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

/**
 * The home of an item: the Inbox, Resources (documents; `folderId` null = the Resources root), Tasks
 * or the Calendar (`folderId` always null).
 */
export interface Home {
  home: ItemHome;
  folderId: string | null;
}

/** The Home of a stored item row. */
export function storedHome(row: { home: ItemHome; folder_id: string | null }): Home {
  return { home: row.home, folderId: row.folder_id };
}

/** The home of an item kind outside the Inbox (ADR-037): the Resources root, Tasks, the Calendar. */
export function kindHome(kind: ItemKind): Home {
  if (kind === 'inbox') return { home: 'inbox', folderId: null };
  return { home: KIND_HOME[kind], folderId: null };
}

/** 409 parent_trashed for a trashed folder chain, 409 archived for an archived one (trash wins). */
function requireLiveState(state: string | null): void {
  if (state === 'archived') throw archived();
  if (state !== 'live') throw parentTrashed();
}

/**
 * `folderId` must be a live folder of `spaceId`: 422 cross_space if it is not a folder of that
 * space (or not visible), 409 parent_trashed if it or a folder above it is trashed, 409 archived if
 * archived. Used by the revision restore (H4), where an invisible folder is reported as cross_space.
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
  requireLiveState(row.state);
}

/**
 * A place (create, move) in a folder: 404 if the folder is not visible, 422 cross_space if it is a
 * folder of another of the user's spaces, 409 parent_trashed if it or a folder above it is trashed,
 * 409 archived if archived (an archived folder is read only).
 */
export async function requireTargetFolder(
  trx: Transaction<DB>,
  spaceId: string,
  folderId: string,
): Promise<void> {
  const { rows } = await sql<{ space_id: string; state: string | null }>`
    select space_id, folder_state(id) as state from folders where id = ${folderId}`.execute(trx);
  const row = rows[0];
  if (!row) throw notFound();
  if (row.space_id !== spaceId) throw crossSpace();
  requireLiveState(row.state);
}

/** The key after `last`, or the first key if there is none or none can follow (ties: by id). */
export function after(last: string | null): string {
  try {
    return positionAfter(last !== null && isValidPosition(last) ? last : null);
  } catch {
    return positionAfter(null);
  }
}

/** SQL: the greatest valid position of `table` rows matching `where` (trashed rows included). */
const maxPos = (table: string, where: RawBuilder<unknown>) =>
  sql`(select max(position) filter (where is_valid_position(position)) from ${sql.table(table)} where ${where})`;

/**
 * Position after the last sibling (b.5), trashed siblings included. The Inbox, Tasks and the Calendar:
 * the same kind in that home (ordered by arrival or date, the key only keeps the CHECK). Resources (root or a
 * folder): folders and items share one order there, so every subfolder and item of that place
 * counts. The CHECK on `position` keeps stored keys valid; invalid ones are skipped anyway, and if
 * no key can follow the last one, the first key is used (ties are ordered by id), never a 500.
 */
export async function appendPosition(
  trx: Transaction<DB>,
  kind: ItemKind,
  spaceId: string,
  home: Home,
): Promise<string> {
  if (home.home !== 'resources') {
    const { rows } = await sql<{ p: string | null }>`
      select ${maxPos(TABLE[kind], sql`space_id = ${spaceId} and home = ${home.home}::item_home`)} as p`.execute(
      trx,
    );
    return after(rows[0]?.p ?? null);
  }
  return appendInResources(trx, spaceId, home.folderId);
}

/**
 * Position after the last folder, document or link of a Resources place (`folderId` null: the root; a
 * folder's links to documents elsewhere share its order, the root has none). Tasks and events are not
 * in Resources (0008).
 */
export async function appendInResources(
  trx: Transaction<DB>,
  spaceId: string,
  folderId: string | null,
): Promise<string> {
  const item = sql`space_id = ${spaceId} and home = 'resources' and folder_id is not distinct from ${folderId}::uuid`;
  const { rows } = await sql<{ p: string | null }>`
    select greatest(
      ${maxPos('folders', sql`space_id = ${spaceId} and parent_id is not distinct from ${folderId}::uuid`)},
      ${maxPos('documents', item)},
      ${maxPos('item_links', sql`folder_id = ${folderId}::uuid`)}) as p`.execute(trx);
  return after(rows[0]?.p ?? null);
}

/**
 * Position after the last project of the Active list, or the last area, in card column `column`
 * (0011: the manual order is column, position).
 */
export async function appendInList(
  trx: Transaction<DB>,
  kind: 'project' | 'area',
  spaceId: string,
  column: 0 | 1,
): Promise<string> {
  const where =
    kind === 'project'
      ? sql`space_id = ${spaceId} and status = 'active' and "column" = ${column}`
      : sql`space_id = ${spaceId} and "column" = ${column}`;
  const { rows } = await sql<{ p: string | null }>`
    select ${maxPos(TABLE[kind], where)} as p`.execute(trx);
  return after(rows[0]?.p ?? null);
}

/**
 * The card column with fewer cards in the list (active, not completed projects / active areas;
 * ties: 0, the left one): where create and reopen append (0011).
 */
export async function shorterColumn(
  trx: Transaction<DB>,
  kind: 'project' | 'area',
  spaceId: string,
): Promise<0 | 1> {
  const extra = kind === 'project' ? sql`and t.status = 'active'` : sql``;
  const { rows } = await sql<{ left: number; right: number }>`
    select count(*) filter (where t."column" = 0)::int as "left",
           count(*) filter (where t."column" = 1)::int as "right"
      from ${sql.table(TABLE[kind])} t
     where t.space_id = ${spaceId} and ${activeInList(kind)} ${extra}`.execute(trx);
  const r = rows[0];
  return r !== undefined && r.right < r.left ? 1 : 0;
}

/**
 * Column and position of a project or area appended to the shorter column (create, reopen). Not
 * locked: two concurrent creates may both pick the same column (accepted; the columns only drift by
 * a card, and any member can drag it over).
 */
export async function appendToShorter(
  trx: Transaction<DB>,
  kind: 'project' | 'area',
  spaceId: string,
): Promise<{ column: 0 | 1; position: string }> {
  const column = await shorterColumn(trx, kind, spaceId);
  return { column, position: await appendInList(trx, kind, spaceId, column) };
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
 * The folders of a space with their chain state, computed once per query: `folder_flags(id, trashed,
 * archived)` (a folder or one above it trashed / archived) and `live_folders(id)` (neither); lists use
 * them (through `activeInList`, `archivedInList`) instead of `folder_state` per row.
 */
export function liveFoldersCte(spaceId: string) {
  return sql`with recursive folder_flags (id, trashed, archived) as (
      select f.id, f.deleted_at is not null, f.archived_at is not null from folders f
       where f.space_id = ${spaceId} and f.parent_id is null
      union all
      select f.id, ff.trashed or f.deleted_at is not null, ff.archived or f.archived_at is not null
        from folders f join folder_flags ff on f.parent_id = ff.id
    ),
    live_folders (id) as (select id from folder_flags where not trashed and not archived)`;
}

/**
 * PATCH with a field-level conflict check (E2), in the caller's transaction with the row locked.
 * `baseVersion` above the current version: 422 invalid_request. A requested field whose columns
 * changed since `baseVersion`: 409 conflict with the current object, nothing changed. Otherwise
 * `buildSet(row)` gives the columns to write (empty: no-op, the current row is returned).
 * `implied(row)`: API fields the request rewrites without naming them (e.g. a task's new rule rewrites
 * `repeatStart`; an event switching `allDay` clears the other pair of time fields); they take part in
 * the conflict check like requested ones.
 */
export async function patchRow<K extends Kind, Api>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  body: { baseVersion: number } & Record<string, unknown>,
  fieldColumns: Readonly<Record<string, readonly string[]>>,
  toApi: (row: RowOf[K]) => Api,
  buildSet: (row: RowOf[K]) => Promise<Record<string, unknown>>,
  implied: (row: RowOf[K]) => readonly string[] = () => [],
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
    for (const f of implied(row)) if (!effective.includes(f)) effective.push(f);
    const conflicts = conflictingFields(effective, rows[0]?.f ?? [], fieldColumns);
    if (conflicts.length > 0) throw editConflict(toApi(row), conflicts);
  }
  const set = await buildSet(row);
  const entries = Object.entries(set);
  if (entries.length === 0) return row;
  if (isItemKind(kind)) {
    const entityEntries = entries.filter(([col]) => col === 'title' || col === 'description');
    const kindEntries = entries.filter(([col]) => col !== 'title' && col !== 'description');
    let title = (row as RowOf[ItemKind]).title;
    let description = (row as RowOf[ItemKind]).description;
    if (entityEntries.length > 0) {
      const { rows: eRows } = await sql<{ title: string; description: string }>`
        update entities
           set ${sql.join(entityEntries.map(([col, value]) => sql`${sql.ref(col)} = ${value}`))}
         where id = ${id} returning title, description`.execute(trx);
      if (!eRows[0]) throw forbidden();
      title = eRows[0].title;
      description = eRows[0].description;
    }
    if (kindEntries.length > 0) {
      const { rows } = await sql<RowOf[K]>`
        update ${sql.table(TABLE[kind])}
           set ${sql.join(kindEntries.map(([col, value]) => sql`${sql.ref(col)} = ${value}`))}
         where id = ${id} returning *`.execute(trx);
      if (!rows[0]) throw forbidden();
      if (kind === 'task') {
        const updated = await loadRow(trx, kind, id);
        if (!updated) throw forbidden();
        return stripLive(updated);
      }
      return { ...rows[0], title, description } as RowOf[K];
    }
    // Only title/description changed: flush t9_entity_revision now so updated_at, updated_by and
    // version on the kind row are in sync before returning.
    await sql`set constraints t9_entity_revision immediate`.execute(trx);
    const updated = await loadRow(trx, kind, id);
    if (!updated) throw forbidden();
    return stripLive(updated);
  }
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
 * 409 parent_trashed while its folder chain (items: its folder; folders: its parent) or its space is
 * still in the trash; 403 if not allowed. An archived folder chain is no obstacle: the row is restored
 * and stays hidden in it (para-model d.2). `toInbox` (items only, d.2): restore into the Inbox
 * (`home = 'inbox'`, no folder, appended) in the same update, whatever the folder chain; an archived
 * item stays archived (the move is allowed because the update clears `deleted_at`, c.2).
 */
export async function restoreRow<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  toInbox = false,
): Promise<RowOf[K]> {
  if (toInbox && !isItemKind(kind)) throw invalidRequest();
  const row = await loadRow(trx, kind, id);
  if (!row || row.deleted_at === null) throw notFound();
  const above = toInbox ? null : parentFolderOf(kind, row);
  const { rows: live } = await sql<{ live: boolean }>`
    select (${above}::uuid is null or folder_state(${above}::uuid) in ('live', 'archived'))
       and exists (select 1 from spaces s where s.id = ${row.space_id} and s.deleted_at is null)
       as live`.execute(trx);
  if (!live[0]?.live) throw parentTrashed(await topTrashedFolder(trx, above));
  const move = toInbox && (row as RowOf[ItemKind]).home !== 'inbox';
  const set = move
    ? sql`, home = 'inbox', folder_id = null,
         position = ${await appendPosition(trx, kind as ItemKind, row.space_id, { home: 'inbox', folderId: null })}`
    : sql``;
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])} set deleted_at = null ${set}
     where id = ${id} and deleted_at is not null returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  if (isItemKind(kind)) {
    const r = row as RowOf[ItemKind];
    return { ...rows[0], title: r.title, description: r.description } as RowOf[K];
  }
  return rows[0];
}

/**
 * The topmost trashed folder of the chain from `folderId` up to the Resources root (the one to restore
 * first, TR-03 c2), or undefined (no folder, or only the space is in the trash).
 */
async function topTrashedFolder(
  trx: Transaction<DB>,
  folderId: string | null,
): Promise<{ id: string; title: string } | undefined> {
  if (folderId === null) return undefined;
  const { rows } = await sql<{ id: string; title: string }>`
    with recursive up as (
      select f.id, f.parent_id, f.title, f.deleted_at, 1 as depth from folders f where f.id = ${folderId}
      union all
      select f.id, f.parent_id, f.title, f.deleted_at, up.depth + 1
        from folders f join up on f.id = up.parent_id
       where up.depth < 1000
    )
    select id, title from up where deleted_at is not null order by depth desc limit 1`.execute(trx);
  return rows[0];
}

/** The folder directly above a row: an item's folder, a folder's parent; null otherwise. */
export function parentFolderOf(kind: Kind, row: RowOf[Kind]): string | null {
  if (kind === 'folder') return (row as RowOf['folder']).parent_id;
  if (isItemKind(kind)) return (row as RowOf[ItemKind]).folder_id;
  return null;
}

/** A JSON value for a jsonb column (pg would send a JS array as a PostgreSQL array). */
export const jsonb = (value: unknown) => sql<Json>`${JSON.stringify(value)}::jsonb`;
