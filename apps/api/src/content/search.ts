import type { DB } from '@organizer/db';
import {
  SearchItemType,
  hasTextRun,
  type ResolvedItem,
  type SearchHome,
  type SearchItem,
  type SearchPage,
  type SearchQuery,
} from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { invalidRequest } from '../errors.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { firstLineExpr } from './store.js';

/**
 * Global search (para-model i.6, NV-05) and batch resolve (i.7, DC-11). Both run in `withUserTx`:
 * the candidates of a search page come from `search_candidates` (security definer, ids only, the
 * caller's spaces only); the rows themselves, and everything resolve returns, are read under RLS.
 */

/** Characters (code points) of a snippet. */
export const SNIPPET_LENGTH = 160;
/** A partial word cut at a snippet edge is dropped when a space is this close to the edge. */
const WORD_EDGE = 20;

/** `q` as a literal ILIKE pattern: `\`, `%` and `_` escaped, wrapped in `%…%` (substring). */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, '\\$&')}%`;
}

const At = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
const Rank = z.union([z.literal(0), z.literal(1)]);
/**
 * Cursor: the last candidate of the page and the boost space. `[0, rank, updatedAt, id, type, spaceId]`
 * in the title pass, `[1, rank, updatedAt, id, null, spaceId]` in the text pass (rank 0 = the
 * `spaceId` space; `spaceId` null without a boost). A cursor of another `spaceId` is 400.
 */
const SearchCursor = z.union([
  z.tuple([z.literal(0), Rank, At, z.uuid(), SearchItemType, z.uuid().nullable()]),
  z.tuple([z.literal(1), Rank, At, z.uuid(), z.null(), z.uuid().nullable()]),
]);

interface Candidate {
  type: SearchItemType;
  id: string;
  rank: 0 | 1;
  at_text: string;
}

interface SearchRow {
  ord: number;
  type: SearchItemType;
  id: string;
  space_id: string;
  space_name: string;
  title: string;
  state: string | null;
  home: SearchHome;
  folder_id: string | null;
  due_date: string | null;
  task_status: string | null;
  first_line: string | null;
  home_path: { id: string; title: string }[];
  /** The snippet window (code points), the match's offset in it (code points), or nulls. */
  snippet_text: string | null;
  match_at: number | null;
  /** The character just before / after the window ('' at the text's edge). */
  before_char: string | null;
  after_char: string | null;
}

/**
 * Up to `n` candidates of one pass after the cursor, from `search_candidates` (security definer: it
 * uses the trigram indexes, which RLS keeps the planner from using; ids only, the caller's spaces
 * only; ADR-026).
 */
async function candidates(
  trx: Transaction<DB>,
  pattern: string,
  pass: 'title' | 'text',
  n: number,
  boost: string | undefined,
  after: readonly [number, string, string, SearchItemType | null] | undefined,
): Promise<Candidate[]> {
  const { rows } = await sql<Candidate>`
    select c.type::text as type, c.id, c.rank,
           to_char(c.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at_text
      from search_candidates(${pattern}, ${pass}, ${n}::int, ${boost ?? null}::uuid,
                             ${after?.[0] ?? null}::int, ${after?.[1] ?? null}::timestamptz,
                             ${after?.[2] ?? null}::uuid, ${after?.[3] ?? null}::entity_type) c
     order by c.rank, c.updated_at desc, c.id, c.type`.execute(trx);
  return rows;
}

export async function search(trx: Transaction<DB>, q: SearchQuery): Promise<SearchPage> {
  const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, SearchCursor);
  if (after !== undefined && after[5] !== (q.spaceId ?? null)) throw invalidRequest();
  // Without a run of 3 letters or digits titles only (no trigram: the text pass would read every
  // document); a cursor never moves into the text pass then.
  const textSearched = hasTextRun(q.q);
  if (!textSearched && after !== undefined && after[0] === 1) throw invalidRequest();
  const pattern = likePattern(q.q);
  const n = q.limit + 1;

  // Title matches first, then text matches; each pass has its own keyset (rank, time, id).
  const found: (Candidate & { m: 0 | 1 })[] = [];
  if (after === undefined || after[0] === 0) {
    const key =
      after === undefined ? undefined : ([after[1], after[2], after[3], after[4]] as const);
    for (const c of await candidates(trx, pattern, 'title', n, q.spaceId, key)) {
      found.push({ ...c, m: 0 });
    }
  }
  if (textSearched && found.length < n) {
    const key = after?.[0] === 1 ? ([after[1], after[2], after[3], null] as const) : undefined;
    for (const c of await candidates(trx, pattern, 'text', n - found.length, q.spaceId, key)) {
      found.push({ ...c, m: 1 });
    }
  }
  const page = found.slice(0, q.limit);
  const last = page.at(-1);
  const nextCursor =
    found.length > q.limit && last !== undefined
      ? encodeCursor([
          last.m,
          last.rank,
          last.at_text,
          last.id,
          last.m === 0 ? last.type : null,
          q.spaceId ?? null,
        ])
      : null;
  if (page.length === 0) return { items: [], nextCursor, textSearched };

  // The page rows read by id under RLS (an id RLS hides, or one trashed meanwhile, is dropped: the
  // page is then shorter, the cursor still follows the candidates).
  const ids = page.map((c) => c.id);
  const W = sql.lit(SNIPPET_LENGTH);
  const L = sql.lit(Array.from(q.q).length);
  // `home`: an item's own home column; a folder lives in Resources; a project or area is its kind.
  const part = (type: SearchItemType, table: string, folder: string | null, home: string) => {
    const isItem = type === 'document' || type === 'task' || type === 'event' || type === 'inbox';
    return sql`
      select ${type}::text as type, t.id, t.space_id, ${isItem ? sql`e.title` : sql`t.title`} as title,
             ${folder === null ? sql`null::uuid` : sql.ref(`t.${folder}`)} as folder_id,
             ${home === 'column' ? sql`t.home::text` : sql`${home}::text`} as home,
             ${type === 'task' ? sql`t.due_date::text` : sql`null::text`} as due_date,
             ${type === 'task' ? sql`t.status::text` : sql`null::text`} as task_status,
             ${type === 'inbox' ? firstLineExpr('e') : sql`null::text`} as first_line
        from ${sql.table(table)} t
        ${isItem ? sql`join entities e on e.id = t.id` : sql``}
       where t.id = any(${ids}::uuid[])`;
  };
  const { rows } = await sql<SearchRow>`
    with recursive page (ord, type, id) as (
      select * from unnest(${page.map((_, i) => i)}::int[], ${page.map((c) => c.type)}::text[],
                           ${ids}::uuid[])
    ),
    hits as materialized (
      select p.ord, x.type, x.id, x.space_id, x.title, x.folder_id, x.home, x.due_date, x.task_status,
             x.first_line, entity_state(x.type::entity_type, x.id) as state
        from page p
        join (${part('project', 'projects', null, 'project')}
              union all ${part('area', 'areas', null, 'area')}
              union all ${part('folder', 'folders', 'parent_id', 'resources')}
              union all ${part('document', 'documents', 'folder_id', 'column')}
              union all ${part('task', 'tasks', 'folder_id', 'column')}
              union all ${part('event', 'events', 'folder_id', 'column')}
              union all ${part('inbox', 'inbox_entries', 'folder_id', 'column')}) x
          on x.id = p.id and x.type = p.type
    ),
    -- the searched text of the page's items (entities.description, plus documents.plain_text)
    bodies as materialized (
      select e.id,
             case
               when h.type = 'document' and strpos(lower(e.description), lower(${q.q})) = 0
               then b.plain_text
               else e.description
             end as body
        from hits h
        join entities e on e.id = h.id
        left join documents b on b.id = h.id and h.type = 'document'
       where h.type in ('document', 'task', 'event', 'inbox')
    ),
    up (start_id, id, parent_id, title, depth) as (
      select f.id, f.id, f.parent_id, f.title, 0 from folders f
       where f.id in (select folder_id from hits)
      union all
      select up.start_id, f.id, f.parent_id, f.title, up.depth + 1
        from folders f join up on f.id = up.parent_id
       where up.depth < 100
    ),
    snip as materialized (
      -- the first match by strpos(lower(text), lower(q)), in code points; kept only if lower() did not
      -- change the prefix's length and the text at that offset matches (else no snippet)
      select h.id, x.pos,
             case when ${L} >= ${W} then x.pos
                  else greatest(1, least(x.pos - (${W} - ${L}) / 2, x.len - ${W} + 1)) end as ws
        from hits h
        join bodies d on d.id = h.id
        cross join lateral (select strpos(lower(d.body), lower(${q.q})) as pos,
                                   char_length(d.body) as len) x
       where x.pos > 0
         and char_length(lower(left(d.body, x.pos - 1))) = x.pos - 1
         and substr(d.body, x.pos, ${L}) ilike ${pattern} escape '\\'
    )
    select h.ord, h.type, h.id, h.space_id, s.title as space_name, h.title, h.state,
           h.home, h.folder_id, h.due_date, h.task_status, h.first_line,
           coalesce((select json_agg(json_build_object('id', up.id, 'title', up.title)
                                     order by up.depth desc)
                       from up where up.start_id = h.folder_id), '[]'::json) as home_path,
           substr(d.body, sn.ws, ${W}) as snippet_text,
           sn.pos - sn.ws as match_at,
           case when sn.ws > 1 then substr(d.body, sn.ws - 1, 1) else '' end as before_char,
           substr(d.body, sn.ws + ${W}, 1) as after_char
      from hits h
      join spaces s on s.id = h.space_id
      left join snip sn on sn.id = h.id
      left join bodies d on d.id = sn.id
     where h.state in ('live', 'archived')
     order by h.ord`.execute(trx);

  const items = rows.map((r): SearchItem => {
    const snippet =
      r.snippet_text === null || r.match_at === null
        ? undefined
        : makeSnippet(
            r.snippet_text,
            r.match_at,
            Array.from(q.q).length,
            r.before_char ?? '',
            r.after_char ?? '',
          );
    return {
      type: r.type,
      id: r.id,
      spaceId: r.space_id,
      spaceName: r.space_name,
      title: r.title,
      home: r.home,
      folderId: r.folder_id,
      homePath: r.home_path,
      archived: r.state === 'archived',
      ...(r.type === 'task' ? { dueDate: r.due_date, done: r.task_status === 'done' } : {}),
      ...(r.type === 'inbox' ? { firstLine: r.first_line ?? '' } : {}),
      ...(snippet === undefined ? {} : { snippet }),
    };
  });
  return { items, nextCursor, textSearched };
}

/**
 * The snippet from a window of the text (code points): `matchAt` is the match's start in the window
 * and `length` its length (code points; clipped at the window's end). `before` / `after` are the
 * characters just outside the window ('' at the text's edge). A word cut by the window (a non-space on
 * both sides of the edge) is dropped when a space is within `WORD_EDGE` characters and outside the
 * match; whitespace at both ends is trimmed (never inside the match). Offsets in UTF-16 units.
 */
export function makeSnippet(
  window: string,
  matchAt: number,
  length: number,
  before: string,
  after: string,
): { text: string; match: [number, number] } {
  const space = (c: string | undefined) => c !== undefined && /\s/.test(c);
  const cps = Array.from(window);
  const end = Math.min(cps.length, matchAt + length);
  let from = 0;
  let stop = cps.length;
  if (before !== '' && !space(before) && cps.length > 0 && !space(cps[0])) {
    for (let i = 0; i < Math.min(matchAt, WORD_EDGE); i++) {
      if (space(cps[i])) {
        from = i + 1;
        break;
      }
    }
  }
  if (after !== '' && !space(after) && cps.length > 0 && !space(cps.at(-1))) {
    for (let i = cps.length - 1; i >= Math.max(end, cps.length - WORD_EDGE); i--) {
      if (space(cps[i])) {
        stop = i;
        break;
      }
    }
  }
  while (from < matchAt && space(cps[from])) from++;
  while (stop > end && space(cps[stop - 1])) stop--;
  const kept = cps.slice(from, stop);
  const at = matchAt - from;
  const start = kept.slice(0, at).join('').length;
  return {
    text: kept.join(''),
    match: [start, start + kept.slice(at, end - from).join('').length],
  };
}

const RESOLVE_STATUS = { live: 'ok', archived: 'archived', trashed: 'trashed' } as const;

/**
 * Batch resolve: one entry per id in the input order (duplicates answered once each). Ids the caller
 * cannot see are told apart only by `resolve_items` (exists anywhere: `no_access`, else `purged`).
 */
export async function resolveItems(
  trx: Transaction<DB>,
  ids: readonly string[],
): Promise<ResolvedItem[]> {
  const unique = [...new Set(ids)];
  const { rows: states } = await sql<{ id: string; state: 'visible' | 'no_access' | 'purged' }>`
    select id, state from resolve_items(${unique}::uuid[])`.execute(trx);
  const visible = states.filter((s) => s.state === 'visible').map((s) => s.id);
  const found = new Map<
    string,
    { type: SearchItemType; title: string; space_id: string; state: string | null }
  >();
  if (visible.length > 0) {
    const part = (type: SearchItemType, table: string) => {
      const isItem = type === 'document' || type === 'task' || type === 'event' || type === 'inbox';
      return sql`
        select ${type}::text as type, t.id, ${isItem ? sql`e.title` : sql`t.title`} as title, t.space_id,
               entity_state(${type}::entity_type, t.id) as state
          from ${sql.table(table)} t
          ${isItem ? sql`join entities e on e.id = t.id` : sql``}
         where t.id = any(${visible}::uuid[])`;
    };
    const { rows } = await sql<{
      type: SearchItemType;
      id: string;
      title: string;
      space_id: string;
      state: string | null;
    }>`${part('project', 'projects')} union all ${part('area', 'areas')}
       union all ${part('folder', 'folders')} union all ${part('document', 'documents')}
       union all ${part('task', 'tasks')} union all ${part('event', 'events')}
       union all ${part('inbox', 'inbox_entries')}`.execute(trx);
    for (const r of rows) found.set(r.id, r);
  }
  const stateOf = new Map(states.map((s) => [s.id, s.state]));
  return ids.map((id): ResolvedItem => {
    const row = found.get(id);
    const status =
      row?.state === 'live' || row?.state === 'archived' || row?.state === 'trashed'
        ? RESOLVE_STATUS[row.state]
        : undefined;
    if (row !== undefined && status !== undefined) {
      return { id, status, type: row.type, title: row.title, spaceId: row.space_id };
    }
    // visible to resolve_items but not under RLS (should not happen): no data, like no access
    return { id, status: stateOf.get(id) === 'purged' ? 'purged' : 'no_access' };
  });
}
