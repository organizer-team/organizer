import {
  endsWithCompletion,
  firstOnOrAfter,
  nextAfter,
  nextFromCompletion,
  parseRule,
  type Rule,
} from '@organizer/rules';
import { invalidRequest } from '../errors.js';
import type { RowOf } from './store.js';

/**
 * Routine date and rule helpers (para-model e, ADR-041): a routine is one task with a repeat rule.
 */

type TaskRow = RowOf['task'];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The server's current UTC date, `YYYY-MM-DD`. */
export const serverToday = (now = Date.now()): string => new Date(now).toISOString().slice(0, 10);

/**
 * A client's local date (`today`) must be within one day of the server's UTC date: else 400.
 */
export function checkClientDate(date: string, now = Date.now()): void {
  const diff = Date.parse(`${date}T00:00:00Z`) - Date.parse(`${serverToday(now)}T00:00:00Z`);
  if (!Number.isFinite(diff) || Math.abs(diff) > DAY_MS) throw invalidRequest();
}

/** How far back a routine's start or due date may lie (years before `today`). */
export const MAX_PAST_YEARS = 10;

/**
 * A routine's start or due date must not lie more than 10 years before `today`. Else 400.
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
 * The rule fields of a task create or PATCH (TK-09 c3), given the effective values after the request.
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
 * The next due date of a routine when closing a period on `closedOn`, and whether this closes the
 * routine (UNTIL passed or COUNT reached).
 */
export function nextDue(
  row: Pick<TaskRow, 'repeat_rule' | 'repeat_start' | 'repeat_mode' | 'due_date'>,
  closedCount: number,
  closedOn: string,
  supplied: string | null | undefined,
): { next: string | null; ended: boolean } {
  const rule = ruleOf(row.repeat_rule!);
  const start = row.repeat_start ?? row.due_date ?? closedOn;
  const scheduled = nextAfter(rule, start, row.due_date ?? closedOn);
  const countEnds = endsWithCompletion(rule, closedCount);
  if (row.repeat_mode === 'ask' && supplied !== undefined) {
    return { next: supplied, ended: countEnds || scheduled === null };
  }
  const next =
    row.repeat_mode === 'from_completion' ? nextFromCompletion(rule, closedOn) : scheduled;
  return { next, ended: countEnds || next === null };
}

/** The columns behind the API field `status`. */
export const STATUS_COLUMNS = ['status', 'completed_at'] as const;
