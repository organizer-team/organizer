import type { DB } from '@organizer/db';
import type {
  KindChangeBody,
  KindChangeWarning,
  SendBody,
  SwitchableKind,
  UpdateEventBody,
} from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import {
  ApiError,
  archived,
  editConflict,
  invalidRequest,
  notClassified,
  notFound,
  notInInbox,
} from '../errors.js';
import { carryOver, carrySource } from './carry-over.js';
import { derivedColumns, eventTimePatch, seriesOf } from './events.js';
import { apiFields, getRevision } from './history.js';
import { exceptionsOf, seriesExceptions } from './occurrences.js';
import {
  appendPosition,
  kindHome,
  lockLive,
  requireTargetFolder,
  TABLE,
  type ItemKind,
  type RowOf,
} from './store.js';

/**
 * Type change and Send (capture-classify.md 5.2–5.4, 6, 7, 12; ADR-030, ADR-033, ADR-035, ADR-038).
 * The route reads the item's kind from `entities` (`:id` is any item); the database writes the change
 * (`change_item_kind`, security definer: the old kind's row sleeps, the new one is woken or inserted in
 * the Inbox; one revision, one `entity.kind_changed`). Everything runs in the caller's `withUserTx`.
 */

/** The API mapper of each item kind (`toDocument`, … of `routes/content.ts`). */
export type ItemMappers = { [K in ItemKind]: (row: RowOf[K]) => unknown };

/** The live kind of item `id` (RLS: members): 404 not visible, 400 a project, area or folder id. */
export async function itemKindOf(trx: Transaction<DB>, id: string): Promise<SwitchableKind> {
  const { rows } = await sql<{ kind: string }>`
    select kind::text as kind from entities where id = ${id}`.execute(trx);
  const kind = rows[0]?.kind;
  if (kind === undefined) throw notFound();
  if (kind !== 'inbox' && kind !== 'document' && kind !== 'task' && kind !== 'event') {
    throw invalidRequest();
  }
  return kind;
}

/** The live row of item `id` locked (404 / 403 as `lockLive`), 409 archived (itself or its folder chain). */
export async function lockEditable<K extends ItemKind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K]> {
  const row = await lockLive(trx, kind, id);
  const { rows } = await sql<{ state: string | null }>`
    select item_state(${kind}::entity_type, ${id}) as state`.execute(trx);
  if (rows[0]?.state === 'archived') throw archived();
  return row;
}

/** True if the kind of `id` changed after version `base` (a revision of another kind, or `kind` changed). */
async function kindChangedSince(
  trx: Transaction<DB>,
  id: string,
  kind: ItemKind,
  base: number,
): Promise<boolean> {
  const { rows } = await sql<{ changed: boolean }>`
    select exists (select 1 from revisions r
                    where r.entity_id = ${id} and r.version > ${base}
                      and (r.entity_type <> ${kind}::entity_type or 'kind' = any (r.changed_fields)))
           as changed`.execute(trx);
  return rows[0]?.changed === true;
}

/**
 * The 409 of a stale `baseVersion` (5.2: a type change replaces the whole object, so any change since
 * conflicts, no merge): `conflictingFields: ["kind"]` when the kind changed since, else the API fields
 * changed since (`["version"]` if only fields the API does not expose changed).
 */
async function staleConflict<K extends ItemKind>(
  trx: Transaction<DB>,
  kind: K,
  row: RowOf[K],
  base: number,
  toApi: (row: RowOf[K]) => unknown,
): Promise<ApiError> {
  if (await kindChangedSince(trx, row.id, kind, base)) return editConflict(toApi(row), ['kind']);
  const { rows } = await sql<{ f: string[] }>`
    select changed_fields_since(${row.id}, ${base}) as f`.execute(trx);
  const fields = apiFields(kind, rows[0]?.f ?? []);
  return editConflict(toApi(row), fields.length > 0 ? fields : ['version']);
}

/**
 * The new kind's columns from the request's `fields` over `base` (carry-over or dormant values).
 * `zoneKnown`: `base` is a dormant event row (its `timezone` is real); otherwise a timed event needs
 * `fields.timezone` (400; only an all-day event may keep the carry-over's `UTC`). `nowIso` is the
 * request clock (a task set done here gets it as `completed_at`).
 */
