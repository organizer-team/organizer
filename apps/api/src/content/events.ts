import type { DB, Registry } from '@organizer/db';
import { InvalidSeriesError, seriesBounds, type Series } from '@organizer/rules';
import type { EntityEventConfigInput, EntityEventConfigPatch } from '@organizer/shared';
import { sql, type Selectable, type Transaction } from 'kysely';
import { invalidRequest } from '../errors.js';

type EventFields = Pick<
  Selectable<Registry>,
  'all_day' | 'start_local' | 'end_local' | 'start_date' | 'end_date' | 'timezone' | 'rrule'
>;

/**
 * A `timestamp` (without zone) as the API's `YYYY-MM-DDTHH:mm`.
 */
export const localOf = (v: string | Date | null | undefined): string | null => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 16);
  return String(v).replace(' ', 'T').slice(0, 16);
};

/** The expansion's view of a registry event row (or revision snapshot). */
export function seriesOf(r: EventFields): Series {
  return {
    allDay: r.all_day,
    startLocal: localOf(r.start_local),
    endLocal: localOf(r.end_local),
    startDate: r.start_date ?? null,
    endDate: r.end_date ?? null,
    timezone: r.timezone ?? 'UTC',
    rrule: r.rrule ?? null,
  };
}

/** The derived columns of a series; an invalid one is 400. */
export function derivedColumns(series: Series): {
  start_at: Date;
  end_at: Date;
  recurrence_end_at: Date | null;
} {
  try {
    const b = seriesBounds(series);
    return { start_at: b.startAt, end_at: b.endAt, recurrence_end_at: b.recurrenceEndAt };
  } catch (err) {
    if (err instanceof InvalidSeriesError) throw invalidRequest();
    throw err;
  }
}

/**
 * Computes the DB columns for a newly attached event config (`POST /entities` or attaching event in `PATCH`).
 */
export function eventCreateColumns(input: EntityEventConfigInput): Record<string, unknown> {
  const allDay = input.allDay ?? false;
  const timezone = input.timezone ?? 'UTC';
  if (allDay) {
    if (!input.startDate || !input.endDate) throw invalidRequest();
    if (input.startLocal !== undefined && input.startLocal !== null) throw invalidRequest();
    if (input.endLocal !== undefined && input.endLocal !== null) throw invalidRequest();
  } else {
    if (!input.startLocal || !input.endLocal) throw invalidRequest();
    if (input.startDate !== undefined && input.startDate !== null) throw invalidRequest();
    if (input.endDate !== undefined && input.endDate !== null) throw invalidRequest();
  }
  const series: Series = {
    allDay,
    startLocal: allDay ? null : (input.startLocal ?? null),
    endLocal: allDay ? null : (input.endLocal ?? null),
    startDate: allDay ? (input.startDate ?? null) : null,
    endDate: allDay ? (input.endDate ?? null) : null,
    timezone,
    rrule: input.rrule ?? null,
  };
  const d = derivedColumns(series);
  return {
    calendar_id: input.calendarId,
    all_day: allDay,
    start_local: series.startLocal,
    end_local: series.endLocal,
    start_date: series.startDate,
    end_date: series.endDate,
    timezone,
    rrule: series.rrule,
    exceptions: input.exceptions ?? {},
    location: input.location ?? null,
    ...d,
  };
}

/**
 * Computes the DB columns for patching an existing event on a `registry` row.
 */
export function eventPatchColumns(
  cur: Selectable<Registry>,
  patch: EntityEventConfigPatch,
): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  if (patch.calendarId !== undefined) set.calendar_id = patch.calendarId;
  if (patch.location !== undefined) set.location = patch.location;
  if (patch.exceptions !== undefined) set.exceptions = patch.exceptions;

  const hasTimeChange =
    patch.allDay !== undefined ||
    patch.startLocal !== undefined ||
    patch.endLocal !== undefined ||
    patch.startDate !== undefined ||
    patch.endDate !== undefined ||
    patch.timezone !== undefined ||
    patch.rrule !== undefined;

  if (!hasTimeChange) return set;

  const allDay = patch.allDay ?? cur.all_day;
  const switching = allDay !== cur.all_day;
  const timezone =
    patch.timezone !== undefined ? (patch.timezone ?? 'UTC') : (cur.timezone ?? 'UTC');
  const rrule = patch.rrule !== undefined ? patch.rrule : cur.rrule;

  if (allDay) {
    if (patch.startLocal !== undefined && patch.startLocal !== null) throw invalidRequest();
    if (patch.endLocal !== undefined && patch.endLocal !== null) throw invalidRequest();
    if (switching && (!patch.startDate || !patch.endDate)) throw invalidRequest();
    set.all_day = true;
    set.start_local = null;
    set.end_local = null;
    set.start_date = patch.startDate !== undefined ? patch.startDate : cur.start_date;
    set.end_date = patch.endDate !== undefined ? patch.endDate : cur.end_date;
  } else {
    if (patch.startDate !== undefined && patch.startDate !== null) throw invalidRequest();
    if (patch.endDate !== undefined && patch.endDate !== null) throw invalidRequest();
    if (switching && (!patch.startLocal || !patch.endLocal)) throw invalidRequest();
    set.all_day = false;
    set.start_date = null;
    set.end_date = null;
    set.start_local = patch.startLocal !== undefined ? patch.startLocal : localOf(cur.start_local);
    set.end_local = patch.endLocal !== undefined ? patch.endLocal : localOf(cur.end_local);
  }
  set.timezone = timezone;
  set.rrule = rrule;

  const series: Series = {
    allDay,
    startLocal: (set.start_local as string | null) ?? null,
    endLocal: (set.end_local as string | null) ?? null,
    startDate: (set.start_date as string | null) ?? null,
    endDate: (set.end_date as string | null) ?? null,
    timezone,
    rrule: rrule ?? null,
  };
  return { ...set, ...derivedColumns(series) };
}

/**
 * Clears all event columns on a `registry` row.
 */
export function eventClearColumns(): Record<string, unknown> {
  return {
    calendar_id: null,
    all_day: false,
    start_local: null,
    end_local: null,
    start_date: null,
    end_date: null,
    timezone: null,
    rrule: null,
    exceptions: {},
    location: null,
    start_at: null,
    end_at: null,
    recurrence_end_at: null,
  };
}

/**
 * Before a version restore: writes the derived columns computed from the revision snapshot's local
 * fields, if the snapshot has a `calendar_id`.
 */
export async function writeDerivedOf(
  trx: Transaction<DB>,
  id: string,
  snapshot: Record<string, unknown>,
): Promise<void> {
  if (!snapshot.calendar_id) {
    await sql`
      update registry set start_at = null, end_at = null, recurrence_end_at = null
       where id = ${id}`.execute(trx);
    return;
  }
  const d = derivedColumns(seriesOf(snapshot as unknown as EventFields));
  await sql`
    update registry set start_at = ${d.start_at}, end_at = ${d.end_at},
                        recurrence_end_at = ${d.recurrence_end_at}
     where id = ${id}`.execute(trx);
}
