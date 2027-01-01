import type { DB, ItemHome } from '@organizer/db';
import { instantToLocal } from '@organizer/rules';
import {
  AGENDA_DAY_MAX,
  AGENDA_OVERDUE_MAX,
  type AgendaDeadline,
  type AgendaEvent,
  type AgendaItem,
  type AgendaLink,
  type AgendaQuery,
  type AgendaResponse,
  type AgendaRoutineCompletion,
  type AgendaTask,
  type AgendaType,
  type Occurrence,
} from '@organizer/shared';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { addDays, daysBetween, localDay, type LocalDay } from './agenda-days.js';
import { loadCalendar, type WarnFn } from './calendar.js';
import { activeInList, liveFoldersCte, requireLiveSpace } from './store.js';
import { formerExpr } from './tasks-list.js';

/**
 * `GET /api/spaces/:id/agenda` (NV-13, NV-14; decisions 43, 50): what is running now, overdue, today
 * and tomorrow in the path space, every day boundary local midnight in `tz`. Any member (RLS); only
 * active rows (`activeInList`). A constant number of queries whatever the number of entries: the
 * space check, the calendar's two event queries (`loadCalendar`, the expansion of `[today, today + 2)`),
 * one for tasks (three buckets), one for project deadlines (three buckets), one for routine
 * completions and one for the links of every entry. Filters on tasks, completions and deadlines run in
 * SQL (so the caps and `overdueTotal` see them); events are filtered after the expansion.
 *
 * Choices: a multi-day occurrence covers more than one local day in `tz` (timed: from the local date
 * of its start to that of its end, an end at exactly local midnight belonging to the day before; all-
 * day: `startDate` to `endDate`); the Now block takes only timed single-day ones. A done task whose
 * completion is a routine's last one (a `task_completions` row with the same `completed_at`, logged
 * today) is shown as that routine completion only. Order inside a day (a total order, so the
 * result never depends on input order or on when it runs): first one group of all-day and multi-day
 * occurrences and project deadlines by local wall-clock start in `tz` (`YYYY-MM-DDTHH:mm`: an all-day
 * occurrence `startDate` 00:00, a timed one its local start, a deadline its date 00:00), then kind (event before
 * deadline), title in byte order, id, occurrence key; then one chronological sequence of timed
 * single-day occurrences (by start) and done tasks and routine completions (by completion time), ties
 * event < task < routine completion, then id, then occurrence key; then open tasks (due date, title in
 * byte order, id). Now: by start, event id, key (the calendar's order); overdue: date, deadlines
 * first, id. Tasks are fetched done first by completion time, then open in
 * that order, so the capped fetch is a prefix of the final list.
 */

const ALL_TYPES: readonly AgendaType[] = ['tasks', 'events', 'deadlines'];

interface TaskRow {
  bucket: 'overdue' | 'today' | 'tomorrow';
  total: string;
  id: string;
  title: string;
  status: AgendaTask['status'];
  due_date: string | null;
  completed_at: Date | null;
  completed_by: string | null;
  is_routine: boolean;
  version: number;
  home: ItemHome;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_avatar_url: string | null;
  assignee_former: boolean;
}

interface DeadlineRow {
  bucket: 'overdue' | 'today' | 'tomorrow';
  total: string;
  id: string;
  title: string;
  deadline: string;
  status: AgendaDeadline['status'];
}

interface CompletionRow {
  id: string;
  task_id: string;
  title: string;
  completed_at: Date;
  completed_by: string | null;
  due_date: string | null;
  home: ItemHome;
}

interface LinkRow {
  item_id: string;
  id: string;
  title: string;
  kind: AgendaLink['kind'];
}

/** SQL: the active projects and areas of the space (link ends that count). */
const liveOwners = (spaceId: string) => sql`
  select t.id, t.title, 'project' as kind from projects t
   where t.space_id = ${spaceId} and ${activeInList('project')}
  union all
  select t.id, t.title, 'area' as kind from areas t
   where t.space_id = ${spaceId} and ${activeInList('area')}`;

