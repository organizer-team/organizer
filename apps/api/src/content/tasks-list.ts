import type { DB, ItemHome } from '@organizer/db';
import { TaskListEntry, type TaskListLink, type TasksListQuery } from '@organizer/shared';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { invalidRequest, notFound } from '../errors.js';
import { decodeCursor, toPage } from './cursor.js';
import { activeInList, getActive, liveFoldersCte, requireLiveSpace } from './store.js';

/**
 * The space-wide Tasks view, `GET /api/spaces/:id/tasks` (para-model i.5, TK-07). Only active tasks
 * (`activeInList`: not trashed, not archived, no trashed or archived folder above; the space is
 * checked by `requireLiveSpace`). One query per page: the filters, keyset paging on the sort key and
 * the folder paths of the page's tasks (one recursive CTE over the page's folders, not per row); one
 * more for the page's `links` (direct links to active projects and areas, by each link's position in
 * its owner's list, then the owner id).
 *
 * The status is always the first key (todo, in progress, done: the enum order, whatever `order`);
 * then the sort (ties by id, in the same direction as the sort):
 * - `due`: by `due_date`, tasks without a date last in their status group in both orders;
 * - `created`: by `created_at`; `updated`: by `updated_at`;
 * - `title`: by the title as stored, byte order (`collate "C"`).
 * The cursor is `[sort, order, status, key, id]`; a cursor of another sort or order, or of the old
 * format without the status, is 400 invalid_request.
 */

interface ListRow {
  id: string;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'done';
  due_date: string | null;
  home: ItemHome;
  folder_id: string | null;
  position: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  /** `created_at` as PostgreSQL prints it in JSON (microseconds), for the cursor. */
  created_key: string;
  /** `updated_at` likewise. */
  updated_key: string;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_avatar_url: string | null;
  assignee_former: boolean;
  repeat_rule: string | null;
  repeat_mode: 'by_schedule' | 'from_completion' | 'ask';
  completed_at: Date | null;
  last_completed_at: Date | null;
  completions_count: number | string;
  home_path: { id: string; title: string }[];
}

const Uuid = z.uuid();
const Order = z.enum(['asc', 'desc']);
const Status = z.enum(['todo', 'in_progress', 'done']);
const Instant = z.iso.datetime({ offset: true });
const CURSORS = {
  due: z.tuple([z.literal('due'), Order, Status, z.iso.date().nullable(), Uuid]),
  created: z.tuple([z.literal('created'), Order, Status, Instant, Uuid]),
  updated: z.tuple([z.literal('updated'), Order, Status, Instant, Uuid]),
  title: z.tuple([z.literal('title'), Order, Status, z.string(), Uuid]),
  manual: z.tuple([z.literal('manual'), Order, z.string(), Uuid]),
} as const;

const and = (parts: RawBuilder<unknown>[]) =>
  parts.length === 0 ? sql`true` : sql.join(parts, sql` and `);

/**
 * SQL: the keyset condition "after the cursor": for `manual` sort, purely by `(position, id)` in
 * the sort direction; for all other sorts, a later status group (always todo, in progress, done,
 * the enum order), or the same status and after the key in the sort direction.
 */
function afterCursor(q: TasksListQuery, cursor: string): RawBuilder<unknown> {
  const cmp = q.order === 'desc' ? sql`<` : sql`>`;
  if (q.sort === 'manual') {
    const [, order, key, id] = decodeCursor(cursor, CURSORS.manual);
    if (order !== q.order) throw invalidRequest();
    return sql`(t.position collate "C", t.id) ${cmp} (${key}::text collate "C", ${id}::uuid)`;
  }
  const [, order, status, key, id] = decodeCursor(cursor, CURSORS[q.sort]);
  if (order !== q.order) throw invalidRequest();
  let inner: RawBuilder<unknown>;
  if (q.sort === 'due') {
    // nulls last in both orders: after a dated task come further dates in the sort direction, then every undated task
    inner =
      key === null
        ? sql`(t.due_date is null and t.id ${cmp} ${id}::uuid)`
        : sql`(t.due_date is null or (t.due_date, t.id) ${cmp} (${key}::date, ${id}::uuid))`;
  } else if (q.sort === 'created' || q.sort === 'updated') {
    const col = sql.raw(q.sort === 'created' ? 't.created_at' : 't.updated_at');
    inner = sql`(${col}, t.id) ${cmp} (${key}::timestamptz, ${id}::uuid)`;
  } else {
    inner = sql`(e.title collate "C", t.id) ${cmp} (${key}::text collate "C", ${id}::uuid)`;
  }
  return sql`(t.status > ${status}::task_status or (t.status = ${status}::task_status and ${inner}))`;
}

