import type { DB, ItemLinks, ProjectAreas } from '@organizer/db';
import type { Link, LinkFrom, LinkTo } from '@organizer/shared';
import { sql, type Selectable, type Transaction } from 'kysely';
import { ApiError, crossSpace, forbidden, invalidRequest, notFound } from '../errors.js';
import { after, appendInResources, getLive, requireLiveSpace, type ItemKind } from './store.js';

/**
 * Links (ADR-020, para-model b.4, g, i.2): project ↔ area (`project_areas`, a position on each side)
 * and project, area or folder → document, task, event or inbox entry (`item_links`; a folder links
 * documents only, and projects and areas link inbox entries, ADR-036). Links are not entities: no
 * version, no revision; the database logs adds and removes in `link_log` and checks the rules
 * (t5_link_check: both ends active, folder targets in Resources, no duplicate). Every function runs
 * inside `withUserTx`, so RLS decides visibility (404) and write permission (403).
 */

export type ProjectAreaRow = Selectable<ProjectAreas>;
export type ItemLinkRow = Selectable<ItemLinks>;

/**
 * A link as stored: in `project_areas` or in `item_links` (with `kind`, the item's live kind from
 * the registry: the target is the id `item_id`, 0007).
 */
export type FoundLink =
  | { table: 'project_areas'; row: ProjectAreaRow }
  | { table: 'item_links'; row: ItemLinkRow; kind: ItemKind };

const OWNER_COLS = ['project_id', 'area_id', 'folder_id'] as const;
const colType = (col: string) => col.slice(0, -3) as LinkFrom['type'];

/** The owner and target of an item link. */
function itemLinkEnds(row: ItemLinkRow, kind: ItemKind) {
  const ownerCol = OWNER_COLS.find((c) => row[c] !== null)!;
  return {
    from: { type: colType(ownerCol), id: row[ownerCol]! },
    to: { type: kind, id: row.item_id },
  };
}

/** The live kind of an id in the registry (`entities`, RLS: members), or undefined. */
async function registryKind(trx: Transaction<DB>, id: string): Promise<string | undefined> {
  const row = await trx
    .selectFrom('entities')
    .select('kind')
    .where('id', '=', id)
    .executeTakeFirst();
  return row?.kind;
}

/** An item link row with its item's live kind (404 when the registry row is not visible). */
async function withKind(
  trx: Transaction<DB>,
  row: ItemLinkRow,
): Promise<{ table: 'item_links'; row: ItemLinkRow; kind: ItemKind }> {
  const kind = await registryKind(trx, row.item_id);
  if (kind !== 'document' && kind !== 'task' && kind !== 'event' && kind !== 'inbox') {
    throw notFound();
  }
  return { table: 'item_links', row, kind };
}

/** API shape (`Link`): `position` in the owner; `toPosition` only for project ↔ area. */
export function toLink(link: FoundLink): Link {
  if (link.table === 'project_areas') {
    const r = link.row;
    return {
      id: r.id,
      spaceId: r.space_id,
      from: { type: 'project', id: r.project_id },
      to: { type: 'area', id: r.area_id },
      position: r.project_position,
      toPosition: r.area_position,
    };
  }
  return {
    id: link.row.id,
    spaceId: link.row.space_id,
    ...itemLinkEnds(link.row, link.kind),
    position: link.row.position,
  };
}

/** A link visible under RLS, or 404. A link of a trashed space is 404 too. */
export async function findLink(trx: Transaction<DB>, id: string): Promise<FoundLink> {
  const pa = await trx
    .selectFrom('project_areas')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (pa) {
    await requireLiveSpace(trx, pa.space_id);
    return { table: 'project_areas', row: pa };
  }
  const row = await trx
    .selectFrom('item_links')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound();
  await requireLiveSpace(trx, row.space_id);
  return withKind(trx, row);
}

/** SQL: the greatest valid key of `column` over the rows of `table` matching `col = id`. */
async function lastKey(
  trx: Transaction<DB>,
  table: 'project_areas' | 'item_links',
  column: string,
  col: string,
  id: string,
): Promise<string | null> {
  const { rows } = await sql<{ p: string | null }>`
    select max(${sql.ref(column)}) filter (where is_valid_position(${sql.ref(column)})) as p
      from ${sql.table(table)} where ${sql.ref(col)} = ${id}`.execute(trx);
  return rows[0]?.p ?? null;
}

/** The project's side of a new project ↔ area link: after its last area. */
export const appendProjectSide = async (trx: Transaction<DB>, projectId: string) =>
  after(await lastKey(trx, 'project_areas', 'project_position', 'project_id', projectId));

/** The area's side of a new project ↔ area link: after its last project. */
export const appendAreaSide = async (trx: Transaction<DB>, areaId: string) =>
  after(await lastKey(trx, 'project_areas', 'area_position', 'area_id', areaId));

/**
 * Position of a new item link at the end of its owner: a project's or area's item links; a folder's
 * shared order of subfolders, items and links (`appendInResources`).
 */
async function appendInOwner(
  trx: Transaction<DB>,
  from: LinkFrom,
  spaceId: string,
): Promise<string> {
  if (from.type === 'folder') return appendInResources(trx, spaceId, from.id);
  return after(await lastKey(trx, 'item_links', 'position', `${from.type}_id`, from.id));
}

