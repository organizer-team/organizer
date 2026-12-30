import type { DB } from '@organizer/db';
import {
  firstOccurrenceKey,
  InvalidSeriesError,
  partitionExceptions,
  splitSeries,
  type Series,
} from '@organizer/rules';
import type {
  Exceptions,
  LinkFrom,
  OccurrenceSeriesBody,
  UpdateEventBody,
} from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import {
  ApiError,
  archived,
  editConflict,
  invalidRequest,
  mapDbError,
  notFound,
} from '../errors.js';
import {
  derivedColumns,
  EVENT_FIELD_COLUMNS,
  eventImplied,
  eventTimePatch,
  seriesOf,
} from './events.js';
import { addLink } from './links.js';
import {
  changedKeys,
  changedOverrideFields,
  editedExceptions,
  exceptionConflicts,
  exceptionsOf,
  loadForOccurrence,
  overrideBase,
  seriesExceptions,
} from './occurrences.js';
import {
  appendPosition,
  insertItemEntity,
  patchRow,
  storedHome,
  trashRow,
  type RowOf,
} from './store.js';

/**
 * Whole-series edits of events (para-model f.3, f.4; EV-06 c3, c4, c6, c8): the series PATCH, the
 * occurrence scopes `all` (the series PATCH) and `following` (a split into two events), in the caller's
 * `withUserTx` transaction (RLS applies).
 */

type EventRow = RowOf['event'];
type ToApi = (r: EventRow) => unknown;

/** The row with the given series fields (for `seriesOf`, `eventTimePatch`). */
function withSeries(row: EventRow, s: Series): EventRow {
  return {
    ...row,
    all_day: s.allDay,
    start_local: s.startLocal,
    end_local: s.endLocal,
    start_date: s.startDate,
    end_date: s.endDate,
    timezone: s.timezone,
    rrule: s.rrule,
  } as EventRow;
}

/** The body's series fields (no `scope`). */
function seriesFields(body: OccurrenceSeriesBody): UpdateEventBody {
  const fields: UpdateEventBody & { scope?: OccurrenceSeriesBody['scope'] } = { ...body };
  delete fields.scope;
  return fields;
}

/**
 * `PATCH /api/events/:id` (and scope `all`): edits the whole series with the field-level conflict check
 * (`patchRow`); the exceptions follow (`seriesExceptions`: changed fields stripped, re-keyed on a start
 * change under the same rule pattern, non-occurrences cleared). Keys it rewrites that someone else
 * changed since `baseVersion` conflict per key (old and new key of a re-keyed exception).
 */
export async function patchSeries(
  trx: Transaction<DB>,
  id: string,
  body: UpdateEventBody,
  toApi: ToApi,
): Promise<EventRow> {
  return patchRow(
    trx,
    'event',
    id,
    body,
    EVENT_FIELD_COLUMNS,
    toApi,
    async (cur) => {
      const set: Record<string, unknown> = eventTimePatch(cur, body);
      if (body.title !== undefined) set.title = body.title;
      if (body.description !== undefined) set.description = body.description;
      if (body.location !== undefined) set.location = body.location;
      const nextRow = { ...cur, ...set } as EventRow;
      const before = exceptionsOf(cur);
      const after = seriesExceptions(cur, body, {
        ...seriesOf(nextRow),
        title: nextRow.title,
        description: nextRow.description,
      });
      const mine = changedKeys(before, after);
      if (mine.length > 0) {
        const conflicts = await exceptionConflicts(trx, cur, body.baseVersion, mine);
        if (conflicts.length > 0) throw editConflict(toApi(cur), conflicts);
        set.exceptions = JSON.stringify(after);
      }
      return set;
    },
    (cur) => eventImplied(cur, body),
  );
}

/** 404 for a cancelled occurrence (PATCH): it is no longer an occurrence (8b). */
function requireNotCancelled(current: Exceptions, key: string): void {
  const v = current[key];
  if (v !== undefined && 'cancelled' in v) throw notFound();
}

