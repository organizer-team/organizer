import type { DB } from '@organizer/db';
import {
  endsWithCompletion,
  firstOnOrAfter,
  nextAfter,
  nextFromCompletion,
  parseRule,
  type Rule,
} from '@organizer/rules';
import type { CompleteTaskBody, TaskCompletion, TaskCompletionEntry } from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { ApiError, archived, editConflict, invalidRequest, notFound } from '../errors.js';
import { apiFields } from './history.js';
import { decodeCursor, toPage } from './cursor.js';
import { getLive, lockLive, type RowOf } from './store.js';

/**
 * Routines (para-model e, TK-09 to TK-11): a routine is one task with a repeat rule. Completing it
 * logs a `task_completions` row and moves its due date by the rule; the next date is computed here, in
 * TypeScript (`@organizer/rules`), from the task row locked in the request's transaction, then written
 * by the security definer `complete_task` (which re-checks access and the version).
 */

type TaskRow = RowOf['task'];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The server's current UTC date, `YYYY-MM-DD`. */
export const serverToday = (now = Date.now()): string => new Date(now).toISOString().slice(0, 10);

/**
 * A client's local date (`completedOn`, `today`) must be within one day of the server's UTC date
 * (para-model e.3, decided 2026-12-12): else 400 invalid_request.
 */
export function checkClientDate(date: string, now = Date.now()): void {
  const diff = Date.parse(`${date}T00:00:00Z`) - Date.parse(`${serverToday(now)}T00:00:00Z`);
  if (!Number.isFinite(diff) || Math.abs(diff) > DAY_MS) throw invalidRequest();
}

/** How far back a routine's start or due date may lie (years before `today`). */
export const MAX_PAST_YEARS = 10;

/**
 * A routine's start or due date must not lie more than 10 years before `today` (the client's date or
 * the server's); the date format already caps it at 9999-12-31. Else 400 invalid_request. Keeps the
 * input sane; the rule arithmetic itself does not depend on the start's age (`@organizer/rules`
 * fast-forwards).
 */
export function checkRoutineDate(date: string | null | undefined, today: string): void {
  if (date === null || date === undefined) return;
  const min = `${String(Number(today.slice(0, 4)) - MAX_PAST_YEARS).padStart(4, '0')}${today.slice(4)}`;
  if (date < min || date > '9999-12-31') throw invalidRequest();
}

function ruleOf(text: string): Rule {
  const parsed = parseRule(text);
  if (!parsed.ok) throw invalidRequest();
  return parsed.rule;
}

/**
 * The rule fields of a task create or PATCH (TK-09 c3), given the effective values after the request:
 * `rule` (not null), `start` (null: not given), `due` (null: no due date), and whether the rule is newly
 * set or changed (`ruleSet`). With no due date and a newly set rule, the first due date is the rule's
 * first date on or after `today` (anchored on `start`, else `today`); `start` defaults to the due date
 * (else `today`). A rule that yields no date at all from its start (UNTIL before the start) is 400.
 */
export function ruleSetup(opts: {
  rule: string;
  start: string | null;
  due: string | null;
  ruleSet: boolean;
  today: string;
}): { start: string; due: string | null } {
  const rule = ruleOf(opts.rule);
  checkRoutineDate(opts.start, opts.today);
  checkRoutineDate(opts.due, opts.today);
  let due = opts.due;
  if (due === null && opts.ruleSet) {
    due = firstOnOrAfter(rule, opts.start ?? opts.today, opts.today);
    if (due === null) throw invalidRequest();
  }
  const start = opts.start ?? due ?? opts.today;
  if (firstOnOrAfter(rule, start, start) === null) throw invalidRequest();
  return { start, due };
}

/** The `today` of a create or PATCH body: checked against the server's date; default the server's. */
export function todayOf(body: { today?: string }, now = Date.now()): string {
  if (body.today === undefined) return serverToday(now);
  checkClientDate(body.today, now);
  return body.today;
}

/**
 * The next due date of a routine completed on `completedOn` (para-model e.3) and whether this
 * completion ends it:
 * - `by_schedule`: the rule's next date (anchored on `repeat_start`) after the current due date, or
 *   after `completedOn` when there is none (a hand-edited due date is followed by the rule again);
 * - `from_completion`: one rule step from `completedOn` (`nextFromCompletion`);
 * - `ask`: `nextDueDate` of the body (null: "No date"; absent: the by_schedule date).
 * Ended: the computed date is null (UNTIL passed) or this completion reaches COUNT. For `ask` with a
 * supplied date (or null), only COUNT or the by_schedule date being null (UNTIL passed) end it.
 */
