import type { DB } from '@organizer/db';
import { TaskListEntry, type TasksListQuery } from '@organizer/shared';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { invalidRequest, notFound } from '../errors.js';
import { decodeCursor, toPage } from './cursor.js';
import { activeInList, getActive, liveFoldersCte, requireLiveSpace } from './store.js';

/**
 * The space-wide Tasks view, `GET /api/spaces/:id/tasks` (para-model i.5, TK-07). Only active tasks
 * (`activeInList`: not trashed, not archived, no trashed or archived folder above; the space is
 * checked by `requireLiveSpace`). One query per page: the filters, keyset paging on the sort key and
 * the folder paths of the page's tasks (one recursive CTE over the page's folders, not per row).
 *
 * Sorts (ties by id, in the same direction as the sort):
 * - `due`: by `due_date`, tasks without a date last in both orders;
 * - `created`: by `created_at`;
 * - `title`: by the title as stored, byte order (`collate "C"`).
 * The cursor is `[sort, order, key, id]`; a cursor of another sort or order is 400 invalid_request.
 */

interface ListRow {
  id: string;
  title: string;
  status: 'todo' | 'in_progress' | 'done';
  due_date: string | null;
  home: 'inbox' | 'resources';
  folder_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  /** `created_at` as PostgreSQL prints it in JSON (microseconds), for the cursor. */
  created_key: string;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_avatar_url: string | null;
  assignee_former: boolean;
  repeat_rule: string | null;
  repeat_mode: 'by_schedule' | 'from_completion' | 'ask';
  home_path: { id: string; title: string }[];
}

const Uuid = z.uuid();
const DueCursor = z.tuple([
  z.literal('due'),
  z.enum(['asc', 'desc']),
  z.iso.date().nullable(),
  Uuid,
]);
const CreatedCursor = z.tuple([
  z.literal('created'),
  z.enum(['asc', 'desc']),
  z.iso.datetime({ offset: true }),
  Uuid,
]);
const TitleCursor = z.tuple([z.literal('title'), z.enum(['asc', 'desc']), z.string(), Uuid]);

const and = (parts: RawBuilder<unknown>[]) =>
  parts.length === 0 ? sql`true` : sql.join(parts, sql` and `);

/** SQL: the keyset condition "after the cursor" for the sort and order. */
function afterCursor(q: TasksListQuery, cursor: string): RawBuilder<unknown> {
  const desc = q.order === 'desc';
  const cmp = desc ? sql`<` : sql`>`;
  if (q.sort === 'due') {
    const [, order, due, id] = decodeCursor(cursor, DueCursor);
    if (order !== q.order) throw invalidRequest();
    // nulls last in both orders: after a dated task come further dates in the sort direction, then every undated task
    if (due === null) return sql`(t.due_date is null and t.id ${cmp} ${id}::uuid)`;
    return sql`(t.due_date is null or (t.due_date, t.id) ${cmp} (${due}::date, ${id}::uuid))`;
  }
  if (q.sort === 'created') {
    const [, order, at, id] = decodeCursor(cursor, CreatedCursor);
    if (order !== q.order) throw invalidRequest();
    return sql`(t.created_at, t.id) ${cmp} (${at}::timestamptz, ${id}::uuid)`;
  }
  const [, order, title, id] = decodeCursor(cursor, TitleCursor);
  if (order !== q.order) throw invalidRequest();
  return sql`(t.title collate "C", t.id) ${cmp} (${title}::text collate "C", ${id}::uuid)`;
}

/** A cursor of another sort decodes against the wrong tuple: checked before the sort's own decode. */
function checkCursorSort(q: TasksListQuery, cursor: string): void {
  const head = decodeCursor(cursor, z.tuple([z.string()]).rest(z.unknown()));
  if (head[0] !== q.sort) throw invalidRequest();
}

function orderBy(q: TasksListQuery, alias: string): RawBuilder<unknown> {
  const dir = q.order === 'desc' ? sql`desc` : sql`asc`;
  const a = sql.raw(alias);
  if (q.sort === 'due') return sql`${a}.due_date ${dir} nulls last, ${a}.id ${dir}`;
  if (q.sort === 'created') return sql`${a}.created_at ${dir}, ${a}.id ${dir}`;
  return sql`${a}.title collate "C" ${dir}, ${a}.id ${dir}`;
}

function sortKey(q: TasksListQuery, r: ListRow): unknown[] {
  if (q.sort === 'due') return ['due', q.order, r.due_date, r.id];
  if (q.sort === 'created') return ['created', q.order, r.created_key, r.id];
  return ['title', q.order, r.title, r.id];
}

const formerExpr = sql<boolean>`(t.assignee_id is not null and not exists (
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

  const where: RawBuilder<unknown>[] = [sql`t.space_id = ${spaceId}`, activeInList('task')];
  if (q.status !== undefined) where.push(sql`t.status = any(${q.status}::task_status[])`);
  // D4 "Hide done": an explicit status list wins over includeDone
  if (q.includeDone !== true && !(q.status ?? []).includes('done')) {
    where.push(sql`t.status <> 'done'`);
  }
  if (q.assignee !== undefined) where.push(assigneeFilter(q.assignee, userId));
  if (q.dueAfter !== undefined) where.push(sql`t.due_date >= ${q.dueAfter}::date`);
  if (q.dueBefore !== undefined) where.push(sql`t.due_date <= ${q.dueBefore}::date`);
  if (q.noDue === true) where.push(sql`t.due_date is null`);
  // Resources › Routines (e.1): repeating tasks only; false: only tasks that do not repeat
  if (q.repeating === true) where.push(sql`t.repeat_rule is not null`);
  if (q.repeating === false) where.push(sql`t.repeat_rule is null`);
  if (q.projectId !== undefined) {
    where.push(sql`exists (select 1 from item_links l
                            where l.task_id = t.id and l.project_id = ${q.projectId}::uuid)`);
  }
  if (q.areaId !== undefined) {
    where.push(sql`exists (select 1 from item_links l
                            where l.task_id = t.id and l.area_id = ${q.areaId}::uuid)`);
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
      select t.id, t.title, t.status, t.due_date, t.home, t.folder_id, t.version, t.created_at,
             t.updated_at, to_json(t.created_at) #>> '{}' as created_key, t.assignee_id,
             u.shown_name as assignee_name, u.avatar_url as assignee_avatar_url, ${formerExpr} as assignee_former, t.repeat_rule,
             t.repeat_mode
        from tasks t left join users u on u.id = t.assignee_id
       where ${and(where)}
       order by ${orderBy(q, 't')}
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

  return toPage(rows, q.limit, toEntry, (r) => sortKey(q, r));
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** An assignee is always a member or former member (readable under RLS); anything else is a bug. */
function assigneeName(r: ListRow): string {
  if (r.assignee_name === null)
    throw new Error(`assignee ${r.assignee_id} of task ${r.id} unreadable`);
  return r.assignee_name;
}

function toEntry(r: ListRow): TaskListEntry {
  return TaskListEntry.parse({
    id: r.id,
    title: r.title,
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
    version: r.version,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  });
}