function applyFields(
  to: SwitchableKind,
  base: Record<string, unknown>,
  fields: Record<string, unknown>,
  nowIso: string,
  zoneKnown: boolean,
): Record<string, unknown> {
  const v = { ...base };
  const f = fields as Record<string, unknown> & { [k: string]: unknown };
  if (f.title !== undefined) v.title = f.title;
  if (to === 'inbox') {
    if (f.text !== undefined) v.text = f.text;
  } else if (to === 'task') {
    if (f.description !== undefined) v.description = f.description;
    if (f.dueDate !== undefined) v.due_date = f.dueDate;
    if (f.assigneeId !== undefined) v.assignee_id = f.assigneeId;
    if (f.priority !== undefined) v.priority = f.priority;
    const status = (v.status as string | undefined) ?? 'todo';
    if (f.status !== undefined && f.status !== status) {
      v.status = f.status;
      v.completed_at = f.status === 'done' ? nowIso : null;
    }
  } else if (to === 'event') {
    const cur = {
      title: (base.title as string | undefined) ?? '',
      description: (base.description as string | undefined) ?? '',
      exceptions: base.exceptions ?? {},
      all_day: v.all_day === true,
      start_local: (v.start_local as string | null) ?? null,
      end_local: (v.end_local as string | null) ?? null,
      start_date: (v.start_date as string | null) ?? null,
      end_date: (v.end_date as string | null) ?? null,
      timezone: (v.timezone as string | undefined) ?? 'UTC',
      rrule: (v.rrule as string | null) ?? null,
    } as unknown as RowOf['event'];
    const body = { baseVersion: 1, ...fields } as UpdateEventBody;
    const time = eventTimePatch(cur, body);
    if (f.description !== undefined) v.description = f.description;
    if (f.location !== undefined) v.location = f.location;
    Object.assign(v, {
      all_day: cur.all_day,
      start_local: cur.start_local,
      end_local: cur.end_local,
      start_date: cur.start_date,
      end_date: cur.end_date,
      timezone: cur.timezone,
      rrule: cur.rrule,
      ...time,
    });
    const series = seriesOf(v as unknown as RowOf['event']);
    if (!series.allDay && !zoneKnown && f.timezone === undefined) throw invalidRequest();
    if (
      series.allDay ? series.endDate! < series.startDate! : series.endLocal! < series.startLocal!
    ) {
      throw invalidRequest();
    }
    // a woken series whose start or rule the fields move: its overrides follow like a series PATCH
    if (zoneKnown && Object.keys(exceptionsOf(cur)).length > 0) {
      v.exceptions = seriesExceptions(cur, body, {
        ...series,
        title: v.title as string,
        description: v.description as string,
      });
    }
    const d = derivedColumns(series);
    v.start_at = d.start_at.toISOString();
    v.end_at = d.end_at.toISOString();
    v.recurrence_end_at = d.recurrence_end_at === null ? null : d.recurrence_end_at.toISOString();
  }
  return v;
}

export interface KindChangeOutcome {
  row: RowOf[ItemKind];
  kind: SwitchableKind;
  previousKind: SwitchableKind;
  carried: string[];
  warnings: KindChangeWarning[];
}

/**
 * `POST /api/items/:id/kind` (5.2): 404 not visible or trashed, 403 a viewer, 409 archived,
 * `baseVersion` above the entity version 422, below 409 conflict (`staleConflict`); the same kind: the
 * current row, nothing written. Otherwise the new kind's values: its dormant row's (later changes) or
 * the carry-over (first time, section 6), the request's `fields` over them; then `change_item_kind`.
 */