/** A cursor of another sort decodes against the wrong tuple: checked before the sort's own decode. */
function checkCursorSort(q: TasksListQuery, cursor: string): void {
  const head = decodeCursor(cursor, z.tuple([z.string()]).rest(z.unknown()));
  if (head[0] !== q.sort) throw invalidRequest();
}

function orderBy(q: TasksListQuery, alias: string, titleAlias = alias): RawBuilder<unknown> {
  const dir = q.order === 'desc' ? sql`desc` : sql`asc`;
  const a = sql.raw(alias);
  const ta = sql.raw(titleAlias);
  if (q.sort === 'manual') return sql`${a}.position collate "C" ${dir}, ${a}.id ${dir}`;
  // the status groups come first, always in the enum order (todo, in_progress, done)
  const st = sql`${a}.status asc`;
  if (q.sort === 'due') return sql`${st}, ${a}.due_date ${dir} nulls last, ${a}.id ${dir}`;
  if (q.sort === 'created') return sql`${st}, ${a}.created_at ${dir}, ${a}.id ${dir}`;
  if (q.sort === 'updated') return sql`${st}, ${a}.updated_at ${dir}, ${a}.id ${dir}`;
  return sql`${st}, ${ta}.title collate "C" ${dir}, ${a}.id ${dir}`;
}

function sortKey(q: TasksListQuery, r: ListRow): unknown[] {
  if (q.sort === 'manual') return [q.sort, q.order, r.position, r.id];
  const key =
    q.sort === 'due'
      ? r.due_date
      : q.sort === 'created'
        ? r.created_key
        : q.sort === 'updated'
          ? r.updated_key
          : r.title;
  return [q.sort, q.order, r.status, key, r.id];
}

/** SQL: the assignee of task `t` is not a current member (a former member). */
export const formerExpr = sql<boolean>`(t.assignee_id is not null and not exists (
  select 1 from space_members m where m.space_id = t.space_id and m.user_id = t.assignee_id))`;

/** SQL: the assignee filter (any of the values). */
function assigneeFilter(values: readonly string[], userId: string): RawBuilder<unknown> {
  const ids = values.filter((v) => v !== 'me' && v !== 'none' && v !== 'former');
  if (values.includes('me')) ids.push(userId);
  const parts: RawBuilder<unknown>[] = [];
  if (ids.length > 0) parts.push(sql`t.assignee_id = any(${ids}::uuid[])`);
  if (values.includes('none')) parts.push(sql`t.assignee_id is null`);
  if (values.includes('former')) parts.push(formerExpr);
  return sql`(${sql.join(parts, sql` or `)})`;
}

/** A project, area or folder filter must name an active object of this space: else 404. */
async function requireScope(
  trx: Transaction<DB>,
  spaceId: string,
  kind: 'project' | 'area' | 'folder',
  id: string,
): Promise<void> {
  const row = await getActive(trx, kind, id);
  if (row.space_id !== spaceId) throw notFound();
}

