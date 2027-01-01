import type { DB } from '@organizer/db';
import { localToInstant } from '@organizer/rules';
import type {
  ActivityActor,
  ActivityEntry,
  ActivityKind,
  ActivityPage,
  ActivityQuery,
  ActivityTarget,
  ActivityTargetType,
  ActivityUndo,
} from '@organizer/shared';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { notFound } from '../errors.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { apiFields, COLUMN_FIELDS } from './history.js';
import { firstLineExpr, type Kind } from './store.js';

/**
 * The Activity feed (ADR-028): `GET /api/activity`. One UNION ALL query per page over three sources,
 * each read by space and newest first through its feed index (`space_id = any(…)` is leakproof, so
 * the index is used under RLS), with the cursor applied to every branch:
 * - rank 0, `c:<uuid>`: routine completions (`task_completions`, actor `completed_by`);
 * - rank 1, `r:<id>`: revisions, classified per row (see `revisionKind` below);
 * - rank 2, `l:<id>`: `link_log` rows (actor `created_by`).
 * Order `at desc, rank, id desc`; the cursor is `[at, rank, id]`. Then a constant number of queries
 * for the titles of the targets (as now, under RLS), the actors and the undo state of the tasks.
 */

/** `[at, rank, id]`: rank 0 carries a completion uuid, ranks 1 and 2 a bigint id (a forged one is 400). */
const CursorAt = z.iso.datetime({ offset: true });
const Cursor = z.union([
  z.tuple([CursorAt, z.literal(0), z.uuid()]),
  z.tuple([CursorAt, z.union([z.literal(1), z.literal(2)]), z.string().regex(/^\d{1,18}$/)]),
]);

const DELETED_USER = 'Deleted user';
const DELETED_TITLE = 'Deleted';

/** A row of the feed query (the three branches share these columns). */
interface FeedRow {
  rank: number;
  nid: string | null; // revisions.id / link_log.id (bigint as text)
  uid: string | null; // task_completions.id
  at_key: string;
  space_id: string;
  kind: ActivityKind;
  ttype: ActivityTargetType;
  tid: string;
  actors: string[];
  // completions: due_date, next_due_date, task_version; revisions: version, changed_fields,
  // restored_from, deleted, archived, due_date, prev_status; link_log: op, other_type, other_id
  extra: Record<string, unknown>;
}

/** The spaces of the feed with my role: the path space (404 if I am not a member) or all of mine. */
async function feedSpaces(
  trx: Transaction<DB>,
  userId: string,
  q: ActivityQuery,
): Promise<Map<string, { name: string; role: string }>> {
  const { rows } = await sql<{ id: string; name: string; role: string }>`
    select s.id, s.title as name, m.role::text as role
      from spaces s join space_members m on m.space_id = s.id and m.user_id = ${userId}::uuid
     where s.deleted_at is null
       ${q.allSpaces === true ? sql`` : sql`and s.id = ${q.spaceId!}::uuid`}`.execute(trx);
  if (q.allSpaces !== true && rows.length === 0) throw notFound();
  return new Map(rows.map((r) => [r.id, { name: r.name, role: r.role }]));
}

/** The cursor condition of one branch (rank `rank`; `id` its native id column, `cast` its type). */
function afterCond(
  after: z.infer<typeof Cursor> | undefined,
  rank: number,
  at: RawBuilder<unknown>,
  id: RawBuilder<unknown>,
  cast: 'uuid' | 'bigint',
): RawBuilder<unknown> {
  if (after === undefined) return sql``;
  const [cAt, cRank, cId] = after;
  if (rank < cRank) return sql`and ${at} < ${cAt}::timestamptz`;
  if (rank > cRank) return sql`and ${at} <= ${cAt}::timestamptz`;
  const idValue = cast === 'uuid' ? sql`${cId}::uuid` : sql`${cId}::bigint`;
  return sql`and (${at}, ${id}) < (${cAt}::timestamptz, ${idValue})`;
}