export function nextDue(
  row: Pick<TaskRow, 'repeat_rule' | 'repeat_start' | 'repeat_mode' | 'repeat_count' | 'due_date'>,
  completedOn: string,
  supplied: string | null | undefined,
): { next: string | null; ended: boolean } {
  const rule = ruleOf(row.repeat_rule!);
  const start = row.repeat_start!;
  const scheduled = nextAfter(rule, start, row.due_date ?? completedOn);
  const countEnds = endsWithCompletion(rule, row.repeat_count);
  if (row.repeat_mode === 'ask' && supplied !== undefined) {
    return { next: supplied, ended: countEnds || scheduled === null };
  }
  const next =
    row.repeat_mode === 'from_completion' ? nextFromCompletion(rule, completedOn) : scheduled;
  return { next, ended: countEnds || next === null };
}

/** The columns behind the API field `status` (a completion changes `repeat_count`, e.5). */
export const STATUS_COLUMNS = ['status', 'completed_at', 'repeat_count'] as const;

/** `changed_fields_since` as API names; `["version"]` if none of them is exposed. */
async function changedSince(trx: Transaction<DB>, id: string, base: number): Promise<string[]> {
  const { rows } = await sql<{ f: string[] }>`
    select changed_fields_since(${id}, ${base}) as f`.execute(trx);
  const fields = apiFields('task', rows[0]?.f ?? []);
  return fields.length > 0 ? fields : ['version'];
}

/** 409 archived if the task is archived (itself or under an archived folder). */
async function requireNotArchived(trx: Transaction<DB>, id: string): Promise<void> {
  const { rows } = await sql<{ state: string | null }>`
    select item_state('task', ${id}::uuid) as state`.execute(trx);
  if (rows[0]?.state === 'archived') throw archived();
}

interface CompletionRow {
  id: string;
  task_id: string;
  completed_at: Date;
  completed_by: string | null;
  due_date: string | null;
  next_due_date: string | null;
  task_version: number;
  duration_seconds: number | string;
  time_log_count: number | string;
  /** `completed_at` as PostgreSQL prints it in JSON (microseconds), for the cursor. */
  at_key: string;
}

const completionColumns = sql`c.id, c.task_id, c.completed_at, c.completed_by, c.due_date,
  c.next_due_date, c.task_version, to_json(c.completed_at) #>> '{}' as at_key,
  coalesce((select sum(l.duration_seconds) from task_time_logs l where l.completion_id = c.id), 0)::int as duration_seconds,
  (select count(*) from task_time_logs l where l.completion_id = c.id)::int as time_log_count`;

export const toCompletion = (r: CompletionRow): TaskCompletion => ({
  id: r.id,
  completedAt: new Date(r.completed_at).toISOString(),
  completedBy: r.completed_by,
  dueDate: r.due_date,
  nextDueDate: r.next_due_date,
  durationSeconds: Number(r.duration_seconds),
  timeLogCount: Number(r.time_log_count),
});

/** A list entry: the completion plus the task version it produced. */
const toCompletionEntry = (r: CompletionRow): TaskCompletionEntry => ({
  ...toCompletion(r),
  taskVersion: r.task_version,
});

/**
 * `POST /api/tasks/:id/complete` (para-model e.3): the task locked; 404 not visible, 403 viewer, 409
 * archived; `baseVersion` above the current version 422; `completedOn` within one day of the server's
 * date (400). A routine: `baseVersion` below the current version is 409 conflict (PATCH-shaped,
 * `conflictingFields` the fields changed since); `nextDueDate` only for mode `ask` (400 otherwise). A
 * task that does not repeat becomes done exactly like PATCH `status: done` (field-level merge, no log
 * row, `nextDueDate` 400), except when its rule was removed since `baseVersion`: 409 conflict (the
 * client completed a routine).
 */