/** One page of the Tasks view; `userId` resolves `assignee=me`. */
export async function listTasks(
  trx: Transaction<DB>,
  spaceId: string,
  userId: string,
  q: TasksListQuery,
): Promise<{ items: TaskListEntry[]; nextCursor: string | null }> {
  if (q.cursor !== undefined) checkCursorSort(q, q.cursor);
  const after = q.cursor === undefined ? undefined : afterCursor(q, q.cursor);
  await requireLiveSpace(trx, spaceId);
  if (q.projectId !== undefined) await requireScope(trx, spaceId, 'project', q.projectId);
  if (q.areaId !== undefined) await requireScope(trx, spaceId, 'area', q.areaId);
  if (q.folderId !== undefined) await requireScope(trx, spaceId, 'folder', q.folderId);

  // an unsent task without a due date is only in the Inbox (capture-classify.md 3)
  const where: RawBuilder<unknown>[] = [
    sql`t.space_id = ${spaceId}`,
    activeInList('task'),
    sql`not (t.home = 'inbox' and t.due_date is null)`,
  ];
  if (q.status !== undefined) {
    if (q.status.includes('done')) {
      where.push(
        sql`(t.status = any(${q.status}::task_status[]) or (t.repeat_rule is not null and exists (select 1 from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null)))`,
      );
    } else {
      where.push(sql`t.status = any(${q.status}::task_status[])`);
    }
  }
  // D4 "Hide done": an explicit status list wins over includeDone
  if (q.includeDone !== true && !(q.status ?? []).includes('done')) {
    where.push(sql`t.status <> 'done'`);
  }
  if (q.assignee !== undefined) where.push(assigneeFilter(q.assignee, userId));
  if (q.dueAfter !== undefined && q.dueBefore !== undefined && q.dueAfter === q.dueBefore) {
    where.push(
      sql`((t.due_date >= ${q.dueAfter}::date and t.due_date <= ${q.dueBefore}::date) or (t.repeat_rule is not null and exists (select 1 from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null and (c.due_date = ${q.dueAfter}::date or c.occurred_at::date = ${q.dueAfter}::date))))`,
    );
  } else {
    if (q.dueAfter !== undefined) where.push(sql`t.due_date >= ${q.dueAfter}::date`);
    if (q.dueBefore !== undefined) where.push(sql`t.due_date <= ${q.dueBefore}::date`);
  }
  if (q.noDue === true) where.push(sql`t.due_date is null`);
  // Resources › Routines (e.1): repeating tasks only; false: only tasks that do not repeat
  if (q.repeating === true) where.push(sql`t.repeat_rule is not null`);
  if (q.repeating === false) where.push(sql`t.repeat_rule is null`);
  if (q.projectId !== undefined) {
    where.push(sql`exists (select 1 from item_links l
                            where l.item_id = t.id and l.project_id = ${q.projectId}::uuid)`);
  }
  if (q.areaId !== undefined) {
    where.push(sql`exists (select 1 from item_links l
                            where l.item_id = t.id and l.area_id = ${q.areaId}::uuid)`);
  }
  if (q.folderId !== undefined) {
    where.push(
      q.subfolders === true
        ? // `= any(array(…))`, not `in (…)`: the planner then uses tasks_home_idx (EXPLAIN)
          sql`t.folder_id = any(array(select id from subtree))`
        : sql`t.folder_id = ${q.folderId}::uuid`,
    );
  }
  if (after !== undefined) where.push(after);

  // `with recursive` (from liveFoldersCte) covers the recursive CTEs added here. The walk stops at
  // trashed and archived folders: nothing below them is active (`activeInList` drops those tasks
  // anyway), so the result is the same with less work.
  const subtree =
    q.folderId !== undefined && q.subfolders === true
      ? sql`, subtree (id) as (
          select ${q.folderId}::uuid
          union all
          select f.id from folders f join subtree s on f.parent_id = s.id
           where f.deleted_at is null and f.archived_at is null
        )`
      : sql``;

  const { rows } = await sql<ListRow>`
    ${liveFoldersCte(spaceId)}${subtree},
    page as (
      select t.id, e.title, e.description, t.status, t.due_date, t.home, t.folder_id, t.position, t.version, t.created_at,
             t.updated_at, to_json(t.created_at) #>> '{}' as created_key,
             to_json(t.updated_at) #>> '{}' as updated_key, t.assignee_id,
             u.shown_name as assignee_name, u.avatar_url as assignee_avatar_url, ${formerExpr} as assignee_former, t.repeat_rule,
             t.repeat_mode, t.completed_at,
             (select max(c.occurred_at) from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as last_completed_at,
             (select count(*)::int from task_log c where c.task_id = t.id and c.kind = 'completion' and c.voided_at is null) as completions_count
        from tasks t
        join entities e on e.id = t.id
        left join users u on u.id = t.assignee_id
       where ${and(where)}
       order by ${orderBy(q, 't', 'e')}
       limit ${q.limit + 1}
    ),
    up (start_id, id, parent_id, title, depth) as (
      select f.id, f.id, f.parent_id, f.title, 0 from folders f
       where f.id in (select folder_id from page)
      union all
      select up.start_id, f.id, f.parent_id, f.title, up.depth + 1
        from folders f join up on f.id = up.parent_id
       where up.depth < 100
    )
    select p.*,
           coalesce((select json_agg(json_build_object('id', up.id, 'title', up.title)
                                     order by up.depth desc)
                       from up where up.start_id = p.folder_id), '[]'::json) as home_path
      from page p
     order by ${orderBy(q, 'p')}`.execute(trx);

  const links = await linksOf(
    trx,
    spaceId,
    rows.map((r) => r.id),
  );
  return toPage(
    rows,
    q.limit,
    (r) => toEntry(r, links.get(r.id) ?? []),
    (r) => sortKey(q, r),
  );
}

