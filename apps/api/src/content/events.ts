import type { DB } from '@organizer/db';
import { InvalidSeriesError, seriesBounds, type Series } from '@organizer/rules';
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