export async function completeTask(
  trx: Transaction<DB>,
  id: string,
  body: CompleteTaskBody,
  toApi: (row: TaskRow) => unknown,
  now = Date.now(),
): Promise<{ row: TaskRow; completion: CompletionRow | null }> {
  checkClientDate(body.completedOn, now);
  const row = await lockLive(trx, 'task', id);
  await requireNotArchived(trx, id);
  if (body.baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (row.repeat_rule === null) {
    // like PATCH { status: "done" } (E2): a stale baseVersion conflicts only if the status changed
    // since, or if the rule was removed since: the client completed a routine, so a plain done would
    // not be what it asked for (409 with the current task)
    let changed: string[] = [];
    if (body.baseVersion < row.version) {
      const { rows } = await sql<{ f: string[] }>`
        select changed_fields_since(${id}, ${body.baseVersion}) as f`.execute(trx);
      changed = rows[0]?.f ?? [];
      if (changed.includes('repeat_rule')) {
        throw editConflict(toApi(row), await changedSince(trx, id, body.baseVersion));
      }
    }
    if (body.nextDueDate !== undefined) throw invalidRequest();
    if (row.status === 'done') return { row, completion: null };
    if (STATUS_COLUMNS.some((c) => changed.includes(c))) {
      throw editConflict(toApi(row), ['status']);
    }
    const { rows } = await sql<{ id: string }>`
      select complete_task(${id}::uuid, ${row.version}::int, null::date, false) as id`.execute(trx);
    const completionId = rows[0]!.id;
    const task = await getLive(trx, 'task', id);
    const { rows: c } = await sql<CompletionRow>`
      select ${completionColumns} from task_completions c where c.id = ${completionId}`.execute(
      trx,
    );
    return { row: task, completion: c[0]! };
  }
  // a routine: the next date is computed from the row as it is, so any change since is a conflict
  if (body.baseVersion < row.version) {
    throw editConflict(toApi(row), await changedSince(trx, id, body.baseVersion));
  }
  if (body.nextDueDate !== undefined && row.repeat_mode !== 'ask') throw invalidRequest();
  checkRoutineDate(body.nextDueDate, serverToday(now));
  const { next, ended } = nextDue(row, body.completedOn, body.nextDueDate);
  const { rows } = await sql<{ id: string }>`
    select complete_task(${id}::uuid, ${body.baseVersion}::int, ${next}::date, ${ended}) as id`.execute(
    trx,
  );
  const completionId = rows[0]!.id;
  const task = await getLive(trx, 'task', id);
  const { rows: c } = await sql<CompletionRow>`
    select ${completionColumns} from task_completions c where c.id = ${completionId}`.execute(trx);
  return { row: task, completion: c[0]! };
}

/**
 * `POST /api/tasks/:id/completions/:cid/undo` (para-model e.4): only the latest completion and only
 * while the task is still at the version it produced (and `baseVersion` is that version): else 409
 * conflict with the current task and `conflictingFields: ["version"]`; `baseVersion` above the current
 * version 422; an unknown completion (or one of another task) 404. Restores the state before as a new
 * version and deletes the log row.
 */
export async function undoCompletion(
  trx: Transaction<DB>,
  id: string,
  completionId: string,
  baseVersion: number,
  toApi: (row: TaskRow) => unknown,
): Promise<TaskRow> {
  const row = await lockLive(trx, 'task', id);
  const { rows } = await sql<{ task_version: number; latest: boolean }>`
    select c.task_version,
           not exists (select 1 from task_completions x
                        where x.task_id = c.task_id and x.task_version > c.task_version) as latest
      from task_completions c where c.id = ${completionId} and c.task_id = ${id}`.execute(trx);
  const c = rows[0];
  if (!c) throw notFound();
  await requireNotArchived(trx, id);
  if (baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (baseVersion < row.version || row.version !== c.task_version || !c.latest) {
    throw editConflict(toApi(row), ['version']);
  }
  await sql`select undo_task_completion(${id}::uuid, ${completionId}::uuid, ${baseVersion}::int)`.execute(
    trx,
  );
  return getLive(trx, 'task', id);
}

const CompletionCursor = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

/** `GET /api/tasks/:id/completions` (TK-11): any member; newest first (completedAt desc, id desc). */
export async function listCompletions(
  trx: Transaction<DB>,
  id: string,
  q: { limit: number; cursor?: string },
): Promise<{ items: TaskCompletionEntry[]; nextCursor: string | null }> {
  const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, CompletionCursor);
  await getLive(trx, 'task', id);
  const { rows } = await sql<CompletionRow>`
    select ${completionColumns} from task_completions c
     where c.task_id = ${id}
       ${after === undefined ? sql`` : sql`and (c.completed_at, c.id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`}
     order by c.completed_at desc, c.id desc
     limit ${q.limit + 1}`.execute(trx);
  return toPage(rows, q.limit, toCompletionEntry, (r) => [r.at_key, r.id]);
}