/** SQL: the link filter (`links`, `notLinked`) for an item id (`item_links.item_id`). */
function linkFilter(q: AgendaQuery, itemId: RawBuilder<unknown>): RawBuilder<unknown> {
  if (q.links === undefined && q.notLinked !== true) return sql`true`;
  const col = sql`l.item_id`;
  const parts: RawBuilder<unknown>[] = [];
  if (q.links !== undefined) {
    parts.push(sql`exists (select 1 from item_links l
      where ${col} = ${itemId} and coalesce(l.project_id, l.area_id) = any(${q.links}::uuid[])
        and coalesce(l.project_id, l.area_id) in (select id from live_owners))`);
  }
  if (q.notLinked === true) {
    parts.push(sql`not exists (select 1 from item_links l
      where ${col} = ${itemId} and coalesce(l.project_id, l.area_id) in (select id from live_owners))`);
  }
  return sql`(${sql.join(parts, sql` or `)})`;
}

/** SQL: the assignee filter of tasks (`t`) or routine completions (`c`, by who completed them;
 * `unassigned` never matches a completion: `matchUnassigned` false). */
function personFilter(
  q: AgendaQuery,
  userId: string,
  column: RawBuilder<unknown>,
  matchUnassigned = true,
) {
  if (q.assignees === undefined) return sql`true`;
  const ids = q.assignees.flatMap((v) => (v === 'me' ? [userId] : v === 'unassigned' ? [] : [v]));
  const parts: RawBuilder<unknown>[] = [sql`${column} = any(${ids}::uuid[])`];
  if (matchUnassigned && q.assignees.includes('unassigned')) parts.push(sql`${column} is null`);
  return sql`(${sql.join(parts, sql` or `)})`;
}

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

function toTaskItem(r: TaskRow, links: AgendaLink[]): AgendaTask {
  if (r.assignee_id !== null && r.assignee_name === null) {
    throw new Error(`assignee ${r.assignee_id} of task ${r.id} unreadable`);
  }
  return {
    kind: 'task',
    id: r.id,
    title: r.title,
    status: r.status,
    done: r.status === 'done',
    dueDate: r.due_date,
    completedAt: iso(r.completed_at),
    completedBy: r.completed_by,
    isRoutine: r.is_routine,
    assignee:
      r.assignee_id === null
        ? null
        : {
            id: r.assignee_id,
            name: r.assignee_name!,
            avatarUrl: r.assignee_avatar_url,
            former: r.assignee_former,
          },
    version: r.version,
    home: r.home,
    links,
  };
}

/** The local days an occurrence covers in `tz`: first date and count. */
function span(o: Occurrence, tz: string): { first: string; count: number } {
  if (o.allDay && o.startDate !== undefined && o.endDate !== undefined) {
    return { first: o.startDate, count: daysBetween(o.startDate, o.endDate) + 1 };
  }
  const start = instantToLocal(new Date(o.startsAt), tz);
  const end = instantToLocal(new Date(o.endsAt), tz);
  const first = start.slice(0, 10);
  let last = end.slice(0, 10);
  // an end at exactly local midnight belongs to the day before
  if (end.endsWith('T00:00') && o.endsAt > o.startsAt) last = addDays(last, -1);
  return { first, count: Math.max(1, daysBetween(first, last) + 1) };
}

