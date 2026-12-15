import type { DB } from '@organizer/db';
import { InvalidSeriesError, seriesBounds, type Series } from '@organizer/rules';
import type { UpdateEventBody } from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { invalidRequest } from '../errors.js';
import type { RowOf } from './store.js';

/**
 * Events (para-model f.2, ADR-023): the stored fields are local (wall clock in `timezone`, or plain
 * dates); `start_at`, `end_at` and `recurrence_end_at` are derived here, with the expansion's zone code
 * (`@organizer/rules`), on every write of a time field and after a version restore. They never make a
 * version of their own (`meta_changed_fields` excludes them).
 */

type EventRow = RowOf['event'];

/**
 * A `timestamp` (without zone) as the API's `YYYY-MM-DDTHH:mm`: pg sends `YYYY-MM-DD HH:MM:SS`
 * (createDb keeps it as text), a revision snapshot `YYYY-MM-DDTHH:MM:SS`.
 */
export const localOf = (v: string | Date | null | undefined): string | null =>
  v === null || v === undefined ? null : String(v).replace(' ', 'T').slice(0, 16);

/** The expansion's view of an event row (or revision snapshot). */
export function seriesOf(
  r: Pick<
    EventRow,
    'all_day' | 'start_local' | 'end_local' | 'start_date' | 'end_date' | 'timezone' | 'rrule'
  >,
): Series {
  return {
    allDay: r.all_day,
    startLocal: localOf(r.start_local),
    endLocal: localOf(r.end_local),
    startDate: r.start_date ?? null,
    endDate: r.end_date ?? null,
    timezone: r.timezone,
    rrule: r.rrule ?? null,
  };
}

/** The derived columns of a series; an invalid one (zone, fields, UNTIL, a rule without dates) is 400. */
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
 * Before a version restore (para-model g): writes the derived columns computed from the revision
 * snapshot's local fields, in the caller's transaction. That write makes no version and no
 * notification (`meta_changed_fields` excludes the derived columns), so the version `restore_revision`
 * then creates snapshots the right instants. If the restore fails, the transaction undoes it.
 */
export async function writeDerivedOf(
  trx: Transaction<DB>,
  id: string,
  snapshot: Record<string, unknown>,
): Promise<void> {
  const d = derivedColumns(seriesOf(snapshot as unknown as EventRow));
  await sql`
    update events set start_at = ${d.start_at}, end_at = ${d.end_at},
                      recurrence_end_at = ${d.recurrence_end_at}
     where id = ${id}`.execute(trx);
}

/** API field of an event PATCH body → the columns it writes (for the conflict check). */
export const EVENT_FIELD_COLUMNS = {
  title: ['title'],
  description: ['description'],
  allDay: ['all_day'],
  startLocal: ['start_local'],
  endLocal: ['end_local'],
  startDate: ['start_date'],
  endDate: ['end_date'],
  timezone: ['timezone'],
  rrule: ['rrule'],
  location: ['location'],
} as const;

/** The time fields of an event PATCH that change the derived instants. */
const EVENT_TIME_FIELDS = [
  'allDay',
  'startLocal',
  'endLocal',
  'startDate',
  'endDate',
  'timezone',
  'rrule',
] as const;

/**
 * The columns an event PATCH writes for its time fields (para-model f.2), from the merged event: the
 * fields must fit its kind (`startLocal` / `endLocal` on a timed event, `startDate` / `endDate` on an
 * all-day one, else 400); switching `allDay` needs both fields of the new kind and clears the other
 * pair. A new `timezone` keeps the wall clock and moves the instants (EV-04 c3). The derived instants
 * are recomputed; an invalid result (end before start, the rule's UNTIL form, UNTIL before the start,
 * a rule without dates) is 400. The whole series is edited ("only this event": the occurrence routes;
 * exceptions are stripped and pruned by `seriesExceptions`).
 */
export function eventTimePatch(
  cur: RowOf['event'],
  body: UpdateEventBody,
): Record<string, unknown> {
  if (!EVENT_TIME_FIELDS.some((f) => body[f] !== undefined)) return {};
  const allDay = body.allDay ?? cur.all_day;
  const switching = allDay !== cur.all_day;
  const set: Record<string, unknown> = {};
  if (allDay) {
    if (body.startLocal !== undefined || body.endLocal !== undefined) throw invalidRequest();
    if (switching && (body.startDate === undefined || body.endDate === undefined)) {
      throw invalidRequest();
    }
  } else {
    if (body.startDate !== undefined || body.endDate !== undefined) throw invalidRequest();
    if (switching && (body.startLocal === undefined || body.endLocal === undefined)) {
      throw invalidRequest();
    }
  }
  const series = {
    allDay,
    startLocal: allDay ? null : (body.startLocal ?? localOf(cur.start_local)),
    endLocal: allDay ? null : (body.endLocal ?? localOf(cur.end_local)),
    startDate: allDay ? (body.startDate ?? cur.start_date) : null,
    endDate: allDay ? (body.endDate ?? cur.end_date) : null,
    timezone: body.timezone ?? cur.timezone,
    rrule: body.rrule !== undefined ? body.rrule : cur.rrule,
  };
  Object.assign(set, derivedColumns(series));
  if (switching) set.all_day = allDay;
  if (switching || body.startLocal !== undefined) set.start_local = series.startLocal;
  if (switching || body.endLocal !== undefined) set.end_local = series.endLocal;
  if (switching || body.startDate !== undefined) set.start_date = series.startDate;
  if (switching || body.endDate !== undefined) set.end_date = series.endDate;
  if (body.timezone !== undefined) set.timezone = body.timezone;
  if (body.rrule !== undefined) set.rrule = body.rrule;
  return set;
}

/**
 * Fields an event PATCH depends on without naming them (conflict check): switching `allDay` clears the
 * other pair of time fields; a rule with UNTIL is only valid for the current `allDay` (the UNTIL form),
 * so a concurrent `allDay` switch is a 409 conflict rather than a 400.
 */
export function eventImplied(cur: RowOf['event'], body: UpdateEventBody): string[] {
  if (body.allDay === undefined) {
    return body.rrule != null && body.rrule.includes('UNTIL=') ? ['allDay'] : [];
  }
  if (body.allDay === cur.all_day) return [];
  return body.allDay ? ['startLocal', 'endLocal'] : ['startDate', 'endDate'];
}
