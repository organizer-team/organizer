import type { DB } from '@organizer/db';
import type {
  AreaListEntry,
  AreasQuery,
  CardTask,
  ProjectListEntry,
  ProjectsQuery,
} from '@organizer/shared';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { invalidRequest } from '../errors.js';
import { decodeCursor, toPage } from './cursor.js';
import { toArea, toProject } from './para-map.js';
import { localDay, type LocalDay } from './agenda-days.js';
import { activeInList, liveFoldersCte, requireLiveSpace, type RowOf } from './store.js';

/**
 * The Projects and Areas lists (PA-17, PA-18, para-model i.5): `GET /api/spaces/:id/projects|areas`.
 *
 * Sorts of the Active projects and of areas (`order` asc or desc; ties by id in the same direction):
 * - `manual`: card `column`, then `position` (0011; `order` ignored, the cursor records `asc`, its key
 *   is `<column>|<position>`, so a cursor from before the columns is 400);
 * - `deadline` (projects): the deadline, projects without one last in both orders;
 * - `title`: `lower(title)` in byte order (`collate "C"`), so case-insensitive and deterministic;
 * - `updated`: `activity_at`; `created`: `created_at`.
 * Cursor `[sort, order, key, id]` (timestamps as fixed-width UTC text with microseconds); a cursor of
 * another sort or order is 400 invalid_request. Completed projects: always `completed_at desc, id`,
 * cursor `[completedAt, id]` (unchanged), `sort` and `order` ignored.
 *
 * `include=openTasks` adds the card data of the page in ONE more query (laterals keyed on the page's
 * ids, no query per card); see `loadCards`.
 */

type Sort = 'manual' | 'deadline' | 'title' | 'updated' | 'created';
type Order = 'asc' | 'desc';

const Uuid = z.uuid();
const OrderZ = z.enum(['asc', 'desc']);
const UtcText = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
const CURSORS = {
  manual: z.tuple([z.literal('manual'), z.literal('asc'), z.string().regex(/^[01]\|.+$/), Uuid]),
  deadline: z.tuple([z.literal('deadline'), OrderZ, z.iso.date().nullable(), Uuid]),
  title: z.tuple([z.literal('title'), OrderZ, z.string(), Uuid]),
  updated: z.tuple([z.literal('updated'), OrderZ, UtcText, Uuid]),
  created: z.tuple([z.literal('created'), OrderZ, UtcText, Uuid]),
} as const;
/** Completed projects (unchanged format). */
const TimeCursor = z.tuple([UtcText, Uuid]);