/**
 * The query of `linksOf`: filters `l.item_id = any(…)` (a plain column, leakproof, so
 * `item_links_item_idx` is usable under RLS; an index on coalesce() is not).
 */
export function taskLinksQuery(spaceId: string, taskIds: string[]) {
  return sql<{ item_id: string } & TaskListLink>`
    with owners (id, title, kind) as (
      select t.id, t.title, 'project' from projects t
       where t.space_id = ${spaceId} and ${activeInList('project')}
      union all
      select t.id, t.title, 'area' from areas t
       where t.space_id = ${spaceId} and ${activeInList('area')})
    select l.item_id, o.id, o.title, o.kind
      from item_links l join owners o on o.id = coalesce(l.project_id, l.area_id)
     where l.item_id = any(${taskIds}::uuid[])
     order by l.item_id, l.position collate "C", o.id`;
}

/** The direct links of the tasks to active projects and areas (link position, then owner id). */
async function linksOf(
  trx: Transaction<DB>,
  spaceId: string,
  taskIds: string[],
): Promise<Map<string, TaskListLink[]>> {
  const out = new Map<string, TaskListLink[]>();
  if (taskIds.length === 0) return out;
  const { rows } = await taskLinksQuery(spaceId, taskIds).execute(trx);
  for (const r of rows) {
    const list = out.get(r.item_id) ?? [];
    list.push({ id: r.id, title: r.title, kind: r.kind });
    out.set(r.item_id, list);
  }
  return out;
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** An assignee is always a member or former member (readable under RLS); anything else is a bug. */
function assigneeName(r: ListRow): string {
  if (r.assignee_name === null)
    throw new Error(`assignee ${r.assignee_id} of task ${r.id} unreadable`);
  return r.assignee_name;
}

function toEntry(r: ListRow, links: TaskListLink[]): TaskListEntry {
  return TaskListEntry.parse({
    id: r.id,
    title: r.title,
    description: r.description,
    status: r.status,
    done: r.status === 'done',
    dueDate: r.due_date,
    home: r.home,
    folderId: r.folder_id,
    homePath: r.home_path,
    assignee:
      r.assignee_id === null
        ? null
        : {
            id: r.assignee_id,
            name: assigneeName(r),
            avatarUrl: r.assignee_avatar_url,
            former: r.assignee_former,
          },
    repeatRule: r.repeat_rule,
    repeatMode: r.repeat_mode,
    completedAt: r.completed_at === null ? null : iso(r.completed_at),
    lastCompletedAt: r.last_completed_at === null ? null : iso(r.last_completed_at),
    completionsCount: Number(r.completions_count ?? 0),
    links,
    position: r.position,
    version: r.version,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  });
}