/** The occurrence is the series' first (EV-06 c8: "this and following" is then "all events"). */
function isFirst(series: Series, key: string): boolean {
  try {
    return firstOccurrenceKey(series) === key;
  } catch (err) {
    if (err instanceof InvalidSeriesError) throw invalidRequest();
    throw err;
  }
}

/**
 * Ends the old series just before `key` (f.4 step 1), with the conflict check of `patchRow`: the
 * body's own fields, plus the rule and start (the cut depends on them) count as changed; the removed
 * exceptions (from the key onward) are checked per key. Returns the updated row and the split.
 */
async function endBefore(
  trx: Transaction<DB>,
  row: EventRow,
  series: Series,
  key: string,
  conflictBody: { baseVersion: number } & Record<string, unknown>,
  toApi: ToApi,
): Promise<{ row: EventRow; tail: Series; moved: Exceptions }> {
  let split: ReturnType<typeof splitSeries>;
  try {
    split = splitSeries(series, key);
  } catch (err) {
    if (err instanceof InvalidSeriesError) throw invalidRequest();
    throw err;
  }
  const current = exceptionsOf(row);
  const { before, from } = partitionExceptions(current, key);
  const updated = await patchRow(
    trx,
    'event',
    row.id,
    conflictBody,
    EVENT_FIELD_COLUMNS,
    toApi,
    async (cur) => {
      const set: Record<string, unknown> = {
        rrule: split.oldRule,
        ...derivedColumns({ ...series, rrule: split.oldRule }),
      };
      const mine = changedKeys(current, before);
      if (mine.length > 0) {
        const conflicts = await exceptionConflicts(trx, cur, conflictBody.baseVersion, mine);
        if (conflicts.length > 0) throw editConflict(toApi(cur), conflicts);
        set.exceptions = JSON.stringify(before);
      }
      return set;
    },
    () => ['rrule', series.allDay ? 'startDate' : 'startLocal'],
  );
  return { row: updated, tail: split.tail, moved: from };
}

/**
 * The refusals a link copy skips: an owner not visible or trashed (404), archived (409), already
 * linked (409), of another space (422), and a folder that no longer accepts the event (422
 * invalid_request, `link_folder_target`). Anything else (403, a 409 conflict from a serialization
 * failure or deadlock, …) fails the whole split.
 */
const SKIPPED_LINK_ERRORS = new Set([
  '404 not_found',
  '409 archived',
  '409 already_linked',
  '422 cross_space',
]);

/**
 * Copies the old series' container links to the new one (f.4 step 2), appended at the end of each
 * owner through the normal insert (so `link_log` records them and `link.created` is sent). A link the
 * database no longer accepts is skipped, each in its own savepoint: an owner trashed or archived, or a
 * folder that no longer accepts the event (b.4: not in Resources, or directly in that folder).
 */
async function copyLinks(trx: Transaction<DB>, fromId: string, toId: string): Promise<void> {
  const { rows } = await sql<{
    project_id: string | null;
    area_id: string | null;
    folder_id: string | null;
  }>`
    select project_id, area_id, folder_id from item_links
     where item_id = ${fromId} order by created_at, id`.execute(trx);
  for (const r of rows) {
    const from: LinkFrom = r.project_id
      ? { type: 'project', id: r.project_id }
      : r.area_id
        ? { type: 'area', id: r.area_id }
        : { type: 'folder', id: r.folder_id! };
    await sql`savepoint series_link_copy`.execute(trx);
    try {
      await addLink(trx, from, { type: 'event', id: toId });
      await sql`release savepoint series_link_copy`.execute(trx);
    } catch (err) {
      await sql`rollback to savepoint series_link_copy`.execute(trx);
      await sql`release savepoint series_link_copy`.execute(trx);
      const api = err instanceof ApiError ? err : mapDbError(err);
      const folderRefused = (err as { constraint?: string }).constraint === 'link_folder_target';
      if (!api || (!folderRefused && !SKIPPED_LINK_ERRORS.has(`${api.status} ${api.code}`))) {
        throw err;
      }
    }
  }
}