export async function changeKind(
  trx: Transaction<DB>,
  id: string,
  body: KindChangeBody,
  today: string,
  nowMs: number,
  toApi: ItemMappers,
): Promise<KindChangeOutcome> {
  const from = await itemKindOf(trx, id);
  const row = (await lockEditable(trx, from, id)) as RowOf[ItemKind];
  const map = toApi[from] as (row: RowOf[ItemKind]) => unknown;
  if (body.baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (body.baseVersion < row.version) {
    throw await staleConflict(trx, from, row, body.baseVersion, map);
  }
  if (body.kind === from) {
    return { row, kind: from, previousKind: from, carried: [], warnings: [] };
  }
  const { rows: dormant } = await sql<{ v: Record<string, unknown> | null }>`
    select item_dormant_values(${id}, ${body.kind}::entity_type) as v`.execute(trx);
  let base: Record<string, unknown>;
  let carried: string[] = [];
  let warnings: KindChangeWarning[] = [];
  const zoneKnown = !!dormant[0]?.v;
  if (dormant[0]?.v) {
    base = dormant[0].v;
  } else {
    const c = carryOver(
      carrySource(from, row as unknown as Record<string, unknown>),
      body.kind,
      today,
    );
    base = c.values;
    carried = c.carried;
    warnings = c.warnings;
  }
  const fields = (body.fields ?? {}) as Record<string, unknown>;
  const values = applyFields(body.kind, base, fields, new Date(nowMs).toISOString(), zoneKnown);
  // a field the request sets is not "carried"
  carried = carried.filter((f) => fields[f] === undefined);
  await sql`select change_item_kind(${id}, ${body.kind}::entity_type, ${body.baseVersion},
                                    ${JSON.stringify(values)}::jsonb)`.execute(trx);
  const next = await readLive(trx, body.kind, id);
  return { row: next, kind: body.kind, previousKind: from, carried, warnings };
}

export async function readLive(
  trx: Transaction<DB>,
  kind: ItemKind,
  id: string,
): Promise<RowOf[ItemKind]> {
  const { rows } = await sql<RowOf[ItemKind]>`
    select * from ${sql.table(TABLE[kind])} where id = ${id}`.execute(trx);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/**
 * Send (5.3): from the Inbox to the kind's home (task → Tasks, event → the Calendar, document → the
 * Resources root or `folderId`). 404 not visible or trashed, 403 a viewer, 409 archived, kind `inbox` 422
 * not_classified, not in the Inbox 409 not_in_inbox, `folderId` for a task or event 400, a folder 404 /
 * 422 cross_space / 409 parent_trashed / archived; `baseVersion` above 422, below: 409 conflict only if
 * the kind changed since (other changes do not block a Send, a move). One revision (home, folderId),
 * `<kind>.updated`.
 */
export async function sendItem(
  trx: Transaction<DB>,
  id: string,
  body: Pick<SendBody, 'baseVersion' | 'folderId' | 'position'>,
  toApi: ItemMappers,
): Promise<{ row: RowOf[ItemKind]; kind: SwitchableKind }> {
  const kind = await itemKindOf(trx, id);
  const row = (await lockEditable(trx, kind, id)) as RowOf[ItemKind];
  if (kind === 'inbox') throw notClassified();
  if (body.folderId !== undefined && kind !== 'document') throw invalidRequest();
  if (body.baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (body.baseVersion < row.version && (await kindChangedSince(trx, id, kind, body.baseVersion))) {
    const map = toApi[kind] as (row: RowOf[ItemKind]) => unknown;
    throw editConflict(map(row), ['kind']);
  }
  if (row.home !== 'inbox') throw notInInbox();
  const target = { ...kindHome(kind) };
  if (typeof body.folderId === 'string') {
    await requireTargetFolder(trx, row.space_id, body.folderId);
    target.folderId = body.folderId;
  }
  const position = body.position ?? (await appendPosition(trx, kind, row.space_id, target));
  const { rows } = await sql<RowOf[ItemKind]>`
    update ${sql.table(TABLE[kind])}
       set home = ${target.home}::item_home, folder_id = ${target.folderId}::uuid, position = ${position}
     where id = ${id} returning *`.execute(trx);
  if (!rows[0]) throw notFound();
  return { row: rows[0], kind };
}

/**
 * A version restore whose snapshot is of another kind than the item's current one (capture-classify.md
 * 7, ADR-033): a type change through `change_item_kind` with the restore version (the snapshot's values,
 * one revision `op = restore`, the item in the Inbox, `entity.kind_changed`). Returns null when the
 * version is of the current kind (the caller restores as before). `baseVersion` checks like a restore.
 */
export async function restoreOtherKind(
  trx: Transaction<DB>,
  pathKind: ItemKind,
  id: string,
  version: number,
  baseVersion: number,
  toApi: ItemMappers,
): Promise<{ row: RowOf[ItemKind]; kind: SwitchableKind } | null> {
  const { rows } = await sql<{ entity_type: string }>`
    select entity_type::text from revisions where entity_id = ${id} and version = ${version}`.execute(
    trx,
  );
  const snapKind = rows[0]?.entity_type;
  if (snapKind === undefined || snapKind === pathKind) return null;
  if (
    snapKind !== 'inbox' &&
    snapKind !== 'document' &&
    snapKind !== 'task' &&
    snapKind !== 'event'
  ) {
    return null;
  }
  const row = (await lockEditable(trx, pathKind, id)) as RowOf[ItemKind];
  await getRevision(trx, snapKind, id, version);
  const map = toApi[pathKind] as (row: RowOf[ItemKind]) => unknown;
  if (baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (baseVersion < row.version) {
    const { rows: f } = await sql<{ f: string[] }>`
      select changed_fields_since(${id}, ${baseVersion}) as f`.execute(trx);
    const fields = apiFields(pathKind, f[0]?.f ?? []);
    throw editConflict(map(row), fields.length > 0 ? fields : ['version']);
  }
  // the snapshot's own values (an event: also its stored derived instants), checked in the database
  await sql`select change_item_kind(${id}, ${snapKind}::entity_type, ${baseVersion}, '{}'::jsonb,
                                    ${version})`.execute(trx);
  return { row: await readLive(trx, snapKind, id), kind: snapKind };
}
