import type { DB } from '@organizer/db';
import {
  expandSeries,
  InvalidSeriesError,
  localToInstant,
  MAX_PER_REQUEST,
  RangeTooLargeError,
  type ExpandRange,
  type Occurrence as Expanded,
} from '@organizer/rules';
import {
  MAX_CALENDAR_DAYS,
  type CalendarQuery,
  type CalendarType,
  type Occurrence,
  type ProjectDeadline,
} from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { rangeTooLarge } from '../errors.js';
import { seriesOf } from './events.js';
import { activeInList, liveFoldersCte, requireLiveSpace, type RowOf } from './store.js';

/**
 * `GET /api/spaces/:id/calendar` (para-model i.5, f.5; D28, EV-07): event occurrences, tasks by due date
 * and project deadlines of `[from, to)`. Any member (RLS); only active rows (`activeInList`, not
 * archived, not trashed, no archived or trashed folder above). Not paginated: the range is at most 366
 * days and the expansion at most 1000 occurrences per series and 5000 per request (422
 * `range_too_large`).
 */

const DAY_MS = 86_400_000;
const ALL: readonly CalendarType[] = ['events', 'tasks', 'projects'];

/** 422 range_too_large unless `to - from` is at most 366 days (the query schema has `to > from`). */
export function checkCalendarRange(q: Pick<CalendarQuery, 'from' | 'to'>): void {
  const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / DAY_MS;
  if (days > MAX_CALENDAR_DAYS) throw rangeTooLarge();
}

/** Logs a stored event that cannot be expanded (the request logger's `warn`). */
export type WarnFn = (obj: Record<string, unknown>, msg: string) => void;

/**
 * The occurrences of the candidate rows: at most 1000 per series and 5000 in total (else
 * `RangeTooLargeError`). A stored row that cannot be expanded (`InvalidSeriesError`, e.g. a zone the
 * runtime no longer knows) is skipped with a warning instead of failing the whole calendar.
 */
export function expandRows(
  rows: readonly RowOf['event'][],
  range: ExpandRange,
  warn: WarnFn,
): { row: RowOf['event']; occurrences: Expanded[] }[] {
  const out: { row: RowOf['event']; occurrences: Expanded[] }[] = [];
  let total = 0;
  for (const row of rows) {
    let occurrences: Expanded[];
    try {
      occurrences = expandSeries(seriesOf(row), range);
    } catch (err) {
      if (!(err instanceof InvalidSeriesError)) throw err;
      warn({ eventId: row.id, err: err.message }, 'calendar: event skipped, cannot be expanded');
      continue;
    }
    total += occurrences.length;
    if (total > MAX_PER_REQUEST) throw new RangeTooLargeError('too many occurrences');
    out.push({ row, occurrences });
  }
  return out;
}

export async function loadCalendar(
  trx: Transaction<DB>,
  spaceId: string,
  q: CalendarQuery,
  warn: WarnFn,
): Promise<{ events: Occurrence[]; tasks: RowOf['task'][]; projects: ProjectDeadline[] }> {
  await requireLiveSpace(trx, spaceId);
  const types = new Set(q.types ?? ALL);
  // the instants of the range: [from 00:00, to 00:00) in the viewer's zone (the expansion's zone code)
  const range = {
    from: localToInstant(`${q.from}T00:00`, q.tz),
    to: localToInstant(`${q.to}T00:00`, q.tz),
    fromDate: q.from,
    toDate: q.to,
  };

  let events: Occurrence[] = [];
  if (types.has('events')) {
    // Candidate series (f.5): the first occurrence starts before `to` and the last ends after `from`
    // (or never ends); widened by one day for all-day events, whose instants are their dates at
    // 00:00 UTC. The expansion keeps only what overlaps.
    const { rows } = await sql<RowOf['event']>`
      ${liveFoldersCte(spaceId)}
      select t.* from events t
       where t.space_id = ${spaceId} and ${activeInList('event')}
         and t.start_at < ${range.to}::timestamptz + interval '1 day'
         and (t.recurrence_end_at is null
              or t.recurrence_end_at > ${range.from}::timestamptz - interval '1 day')`.execute(trx);
    try {
      events = expandRows(rows, range, warn).flatMap(({ row, occurrences }) =>
        occurrences.map((o) => ({
          eventId: row.id,
          key: o.key,
          title: row.title,
          startsAt: o.startsAt.toISOString(),
          endsAt: o.endsAt.toISOString(),
          allDay: row.all_day,
          ...(o.startDate === undefined ? {} : { startDate: o.startDate, endDate: o.endDate }),
          timezone: row.timezone,
          recurring: row.rrule !== null,
          modified: false,
        })),
      );
    } catch (err) {
      if (err instanceof RangeTooLargeError) throw rangeTooLarge();
      throw err;
    }
    events.sort(
      (a, b) =>
        Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
        (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
  }

  let tasks: RowOf['task'][] = [];
  if (types.has('tasks')) {
    // due dates in [from, to), done ones included (the client may hide them)
    const { rows } = await sql<RowOf['task']>`
      ${liveFoldersCte(spaceId)}
      select t.* from tasks t
       where t.space_id = ${spaceId} and ${activeInList('task')}
         and t.due_date >= ${q.from}::date and t.due_date < ${q.to}::date
       order by t.due_date, t.id`.execute(trx);
    tasks = rows;
  }

  let projects: ProjectDeadline[] = [];
  if (types.has('projects')) {
    // deadlines in [from, to), active and completed
    const { rows } = await sql<ProjectDeadline>`
      select t.id, t.title, t.deadline, t.status from projects t
       where t.space_id = ${spaceId} and ${activeInList('project')}
         and t.deadline >= ${q.from}::date and t.deadline < ${q.to}::date
       order by t.deadline, t.id`.execute(trx);
    projects = rows;
  }
  return { events, tasks, projects };
}