/**
 * Revision classification, per row, in this order (ADR-028): an undone routine completion
 * (`revisions.undid_version`, set on the revision `undo_task_completion` produces): that revision →
 * completion_undone, the task revision whose version a later one undid → completion; a task revision a `task_completions` row produced
 * (`task_version`) → not shown (the completion is); version 1 → created; `deleted_at`
 * changed → trash; `archived_at` changed → archive; a task revision whose snapshot is done while the
 * previous one was not (and was not a routine; not a version restore) → a one-off completion; any
 * other change → edited; no changed fields (a checkpoint without changes) → not shown.
 */
const revisionKindExpr = sql<string | null>`case
    when m.undo_mark = 'undone' then 'completion_undone'
    when m.undo_mark = 'completed' then 'completion'
    when r.entity_type = 'task' and exists (
      select 1 from task_completions c where c.task_id = r.entity_id and c.task_version = r.version)
      then null
    when r.version = 1 then 'created'
    when 'deleted_at' = any(r.changed_fields) then 'trash'
    when 'archived_at' = any(r.changed_fields) then 'archive'
    when r.entity_type = 'task' and r.snapshot ->> 'status' = 'done' and r.restored_from is null
         and pv.prev ->> 'status' is distinct from 'done' and pv.prev ->> 'repeat_rule' is null
      then 'completion'
    when cardinality(r.changed_fields) > 0 then 'edited'
  end`;