/** 403 unless the user is editor or owner of the space (RLS also refuses the write). */
async function requireEditor(trx: Transaction<DB>, spaceId: string): Promise<void> {
  const { rows } = await sql<{ ok: boolean }>`
    select has_role(${spaceId}::uuid, 'editor') as ok`.execute(trx);
  if (!rows[0]?.ok) throw forbidden();
}

/**
 * Adds a link (`POST /api/links`, batch, undo, `linkTo` on create). A disallowed pair is 400; an end
 * that is not visible or not active 404; ends of different spaces 422 cross_space. Without `position`
 * the link is appended at the end of the owner (project ↔ area: on both sides). The database rejects
 * a duplicate (409 already_linked), an archived end (409 archived: itself or under an archived
 * folder), a folder link to an item outside Resources or in that folder (422) and a viewer (403).
 * `to.type` is optional: the target's kind comes from the registry (`entities`); a given type that is
 * not the live kind is 404, like an invisible target.
 */
export async function addLink(
  trx: Transaction<DB>,
  from: LinkFrom,
  to: LinkTo,
  position?: string,
): Promise<FoundLink> {
  if (to.type === 'area' && from.type !== 'project') throw invalidRequest();
  const owner = await getLive(trx, from.type, from.id);
  await requireEditor(trx, owner.space_id); // a viewer: 403 before any 404/409/422 of the target
  const kind = await registryKind(trx, to.id);
  if (
    kind !== 'area' &&
    kind !== 'document' &&
    kind !== 'task' &&
    kind !== 'event' &&
    kind !== 'inbox'
  ) {
    throw notFound();
  }
  if (to.type !== undefined && to.type !== kind) throw notFound();
  if (kind === 'area' && from.type !== 'project') throw invalidRequest();
  const target = await getLive(trx, kind, to.id);
  if (owner.space_id !== target.space_id) throw crossSpace();
  const spaceId = owner.space_id;
  if (kind === 'area') {
    const row = await trx
      .insertInto('project_areas')
      .values({
        space_id: spaceId,
        project_id: from.id,
        area_id: to.id,
        project_position: position ?? (await appendProjectSide(trx, from.id)),
        area_position: await appendAreaSide(trx, to.id),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { table: 'project_areas', row };
  }
  const row = await trx
    .insertInto('item_links')
    .values({
      space_id: spaceId,
      [`${from.type}_id`]: from.id,
      item_id: to.id,
      position: position ?? (await appendInOwner(trx, from, spaceId)),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { table: 'item_links', row, kind };
}

/** Removes a link: 404 if not visible, 403 if not allowed (a viewer). The database logs it. */
export async function removeLink(trx: Transaction<DB>, id: string): Promise<void> {
  const found = await findLink(trx, id);
  const deleted = await trx
    .deleteFrom(found.table)
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst();
  if (!deleted) throw forbidden();
}

/**
 * Reorders a link (last write wins, not logged). Project ↔ area needs `side` (which list), an item
 * link must not have one (400). 404 not visible, 403 a viewer.
 */
export async function moveLink(
  trx: Transaction<DB>,
  id: string,
  side: 'project' | 'area' | undefined,
  position: string,
): Promise<FoundLink> {
  const found = await findLink(trx, id);
  if ((found.table === 'project_areas') !== (side !== undefined)) throw invalidRequest();
  if (found.table === 'project_areas') {
    const row = await trx
      .updateTable('project_areas')
      .set(side === 'project' ? { project_position: position } : { area_position: position })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw forbidden();
    return { table: 'project_areas', row };
  }
  const row = await trx
    .updateTable('item_links')
    .set({ position })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw forbidden();
  return { table: 'item_links', row, kind: found.kind };
}

/**
 * Undo one `link_log` entry (VH-06; editor, owner). `linked`: removes the link it added (by
 * `link_id`) if it still exists, else 409 already_unlinked (also when the pair was linked again since)
 * → null. `unlinked`: adds the pair again at the end of the owner
 * (both sides for project ↔ area) → the new link; an end trashed or gone 404, archived 409 archived,
 * already linked 409. The
 * undo is logged by the database like any change; the log is never rewritten. An unknown or
 * invisible entry, or one of a trashed space, is 404; a viewer 403.
 */
export async function undoLinkLog(trx: Transaction<DB>, logId: number): Promise<FoundLink | null> {
  const log = await trx
    .selectFrom('link_log')
    .selectAll()
    .where('id', '=', String(logId))
    .executeTakeFirst();
  if (!log) throw notFound();
  await requireLiveSpace(trx, log.space_id);
  // A viewer may read the log but not undo: 403 whatever the link's state (RLS also refuses the write).
  await requireEditor(trx, log.space_id);
  const from = { type: log.owner_type, id: log.owner_id } as LinkFrom;
  // An item is re-added by id: its kind is the live one now (a link survives a type change, 0007).
  const to: LinkTo =
    log.target_type === 'area' ? { type: 'area', id: log.target_id } : { id: log.target_id };
  if (log.op === 'unlinked') return addLink(trx, from, to);
  // The link this entry added (by id): gone, even if the pair was linked again since, is 409.
  const deleted = await trx
    .deleteFrom(log.target_type === 'area' ? 'project_areas' : 'item_links')
    .where('id', '=', log.link_id)
    .returning('id')
    .executeTakeFirst();
  if (!deleted) throw new ApiError(409, 'already_unlinked');
  return null;
}