/**
 * `PATCH /api/events/:id/occurrences/:key` with scope `all` or `following`. `all`: the series PATCH
 * (`patchSeries`). `following` (f.4): on the first occurrence the same as `all` (EV-06 c8); else the
 * old series ends before the occurrence and a new event starts at it: the body's fields over the old
 * series' (its time fields are the new first occurrence; absent: the occurrence's original times),
 * the rule from the occurrence (the remaining COUNT; a rule in the body replaces it), the same home
 * and folder (appended), the overrides from the occurrence onward (stripped and re-keyed like a series
 * edit, `editExceptions`), and copies of the old series' links. Returns both rows.
 */
export async function patchSeriesScope(
  trx: Transaction<DB>,
  id: string,
  key: string,
  body: OccurrenceSeriesBody,
  toApi: ToApi,
): Promise<{ event: EventRow; newSeries: EventRow | null }> {
  const { row, series, current } = await loadForOccurrence(trx, id, key, body.baseVersion);
  requireNotCancelled(current, key);
  const fields = seriesFields(body);
  if (body.scope === 'all' || isFirst(series, key)) {
    return { event: await patchSeries(trx, id, fields, toApi), newSeries: null };
  }
  const { row: old, tail, moved } = await endBefore(trx, row, series, key, fields, toApi);

  // the new series: the tail (the old series from the occurrence) with the body's fields
  const tailRow = withSeries(row, tail);
  const set = eventTimePatch(tailRow, fields);
  const next = { ...tailRow, ...set } as EventRow;
  const nextSeries = seriesOf(next);
  const derived = derivedColumns(nextSeries);
  const title = fields.title ?? row.title;
  const description = fields.description ?? row.description;
  const strip = changedOverrideFields(
    overrideBase({ ...tailRow, title: row.title, description: row.description }),
    fields,
  );
  const exceptions = editedExceptions(tail, { ...nextSeries, title, description }, moved, strip);
  const home = storedHome(row);
  const position = await appendPosition(trx, 'event', row.space_id, home);
  const newId = await insertItemEntity(trx, 'event', row.space_id, title, description);
  const created = await trx
    .insertInto('events')
    .values({
      id: newId,
      space_id: row.space_id,
      home: row.home,
      folder_id: row.folder_id,
      all_day: nextSeries.allDay,
      start_local: nextSeries.startLocal,
      end_local: nextSeries.endLocal,
      start_date: nextSeries.startDate,
      end_date: nextSeries.endDate,
      timezone: nextSeries.timezone,
      rrule: nextSeries.rrule,
      ...derived,
      location: fields.location !== undefined ? fields.location : row.location,
      reminders: row.reminders,
      attendee_ids: row.attendee_ids,
      labels: row.labels,
      exceptions: JSON.stringify(exceptions),
      position,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await copyLinks(trx, row.id, created.id);
  return { event: old, newSeries: { ...created, title, description } };
}

/**
 * `DELETE /api/events/:id/occurrences/:key` with scope `all` (the series to the trash, archived or
 * not; no conflict check, like `DELETE /api/events/:id`) or `following` (f.4 step 3: the series ends before the
 * occurrence; on the first occurrence the series goes to the trash). Null: trashed.
 */
export async function deleteSeriesScope(
  trx: Transaction<DB>,
  id: string,
  key: string,
  scope: 'following' | 'all',
  baseVersion: number,
  toApi: ToApi,
): Promise<EventRow | null> {
  const { row, series, isArchived } = await loadForOccurrence(trx, id, key, baseVersion, true);
  if (scope === 'all' || isFirst(series, key)) {
    await trashRow(trx, 'event', id); // also an archived event (ADR-021: trash is allowed)
    return null;
  }
  if (isArchived) throw archived();
  return (await endBefore(trx, row, series, key, { baseVersion }, toApi)).row;
}