/** The feed query of one page (exported for the plan test). */
export function activityFeedQuery(opts: {
  spaceIds: string[];
  who: string[] | null;
  types: readonly ActivityKind[];
  fromAt: Date | null;
  toAt: Date | null;
  after: z.infer<typeof Cursor> | undefined;
  limit: number;
}): RawBuilder<FeedRow> {
  const { spaceIds, who, types, fromAt, toAt, after, limit } = opts;
  const n = limit + 1;
  // one space: `=`, so the feed index also gives the order (a btree scan with `= any(array)` does
  // not, and every row would be read and sorted); several spaces: `= any`, then a sort
  const inSpaces = (col: RawBuilder<unknown>) =>
    spaceIds.length === 1
      ? sql`${col} = ${spaceIds[0]!}::uuid`
      : sql`${col} = any(${spaceIds}::uuid[])`;
  const period = (col: RawBuilder<unknown>) =>
    sql`${fromAt === null ? sql`` : sql`and ${col} >= ${fromAt}::timestamptz`}
        ${toAt === null ? sql`` : sql`and ${col} < ${toAt}::timestamptz`}`;
  const branches: RawBuilder<unknown>[] = [];

  if (types.includes('completion')) {
    // types=completion also means completion_undone (a revision kind, below)
    branches.push(sql`(select 0 as rank, null::text as nid, c.id as uid, c.completed_at as at,
        to_json(c.completed_at) #>> '{}' as at_key, c.space_id, 'completion'::text as kind,
        'task'::text as ttype, c.task_id as tid,
        array_remove(array[c.completed_by], null) as actors,
        jsonb_build_object('due_date', c.due_date, 'next_due_date', c.next_due_date,
                           'task_version', c.task_version,
                           'is_routine', (c.before_state ->> 'repeat_rule') is not null,
                           'duration_seconds', coalesce((select sum(l.duration_seconds) from task_time_logs l where l.completion_id = c.id), 0)::int) as extra
      from task_completions c
     where ${inSpaces(sql`c.space_id`)}
       ${who === null ? sql`` : sql`and c.completed_by = any(${who}::uuid[])`}
       ${period(sql`c.completed_at`)}
       ${afterCond(after, 0, sql`c.completed_at`, sql`c.id`, 'uuid')}
     order by c.completed_at desc, c.id desc
     limit ${n})`);
  }

  const revisionTypes = types.filter((t) => t !== 'link');
  if (types.includes('completion') && !revisionTypes.includes('completion_undone')) {
    revisionTypes.push('completion_undone');
  }
  if (revisionTypes.length > 0) {
    const revCond = (
      r: RawBuilder<unknown>,
    ) => sql`${who === null ? sql`` : sql`and ${r}.author_ids && ${who}::uuid[]`}
        ${period(sql`${r}.created_at`)}
        ${afterCond(after, 1, sql`${r}.created_at`, sql`${r}.id`, 'bigint')}`;
    const r = sql.ref('r');
    // completions only: just done task revisions and undo revisions (revisions_done_task_idx),
    // plus the revisions undone completions produced that are not done (found from their undo
    // revisions: revisions_done_task_idx, then the (entity_id, version) key)
    const revisionSource = revisionTypes.every(
      (t) => t === 'completion' || t === 'completion_undone',
    )
      ? sql`(select r.* from revisions r
              where ${inSpaces(sql`r.space_id`)} and r.entity_type = 'task'
                and (r.snapshot ->> 'status' = 'done' or r.undid_version is not null)
                ${revCond(r)}
              order by r.created_at desc, r.id desc)
            ${
              revisionTypes.includes('completion')
                ? sql`union all
            -- the revisions undone routine completions produced that are not done. The inner limit
            -- is safe: every row this part emits is classified 'completion' (undo_mark completed),
            -- so it survives the kind filter, and who, period and cursor are applied inside
            (select p.* from revisions u
               join revisions p on p.entity_id = u.entity_id and p.version = u.undid_version
              where ${inSpaces(sql`u.space_id`)} and u.entity_type = 'task'
                and (u.snapshot ->> 'status' = 'done' or u.undid_version is not null)
                and u.undid_version is not null
                and (p.snapshot ->> 'status') is distinct from 'done'
                ${revCond(sql.ref('p'))}
              order by p.created_at desc, p.id desc
              limit ${n})`
                : sql``
            }`
      : sql`select r.* from revisions r where ${inSpaces(sql`r.space_id`)} ${revCond(r)}`;
    branches.push(sql`(select 1 as rank, q.id::text as nid, null::uuid as uid, q.created_at as at,
        to_json(q.created_at) #>> '{}' as at_key, q.space_id, q.kind,
        q.entity_type::text as ttype, q.entity_id as tid, q.author_ids as actors,
        jsonb_build_object('version', q.version, 'changed_fields', q.changed_fields,
                           'restored_from', q.restored_from,
                           'deleted', q.snapshot -> 'deleted_at' <> 'null'::jsonb,
                           'archived', q.snapshot -> 'archived_at' <> 'null'::jsonb,
                           'due_date', q.snapshot -> 'due_date',
                           'prev_status', q.prev_status,
                           'prev_due_date', q.prev_due_date,
                           'prev_repeating', q.prev_repeating,
                           'repeating', q.snapshot -> 'repeat_rule' <> 'null'::jsonb,
                           'undo_mark', q.undo_mark) as extra
      -- each row is classified once, in order (lateral subqueries kept apart by offset 0, so the
      -- index order streams through and the scan stops when the page is full)
      from (select r.id, r.created_at, r.space_id, r.entity_type, r.entity_id, r.author_ids,
                   r.version, r.changed_fields, r.restored_from, r.snapshot,
                   pv.prev ->> 'status' as prev_status, pv.prev -> 'due_date' as prev_due_date,
                   pv.prev -> 'repeat_rule' <> 'null'::jsonb as prev_repeating,
                   m.undo_mark, k.kind
              from (${revisionSource}) r
             cross join lateral (
                   select case when r.undid_version is not null then 'undone'
                               when r.entity_type = 'task' and exists (
                                 select 1 from revisions u
                                  where u.entity_id = r.entity_id and u.undid_version = r.version)
                                 then 'completed'
                          end as undo_mark
                   offset 0) m
             cross join lateral (
                   -- the previous snapshot, only for a done task (one-off completion check) or
                   -- an undone routine completion's revision (its due date)
                   select case when r.entity_type = 'task' and (r.snapshot ->> 'status' = 'done'
                                     or m.undo_mark = 'completed') then
                            (select x.snapshot from revisions x
                              where x.entity_id = r.entity_id and x.version = r.version - 1)
                          end as prev
                   offset 0) pv
             cross join lateral (select ${revisionKindExpr} as kind offset 0) k
             where k.kind = any(${revisionTypes}::text[])
             order by r.created_at desc, r.id desc
             limit ${n}) q
     order by q.created_at desc, q.id desc
     limit ${n})`);
  }

  if (types.includes('link')) {
    branches.push(sql`(select 2 as rank, l.id::text as nid, null::uuid as uid, l.created_at as at,
        to_json(l.created_at) #>> '{}' as at_key, l.space_id, 'link'::text as kind,
        l.owner_type::text as ttype, l.owner_id as tid,
        array_remove(array[l.created_by], null) as actors,
        jsonb_build_object('op', l.op, 'other_type', l.target_type, 'other_id', l.target_id) as extra
      from link_log l
     where ${inSpaces(sql`l.space_id`)}
       ${who === null ? sql`` : sql`and l.created_by = any(${who}::uuid[])`}
       ${period(sql`l.created_at`)}
       ${afterCond(after, 2, sql`l.created_at`, sql`l.id`, 'bigint')}
     order by l.created_at desc, l.id desc
     limit ${n})`);
  }

  return sql<FeedRow>`select rank, nid, uid, at_key, space_id, kind, ttype, tid, actors, extra
    from (${sql.join(branches, sql` union all `)}) f
   order by at desc, rank, nid::bigint desc nulls last, uid desc nulls last
   limit ${n}`;
}