/** SQL: a timestamptz as fixed-width UTC text with microseconds (exact cursor, sortable as text). */
const utcText = (col: RawBuilder<unknown>) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** SQL: the sort key of row `t` as text (the cursor's key). */
function keyExpr(sort: Sort): RawBuilder<string | null> {
  switch (sort) {
    case 'manual':
      return sql`t."column"::text || '|' || t.position`;
    case 'deadline':
      return sql`t.deadline::text`;
    case 'title':
      return sql`lower(t.title)`;
    case 'updated':
      return utcText(sql`t.activity_at`);
    case 'created':
      return utcText(sql`t.created_at`);
  }
}

function orderBy(sort: Sort, order: Order): RawBuilder<unknown> {
  const dir = order === 'desc' ? sql`desc` : sql`asc`;
  switch (sort) {
    case 'manual':
      return sql`t."column", t.position, t.id`;
    case 'deadline':
      return sql`t.deadline ${dir} nulls last, t.id ${dir}`;
    case 'title':
      return sql`lower(t.title) collate "C" ${dir}, t.id ${dir}`;
    case 'updated':
      return sql`t.activity_at ${dir}, t.id ${dir}`;
    case 'created':
      return sql`t.created_at ${dir}, t.id ${dir}`;
  }
}

/** SQL: "after the cursor" for the sort and (effective) order; another sort or order is 400. */
function afterCursor(sort: Sort, order: Order, cursor: string): RawBuilder<unknown> {
  const head = decodeCursor(cursor, z.tuple([z.string(), z.string()]).rest(z.unknown()));
  if (head[0] !== sort || head[1] !== order) throw invalidRequest();
  const [, , key, id] = decodeCursor(cursor, CURSORS[sort]);
  const cmp = order === 'desc' ? sql`<` : sql`>`;
  switch (sort) {
    case 'manual': {
      const bar = key!.indexOf('|');
      const column = Number(key!.slice(0, bar));
      const position = key!.slice(bar + 1);
      return sql`(t."column", t.position, t.id) > (${column}::smallint, ${position}::text collate "C", ${id}::uuid)`;
    }
    case 'deadline':
      // nulls last in both orders
      return key === null
        ? sql`(t.deadline is null and t.id ${cmp} ${id}::uuid)`
        : sql`(t.deadline is null or (t.deadline, t.id) ${cmp} (${key}::date, ${id}::uuid))`;
    case 'title':
      return sql`(lower(t.title) collate "C", t.id) ${cmp} (${key}::text collate "C", ${id}::uuid)`;
    case 'updated':
      return sql`(t.activity_at, t.id) ${cmp} (${key}::timestamptz, ${id}::uuid)`;
    case 'created':
      return sql`(t.created_at, t.id) ${cmp} (${key}::timestamptz, ${id}::uuid)`;
  }
}

type Keyed<R> = R & { _key: string | null };

async function listOwners<K extends 'project' | 'area'>(
  trx: Transaction<DB>,
  kind: K,
  spaceId: string,
  q: { sort: Sort; order: Order; limit: number; cursor?: string | undefined },
  extra: RawBuilder<unknown>,
): Promise<Keyed<RowOf[K]>[]> {
  const order: Order = q.sort === 'manual' ? 'asc' : q.order;
  const after = q.cursor === undefined ? undefined : afterCursor(q.sort, order, q.cursor);
  await requireLiveSpace(trx, spaceId);
  const table = sql.table(kind === 'project' ? 'projects' : 'areas');
  const { rows } = await sql<Keyed<RowOf[K]>>`
    select t.*, ${keyExpr(q.sort)} as "_key" from ${table} t
     where t.space_id = ${spaceId} and ${activeInList(kind)} and ${extra}
       ${after === undefined ? sql`` : sql`and ${after}`}
     order by ${orderBy(q.sort, order)}
     limit ${q.limit + 1}`.execute(trx);
  return rows;
}

interface CardRow {
  owner_id: string;
  open_tasks: { id: string; title: string; dueDate: string | null; isRoutine: boolean }[];
  open_task_count: number;
  doc_count: number;
  upcoming_event_count: number;
  links: { id: string; title: string; deadline?: string | null }[];
}

interface Card {
  openTasks: CardTask[];
  openTaskCount: number;
  docCount: number;
  upcomingEventCount: number;
  links: CardRow['links'];
}

/**
 * The card data of a page of projects or areas, in one query whatever the page size (laterals over
 * the page's ids). Only direct `item_links` of the owner; every end must be active (`activeInList`:
 * not trashed, not archived, no trashed or archived folder above); RLS applies (the caller's
 * transaction). Open tasks: status todo or in progress, by due date (overdue first, then upcoming,
 * undated last), id; at most 10, `openTaskCount` all. `upcomingEventCount`: linked events not over
 * before today's local midnight in the client's `tz` (`recurrence_end_at` null or later: a series
 * counts once, an event in progress counts); `overdue`: due before today's date in `tz`. Project
 * cards: active linked areas in the project's link order; area cards: active, not completed linked
 * projects in the area's link order.
 */
async function loadCards(
  trx: Transaction<DB>,
  kind: 'project' | 'area',
  spaceId: string,
  ids: string[],
  day: LocalDay,
): Promise<Map<string, Card>> {
  const out = new Map<string, Card>();
  if (ids.length === 0) return out;
  const { today } = day;
  const dayStart = day.todayStart.toISOString();
  const owned = sql`coalesce(l.project_id, l.area_id, l.folder_id) = o.id`;
  const links =
    kind === 'project'
      ? sql`select coalesce(json_agg(json_build_object('id', t.id, 'title', t.title)
                                   order by pa.project_position, t.id), '[]'::json)
              from project_areas pa join areas t on t.id = pa.area_id
             where pa.project_id = o.id and ${activeInList('area')}`
      : sql`select coalesce(json_agg(json_build_object('id', t.id, 'title', t.title,
                                                       'deadline', t.deadline)
                                   order by pa.area_position, t.id), '[]'::json)
              from project_areas pa join projects t on t.id = pa.project_id
             where pa.area_id = o.id and t.status = 'active' and ${activeInList('project')}`;
  const { rows } = await sql<CardRow>`
    ${liveFoldersCte(spaceId)}
    select o.id as owner_id, ot.open_tasks, ot.open_task_count,
           (select count(*)::int from item_links l join documents t on t.id = l.item_id
             where ${owned} and ${activeInList('document')}) as doc_count,
           (select count(*)::int from item_links l join events t on t.id = l.item_id
             where ${owned} and ${activeInList('event')}
               and (t.recurrence_end_at is null or t.recurrence_end_at > ${dayStart}::timestamptz))
             as upcoming_event_count,
           (${links}) as links
      from unnest(${ids}::uuid[]) as o(id)
      cross join lateral (
        select count(*)::int as open_task_count,
               coalesce(json_agg(json_build_object('id', x.id, 'title', x.title,
                                                   'dueDate', x.due_date,
                                                   'isRoutine', x.repeat_rule is not null)
                                 order by x.due_date nulls last, x.id)
                          filter (where x.rn <= 10), '[]'::json) as open_tasks
          from (select t.id, e.title, t.due_date, t.repeat_rule,
                       row_number() over (order by t.due_date nulls last, t.id) as rn
                  from item_links l
                  join tasks t on t.id = l.item_id
                  join entities e on e.id = t.id
                 where ${owned} and t.status <> 'done' and ${activeInList('task')}) x
      ) ot`.execute(trx);
  for (const r of rows) {
    out.set(r.owner_id, {
      openTasks: r.open_tasks.map((t) => ({
        ...t,
        overdue: t.dueDate !== null && t.dueDate < today,
      })),
      openTaskCount: r.open_task_count,
      docCount: r.doc_count,
      upcomingEventCount: r.upcoming_event_count,
      links: r.links,
    });
  }
  return out;
}

function cardFields(card: Card | undefined) {
  if (card === undefined) throw new Error('card data missing for a listed row');
  return {
    openTasks: card.openTasks,
    openTaskCount: card.openTaskCount,
    docCount: card.docCount,
    upcomingEventCount: card.upcomingEventCount,
  };
}

/** One page of `GET /api/spaces/:id/projects`. */
export async function listProjects(
  trx: Transaction<DB>,
  spaceId: string,
  q: ProjectsQuery,
  nowMs: number = Date.now(),
): Promise<{ items: ProjectListEntry[]; nextCursor: string | null }> {
  const day = q.include === undefined || q.tz === undefined ? undefined : localDay(q.tz, nowMs);
  let rows: Keyed<RowOf['project']>[];
  let sortKey: (r: Keyed<RowOf['project']>) => unknown[];
  if (q.status === 'active') {
    const order: Order = q.sort === 'manual' ? 'asc' : q.order;
    rows = await listOwners(trx, 'project', spaceId, q, sql`t.status = 'active'`);
    sortKey = (r) => [q.sort, order, r._key, r.id];
  } else {
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, TimeCursor);
    await requireLiveSpace(trx, spaceId);
    ({ rows } = await sql<Keyed<RowOf['project']>>`
      select t.*, ${utcText(sql`t.completed_at`)} as "_key" from projects t
       where t.space_id = ${spaceId} and t.status = 'completed' and ${activeInList('project')}
         ${
           after === undefined
             ? sql``
             : sql`and (t.completed_at < ${after[0]}::timestamptz
                     or (t.completed_at = ${after[0]}::timestamptz and t.id > ${after[1]}::uuid))`
         }
       order by t.completed_at desc, t.id
       limit ${q.limit + 1}`.execute(trx));
    sortKey = (r) => [r._key, r.id];
  }
  const cards =
    day === undefined
      ? undefined
      : await loadCards(
          trx,
          'project',
          spaceId,
          rows.slice(0, q.limit).map((r) => r.id),
          day,
        );
  return toPage(
    rows,
    q.limit,
    (r) => {
      if (cards === undefined) return toProject(r);
      const card = cards.get(r.id);
      return {
        ...toProject(r),
        ...cardFields(card),
        areas: (card?.links ?? []).map((a) => ({ id: a.id, title: a.title })),
      };
    },
    sortKey,
  );
}

/** One page of `GET /api/spaces/:id/areas`. */
export async function listAreas(
  trx: Transaction<DB>,
  spaceId: string,
  q: AreasQuery,
  nowMs: number = Date.now(),
): Promise<{ items: AreaListEntry[]; nextCursor: string | null }> {
  const day = q.include === undefined || q.tz === undefined ? undefined : localDay(q.tz, nowMs);
  const order: Order = q.sort === 'manual' ? 'asc' : q.order;
  const rows = await listOwners(trx, 'area', spaceId, q, sql`true`);
  const cards =
    day === undefined
      ? undefined
      : await loadCards(
          trx,
          'area',
          spaceId,
          rows.slice(0, q.limit).map((r) => r.id),
          day,
        );
  return toPage(
    rows,
    q.limit,
    (r) => {
      if (cards === undefined) return toArea(r);
      const card = cards.get(r.id);
      return {
        ...toArea(r),
        ...cardFields(card),
        projects: (card?.links ?? []).map((p) => ({
          id: p.id,
          title: p.title,
          deadline: p.deadline ?? null,
        })),
      };
    },
    (r) => [q.sort, order, r._key, r.id],
  );
}