/** The Agenda; `userId` resolves `assignees=me`. */
export async function loadAgenda(
  trx: Transaction<DB>,
  spaceId: string,
  userId: string,
  q: AgendaQuery,
  warn: WarnFn,
  day: LocalDay = localDay(q.tz),
): Promise<AgendaResponse> {
  await requireLiveSpace(trx, spaceId);
  const types = new Set(q.types ?? ALL_TYPES);
  const showDone = q.showDone !== false;
  const { today, tomorrow } = day;
  const todayStart = day.todayStart.toISOString();
  const tomorrowStart = day.tomorrowStart.toISOString();
  const cte = sql`${liveFoldersCte(spaceId)}, live_owners (id, title, kind) as (${liveOwners(spaceId)})`;
  const cap = AGENDA_DAY_MAX + 1;

  // events: the calendar's expansion of [today, today + 2) in tz
  const occurrences = types.has('events')
    ? (
        await loadCalendar(
          trx,
          spaceId,
          { from: today, to: addDays(today, 2), tz: q.tz, types: ['events'] },
          warn,
        )
      ).events
    : [];

  let taskRows: TaskRow[] = [];
  let completionRows: CompletionRow[] = [];
  if (types.has('tasks')) {
    const cols = sql`t.id, e.title, t.status, t.due_date, t.completed_at, t.completed_by,
        t.repeat_rule is not null as is_routine, t.version, t.home, t.assignee_id,
        u.shown_name as assignee_name, u.avatar_url as assignee_avatar_url,
        ${formerExpr} as assignee_former, count(*) over () as total`;
    const from = sql`from tasks t join entities e on e.id = t.id left join users u on u.id = t.assignee_id
       where t.space_id = ${spaceId} and ${activeInList('task')}
         and ${personFilter(q, userId, sql`t.assignee_id`)}
         and ${linkFilter(q, sql`t.id`)}`;
    const done = showDone ? sql`` : sql`and t.status <> 'done'`;
    ({ rows: taskRows } = await sql<TaskRow>`
      ${cte}
      (select 'overdue' as bucket, ${cols} ${from}
          and t.status <> 'done' and t.due_date < ${today}::date
        order by t.due_date, t.id limit ${AGENDA_OVERDUE_MAX})
      union all
      (select 'today' as bucket, ${cols} ${from} ${done}
          and (t.due_date = ${today}::date
               or (t.status = 'done' and t.completed_at >= ${todayStart}::timestamptz
                   and t.completed_at < ${tomorrowStart}::timestamptz))
          and not (t.status = 'done' and exists (select 1 from task_completions c
                     where c.task_id = t.id and c.completed_at = t.completed_at
                       and (c.before_state ->> 'repeat_rule') is not null
                       and c.completed_at >= ${todayStart}::timestamptz
                       and c.completed_at < ${tomorrowStart}::timestamptz))
        order by t.status <> 'done', t.completed_at, t.due_date, e.title collate "C", t.id limit ${cap})
      union all
      (select 'tomorrow' as bucket, ${cols} ${from} ${done}
          and t.due_date = ${tomorrow}::date
        order by t.status <> 'done', t.completed_at, t.due_date, e.title collate "C", t.id limit ${cap})`.execute(
      trx,
    ));
    if (showDone) {
      ({ rows: completionRows } = await sql<CompletionRow>`
        ${cte}
        select c.id, c.task_id, e.title, c.completed_at, c.completed_by, c.due_date, t.home
          from task_completions c
          join tasks t on t.id = c.task_id
          join entities e on e.id = t.id
         where c.space_id = ${spaceId} and t.space_id = ${spaceId} and ${activeInList('task')}
           and (c.before_state ->> 'repeat_rule') is not null
           and c.completed_at >= ${todayStart}::timestamptz
           and c.completed_at < ${tomorrowStart}::timestamptz
           and ${personFilter(q, userId, sql`c.completed_by`, false)}
           and ${linkFilter(q, sql`t.id`)}
         order by c.completed_at, c.id limit ${cap}`.execute(trx));
    }
  }

  let deadlineRows: DeadlineRow[] = [];
  // a deadline is never filtered by person; `notLinked` alone matches none (it is its project's)
  const deadlineLinked =
    q.links === undefined
      ? q.notLinked === true
        ? sql`false`
        : sql`true`
      : sql`(t.id = any(${q.links}::uuid[]) or exists (select 1 from project_areas pa
               where pa.project_id = t.id and pa.area_id = any(${q.links}::uuid[])
                 and pa.area_id in (select id from live_owners)))`;
  if (types.has('deadlines')) {
    const cols = sql`t.id, t.title, t.deadline, t.status, count(*) over () as total`;
    const from = sql`from projects t
       where t.space_id = ${spaceId} and ${activeInList('project')} and ${deadlineLinked}`;
    ({ rows: deadlineRows } = await sql<DeadlineRow>`
      ${cte}
      (select 'overdue' as bucket, ${cols} ${from}
          and t.status = 'active' and t.deadline < ${today}::date
        order by t.deadline, t.id limit ${AGENDA_OVERDUE_MAX})
      union all
      (select 'today' as bucket, ${cols} ${from} and t.deadline = ${today}::date
        order by t.title collate "C", t.id limit ${cap})
      union all
      (select 'tomorrow' as bucket, ${cols} ${from} and t.deadline = ${tomorrow}::date
        order by t.title collate "C", t.id limit ${cap})`.execute(trx));
  }

  // the links of every entry in one query
  const taskIds = [
    ...new Set([...taskRows.map((r) => r.id), ...completionRows.map((r) => r.task_id)]),
  ];
  const eventIds = [...new Set(occurrences.map((o) => o.eventId))];
  const projectIds = [...new Set(deadlineRows.map((r) => r.id))];
  const links = new Map<string, AgendaLink[]>();
  if (taskIds.length + eventIds.length + projectIds.length > 0) {
    const { rows } = await sql<LinkRow>`
      with live_owners (id, title, kind) as (${liveOwners(spaceId)})
      select x.item_id, x.id, x.title, x.kind from (
        select l.item_id, o.id, o.title, o.kind
          from item_links l join live_owners o on o.id = coalesce(l.project_id, l.area_id)
         where l.item_id = any(${[...taskIds, ...eventIds]}::uuid[])
        union all
        select pa.project_id, o.id, o.title, o.kind
          from project_areas pa join live_owners o on o.id = pa.area_id
         where pa.project_id = any(${projectIds}::uuid[])) x
       order by x.item_id, x.kind desc, x.title collate "C", x.id`.execute(trx);
    for (const r of rows) {
      const list = links.get(r.item_id) ?? [];
      list.push({ id: r.id, title: r.title, kind: r.kind });
      links.set(r.item_id, list);
    }
  }
  const linksOf = (id: string) => links.get(id) ?? [];
  // the home of every event (one query; the calendar's occurrences do not carry it)
  const eventHomes = new Map<string, ItemHome>();
  if (eventIds.length > 0) {
    const { rows } = await sql<{ id: string; home: ItemHome }>`
      select id, home from events where id = any(${eventIds}::uuid[])`.execute(trx);
    for (const r of rows) eventHomes.set(r.id, r.home);
  }

  // events: covered days, the Now block, the link filter and showPast
  const nowMs = day.now.getTime();
  const listed = new Set(q.links ?? []);
  const eventMatches = (id: string) => {
    if (q.links === undefined && q.notLinked !== true) return true;
    const own = linksOf(id);
    return (q.notLinked === true && own.length === 0) || own.some((l) => listed.has(l.id));
  };
  const now: AgendaEvent[] = [];
  const eventsOf = { today: [] as AgendaEvent[], tomorrow: [] as AgendaEvent[] };
  const timedOf = { today: [] as AgendaEvent[], tomorrow: [] as AgendaEvent[] };
  for (const o of occurrences) {
    if (!eventMatches(o.eventId)) continue;
    const { first, count } = span(o, q.tz);
    const { modified, eventId, ...rest } = o;
    for (const which of ['today', 'tomorrow'] as const) {
      const date = which === 'today' ? today : tomorrow;
      const index = daysBetween(first, date) + 1;
      if (index < 1 || index > count) continue;
      const ended = which === 'today' && !o.allDay && Date.parse(o.endsAt) <= nowMs;
      if (ended && q.showPast === false) continue;
      const item: AgendaEvent = {
        kind: 'event',
        id: eventId,
        ...rest,
        modified,
        ended,
        dayIndex: index,
        dayCount: count,
        home: eventHomes.get(eventId) ?? 'inbox',
        links: linksOf(eventId),
      };
      const single = !o.allDay && count === 1;
      (single ? timedOf : eventsOf)[which].push(item);
      if (
        which === 'today' &&
        single &&
        Date.parse(o.startsAt) <= nowMs &&
        nowMs < Date.parse(o.endsAt)
      ) {
        now.push(item);
      }
    }
  }

  const tasksIn = (bucket: TaskRow['bucket']) =>
    taskRows.filter((r) => r.bucket === bucket).map((r) => toTaskItem(r, linksOf(r.id)));
  const deadlinesIn = (bucket: DeadlineRow['bucket']): AgendaDeadline[] =>
    deadlineRows
      .filter((r) => r.bucket === bucket)
      .map((r) => ({
        kind: 'project_deadline',
        id: r.id,
        title: r.title,
        deadline: r.deadline,
        status: r.status,
        links: linksOf(r.id),
      }));
  const totalIn = (rows: readonly { bucket: string; total: string }[], bucket: string) =>
    Number(rows.find((r) => r.bucket === bucket)?.total ?? 0);

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  // overdue: each part is sorted and capped, so the first 50 of the merge are exact
  const rank = (i: AgendaTask | AgendaDeadline) => (i.kind === 'project_deadline' ? 0 : 1);
  const dateOf = (i: AgendaTask | AgendaDeadline) =>
    i.kind === 'project_deadline' ? i.deadline : (i.dueDate ?? '');
  const overdue = [...deadlinesIn('overdue'), ...tasksIn('overdue')]
    .sort(
      (a, b) =>
        (dateOf(a) < dateOf(b) ? -1 : dateOf(a) > dateOf(b) ? 1 : 0) ||
        rank(a) - rank(b) ||
        cmp(a.id, b.id),
    )
    .slice(0, AGENDA_OVERDUE_MAX);
  const overdueTotal = totalIn(taskRows, 'overdue') + totalIn(deadlineRows, 'overdue');

  const completions: AgendaRoutineCompletion[] = completionRows.map((r) => ({
    kind: 'routine_completion',
    id: r.id,
    taskId: r.task_id,
    title: r.title,
    done: true,
    isRoutine: true,
    completedAt: r.completed_at.toISOString(),
    completedBy: r.completed_by,
    dueDate: r.due_date,
    home: r.home,
    links: linksOf(r.task_id),
  }));
  const KIND_RANK = { event: 0, task: 1, routine_completion: 2, project_deadline: 3 } as const;
  const timeOf = (i: AgendaItem): string =>
    i.kind === 'event' ? i.startsAt : i.kind === 'project_deadline' ? '' : (i.completedAt ?? '');
  /** Byte order of the UTF-8 encoding, like `collate "C"`. */
  const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  const keyOf = (i: AgendaItem) => (i.kind === 'event' ? i.key : '');
  /** One day: all-day/multi-day events and deadlines, the chronological sequence, open tasks. */
  const dayList = (which: 'today' | 'tomorrow', extra: AgendaRoutineCompletion[]): AgendaItem[] => {
    const tasks = tasksIn(which);
    const sequence: AgendaItem[] = [...timedOf[which], ...tasks.filter((x) => x.done), ...extra];
    sequence.sort(
      (a, b) =>
        Date.parse(timeOf(a)) - Date.parse(timeOf(b)) ||
        KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
        cmp(a.id, b.id) ||
        cmp(keyOf(a), keyOf(b)),
    );
    /** Local wall-clock start in tz: all-day `startDate`T00:00, timed its local start, deadline 00:00. */
    const startOf = (i: AgendaItem): string =>
      i.kind === 'event'
        ? i.allDay
          ? `${i.startDate}T00:00`
          : instantToLocal(new Date(i.startsAt), q.tz).slice(0, 16)
        : i.kind === 'project_deadline'
          ? `${i.deadline}T00:00`
          : '';
    const allDay: AgendaItem[] = [...eventsOf[which], ...deadlinesIn(which)].sort(
      (a, b) =>
        cmp(startOf(a), startOf(b)) ||
        KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
        bytes(a.title, b.title) ||
        cmp(a.id, b.id) ||
        cmp(keyOf(a), keyOf(b)),
    );
    return [...allDay, ...sequence, ...tasks.filter((x) => !x.done)];
  };
  const todayAll = dayList('today', completions);
  const tomorrowAll: AgendaItem[] = q.showTomorrow === false ? [] : dayList('tomorrow', []);
  return {
    now,
    overdue,
    overdueTotal,
    today: todayAll.slice(0, AGENDA_DAY_MAX),
    tomorrow: tomorrowAll.slice(0, AGENDA_DAY_MAX),
    truncated: {
      today: todayAll.length > AGENDA_DAY_MAX,
      tomorrow: tomorrowAll.length > AGENDA_DAY_MAX,
    },
  };
}