interface TargetInfo {
  type: ActivityTargetType;
  title: string;
  state: ActivityTarget['state'];
  firstLine?: string;
}

const ITEM_TYPES: readonly string[] = ['document', 'task', 'event', 'inbox'];
/** The map key of a target: items by id alone (their kind is the live one, it may have changed). */
const targetKey = (type: string, id: string) =>
  ITEM_TYPES.includes(type) ? `item:${id}` : `${type}:${id}`;

/**
 * Titles and states of objects as they are now, under RLS (not visible or purged: absent). Items are
 * read through their live kind (capture-classify.md 10: the entries of an item whose kind changed name
 * it as it is now; a dormant row is invisible); an untitled inbox entry adds its `firstLine`.
 */
async function loadTargets(
  trx: Transaction<DB>,
  refs: { type: ActivityTargetType; id: string }[],
): Promise<Map<string, TargetInfo>> {
  const byType = new Map<ActivityTargetType, string[]>();
  const itemIds: string[] = [];
  for (const r of refs) {
    if (ITEM_TYPES.includes(r.type)) {
      if (!itemIds.includes(r.id)) itemIds.push(r.id);
      continue;
    }
    const list = byType.get(r.type) ?? [];
    if (!list.includes(r.id)) list.push(r.id);
    byType.set(r.type, list);
  }
  const parts: RawBuilder<unknown>[] = [];
  for (const [type, ids] of byType) {
    if (type === 'space') {
      parts.push(sql`select 'space'::text as type, s.id, s.title,
          case when s.deleted_at is null then 'live' else 'trashed' end as state, null::text as first_line
        from spaces s where s.id = any(${ids}::uuid[])`);
    } else {
      const table = sql.table(
        { project: 'projects', area: 'areas', folder: 'folders' }[
          type as 'project' | 'area' | 'folder'
        ],
      );
      parts.push(sql`select ${type}::text as type, t.id, t.title,
          entity_state(${type}::entity_type, t.id) as state, null::text as first_line
        from ${table} t where t.id = any(${ids}::uuid[])`);
    }
  }
  if (itemIds.length > 0) {
    const ids = sql`${itemIds}::uuid[]`;
    parts.push(sql`select x.type, x.id, x.title, entity_state(x.type::entity_type, x.id) as state,
          x.first_line
        from (select e.kind::text as type, e.id, e.title,
                     case when e.kind = 'inbox' and e.title = '' then ${firstLineExpr('e')} end as first_line
                from entities e
               where e.id = any(${ids})
                 and e.kind in ('document', 'task', 'event', 'inbox')) x`);
  }
  const out = new Map<string, TargetInfo>();
  if (parts.length === 0) return out;
  const { rows } = await sql<{
    type: ActivityTargetType;
    id: string;
    title: string;
    state: string | null;
    first_line: string | null;
  }>`${sql.join(parts, sql` union all `)}`.execute(trx);
  for (const r of rows) {
    if (r.state === null) continue;
    out.set(targetKey(r.type, r.id), {
      type: r.type,
      title: r.title,
      state: r.state === 'trashed' ? 'trashed' : r.state === 'archived' ? 'archived' : 'live',
      ...(r.first_line ? { firstLine: r.first_line } : {}),
    });
  }
  return out;
}

const targetOf = (
  targets: Map<string, TargetInfo>,
  type: ActivityTargetType,
  id: string,
): ActivityTarget => {
  const t = targets.get(targetKey(type, id));
  return t === undefined
    ? { type, id, title: DELETED_TITLE, state: 'deleted' }
    : {
        type: t.type,
        id,
        title: t.title,
        state: t.state,
        ...(t.firstLine !== undefined ? { firstLine: t.firstLine } : {}),
      };
};

/** Column names of a revision's kind → API names (spaces: `name`, `deletedAt`). */
function changedFieldsOf(type: ActivityTargetType, columns: string[]): string[] {
  if (type === 'space') {
    const map: Record<string, string> = { title: 'name', deleted_at: 'deletedAt' };
    return [...new Set(columns.flatMap((c) => (map[c] === undefined ? [] : [map[c]])))];
  }
  return type in COLUMN_FIELDS ? apiFields(type as Kind, columns) : [];
}

interface TaskState {
  version: number;
  status: string;
  state: string | null;
  latest: number | null;
}

/** `GET /api/activity` (ADR-028). */
export async function loadActivity(
  trx: Transaction<DB>,
  userId: string,
  q: ActivityQuery,
): Promise<ActivityPage> {
  const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, Cursor);
  const spaces = await feedSpaces(trx, userId, q);
  const types = q.types ?? ['completion', 'created', 'edited', 'link', 'trash', 'archive'];
  const who =
    q.who === undefined ? null : [...new Set(q.who.map((w) => (w === 'me' ? userId : w)))];
  const fromAt = q.from === undefined ? null : localToInstant(`${q.from}T00:00`, q.tz!);
  const toAt = q.to === undefined ? null : localToInstant(`${q.to}T00:00`, q.tz!);
  if (spaces.size === 0) return { items: [], nextCursor: null };

  const { rows } = await activityFeedQuery({
    spaceIds: [...spaces.keys()],
    who,
    types,
    fromAt,
    toAt,
    after,
    limit: q.limit,
  }).execute(trx);
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > q.limit && last !== undefined
      ? encodeCursor([last.at_key, last.rank, last.nid ?? last.uid])
      : null;

  // targets (link entries: both ends), actors, task states for undo
  const refs: { type: ActivityTargetType; id: string }[] = [];
  const userIds = new Set<string>();
  const taskIds = new Set<string>();
  for (const r of page) {
    refs.push({ type: r.ttype, id: r.tid });
    if (r.kind === 'link') {
      refs.push({ type: r.extra.other_type as ActivityTargetType, id: r.extra.other_id as string });
    }
    if (r.kind === 'completion') taskIds.add(r.tid);
    r.actors.forEach((a) => userIds.add(a));
  }
  const targets = await loadTargets(trx, refs);
  const users = new Map<string, ActivityActor>();
  if (userIds.size > 0) {
    const { rows: us } = await sql<{ id: string; shown_name: string; avatar_url: string | null }>`
      select id, shown_name, avatar_url from users where id = any(${[...userIds]}::uuid[])`.execute(
      trx,
    );
    for (const u of us) users.set(u.id, { id: u.id, name: u.shown_name, avatarUrl: u.avatar_url });
  }
  const tasks = new Map<string, TaskState>();
  if (taskIds.size > 0) {
    const { rows: ts } = await sql<TaskState & { id: string }>`
      select t.id, t.version, t.status::text as status, entity_state('task', t.id) as state,
             (select max(c.task_version) from task_completions c where c.task_id = t.id) as latest
        from tasks t where t.id = any(${[...taskIds]}::uuid[])`.execute(trx);
    for (const t of ts) tasks.set(t.id, t);
  }

  const items = page.map((r): ActivityEntry => {
    const space = spaces.get(r.space_id)!;
    const canEdit = space.role === 'owner' || space.role === 'editor';
    const base = {
      at: new Date(r.at_key).toISOString(),
      actors: r.actors.map((a) => users.get(a) ?? { id: a, name: DELETED_USER, avatarUrl: null }),
      spaceId: r.space_id,
      spaceName: space.name,
      target: targetOf(targets, r.ttype, r.tid),
      undo: null,
      undoBlockedByLater: false as const,
    };
    const x = r.extra;
    if (r.rank === 0) {
      const task = tasks.get(r.tid);
      const tv = x.task_version as number;
      const live = canEdit && task !== undefined && task.state === 'live';
      let undo: ActivityUndo | null = null;
      if (live && task.latest === tv && task.version === tv) {
        undo = { kind: 'routine', taskId: r.tid, completionId: r.uid!, baseVersion: tv };
      }
      const dur = Number(x.duration_seconds ?? 0);
      return {
        ...base,
        id: `c:${r.uid}`,
        kind: 'completion',
        details: {
          isRoutine: Boolean(x.is_routine),
          dueDate: (x.due_date as string | null) ?? null,
          nextDueDate: (x.next_due_date as string | null) ?? null,
          completionId: r.uid!,
          ...(dur > 0 ? { durationSeconds: dur } : {}),
        },
        undo,
        undoBlockedByLater: live && task.latest !== null && task.latest > tv,
      };
    }
    if (r.rank === 2) {
      return {
        ...base,
        id: `l:${r.nid}`,
        kind: 'link',
        details: {
          op: x.op as 'linked' | 'unlinked',
          owner: base.target,
          other: targetOf(targets, x.other_type as ActivityTargetType, x.other_id as string),
        },
      };
    }
    const id = `r:${r.nid}`;
    switch (r.kind) {
      case 'completion_undone':
        return {
          ...base,
          id,
          kind: 'completion_undone',
          details: {
            isRoutine: x.repeating === true,
            dueDate: (x.due_date as string | null) ?? null,
            completionId: null,
          },
        };
      case 'completion': {
        if (x.undo_mark === 'completed') {
          // the revision a since-undone completion produced
          return {
            ...base,
            id,
            kind: 'completion',
            details: {
              isRoutine: x.prev_repeating === true,
              dueDate: (x.prev_due_date as string | null) ?? null,
              nextDueDate: x.repeating === true ? ((x.due_date as string | null) ?? null) : null,
              completionId: null,
            },
            undo: null,
            undoBlockedByLater: false,
          };
        }
        const task = tasks.get(r.tid);
        const version = x.version as number;
        const prev = x.prev_status === 'in_progress' ? 'in_progress' : 'todo';
        const undo: ActivityUndo | null =
          canEdit &&
          task !== undefined &&
          task.state === 'live' &&
          task.version === version &&
          task.status === 'done'
            ? { kind: 'task', taskId: r.tid, baseVersion: version, status: prev }
            : null;
        return {
          ...base,
          id,
          kind: 'completion',
          details: {
            isRoutine: false,
            dueDate: (x.due_date as string | null) ?? null,
            nextDueDate: null,
          },
          undo,
          undoBlockedByLater: false,
        };
      }
      case 'created':
        return { ...base, id, kind: 'created', details: {} };
      case 'trash':
        return { ...base, id, kind: 'trash', details: { op: x.deleted ? 'trashed' : 'restored' } };
      case 'archive':
        return {
          ...base,
          id,
          kind: 'archive',
          details: { op: x.archived ? 'archived' : 'unarchived' },
        };
      default:
        return {
          ...base,
          id,
          kind: 'edited',
          details: {
            changedFields: changedFieldsOf(r.ttype, x.changed_fields as string[]),
            ...(x.restored_from === null ? {} : { restoredFrom: x.restored_from as number }),
          },
        };
    }
  });
  return { items, nextCursor };
}
