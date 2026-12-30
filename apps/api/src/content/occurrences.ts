import type { DB } from '@organizer/db';
import {
  editExceptions,
  InvalidSeriesError,
  isOccurrenceKey,
  OVERRIDE_FIELDS,
  originalEnd,
  type OverrideField,
  type Series,
  type SeriesText,
} from '@organizer/rules';
import {
  Exceptions,
  type ExceptionValue,
  type OccurrenceThisBody,
  type OverrideFields,
  type UpdateEventBody,
} from '@organizer/shared';
import { sql, type Transaction } from 'kysely';
import { ApiError, archived, editConflict, invalidRequest, notFound } from '../errors.js';
import { seriesOf } from './events.js';
import { lockLive, type RowOf } from './store.js';

/**
 * "Only this event" (para-model f.3, EV-06 c2, c6): exceptions live in `events.exceptions`, keyed by
 * the occurrence's original local start (`YYYY-MM-DDTHH:mm`, all-day `YYYY-MM-DD`), each
 * `{ cancelled: true }` or `{ fields }`. They share the event's version, revisions and restore. The
 * column is one field for `changed_fields_since`, so a stale `baseVersion` is checked per key: the
 * key's value at `baseVersion` (the revision snapshot) against the current one; only keys changed on
 * both sides conflict (`exceptions.<key>`), the others merge.
 */

type EventRow = RowOf['event'];

/**
 * The stored exceptions of a row (or snapshot); `{}` if absent. Strict, for write paths: a stored
 * value that does not parse throws (500 internal_error) instead of being rewritten as `{}`.
 */
export function exceptionsOf(r: { exceptions?: unknown }): Exceptions {
  const parsed = Exceptions.safeParse(r.exceptions ?? {});
  if (!parsed.success) throw new Error('events.exceptions does not match the Exceptions schema');
  return parsed.data;
}

/**
 * Lenient, for reads only (the calendar's expansion): a stored value that does not parse is read as
 * `{}` (`ok` false, so the caller can log it).
 */
export function exceptionsOrEmpty(r: { exceptions?: unknown }): { ex: Exceptions; ok: boolean } {
  const parsed = Exceptions.safeParse(r.exceptions ?? {});
  return parsed.success ? { ex: parsed.data, ok: true } : { ex: {}, ok: false };
}

/** JSON equality independent of key order (jsonb normalises key order, JS keeps insertion order). */
function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'undefined';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}
export const sameJson = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** The keys whose value differs between two exception maps. */
export function changedKeys(a: Exceptions, b: Exceptions): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => !sameJson(a[k], b[k])).sort();
}

/**
 * Per-key conflict check (f.3): with `baseVersion` below the row's version and `exceptions` changed
 * since, the keys this edit changes (`mine`) that were also changed since `baseVersion` (snapshot at
 * `baseVersion` against the current value). Empty: the edit merges.
 */
export async function exceptionConflicts(
  trx: Transaction<DB>,
  row: EventRow,
  baseVersion: number,
  mine: readonly string[],
): Promise<string[]> {
  if (mine.length === 0 || baseVersion >= row.version) return [];
  const { rows } = await sql<{ f: string[] }>`
    select changed_fields_since(${row.id}, ${baseVersion}) as f`.execute(trx);
  if (!(rows[0]?.f ?? []).includes('exceptions')) return [];
  const { rows: snap } = await sql<{ ex: unknown }>`
    select snapshot -> 'exceptions' as ex from revisions
     where entity_type = 'event' and entity_id = ${row.id} and version = ${baseVersion}`.execute(
    trx,
  );
  const base = exceptionsOf({ exceptions: snap[0]?.ex ?? {} });
  const cur = exceptionsOf(row);
  return mine.filter((k) => !sameJson(base[k], cur[k])).map((k) => `exceptions.${k}`);
}

/** The override fields a series edit changes (a new value): they are stripped from every override. */
export function changedOverrideFields(
  now: Record<string, unknown>,
  body: Partial<Record<OverrideField, unknown>>,
): OverrideField[] {
  return OVERRIDE_FIELDS.filter((f) => body[f] !== undefined && body[f] !== now[f]);
}

/** The series fields an override compares with (title, description and the time fields). */
export function overrideBase(r: EventRow): Record<string, unknown> {
  const s = seriesOf(r);
  return {
    title: r.title,
    description: r.description,
    startLocal: s.startLocal,
    endLocal: s.endLocal,
    startDate: s.startDate,
    endDate: s.endDate,
  };
}

/** `editExceptions` (`@organizer/rules`); an invalid series is 400. */
export function editedExceptions(
  before: Series,
  after: Series & SeriesText,
  ex: Exceptions,
  strip: readonly OverrideField[],
): Exceptions {
  try {
    return editExceptions(before, after, ex, strip);
  } catch (err) {
    if (err instanceof InvalidSeriesError) throw invalidRequest();
    throw err;
  }
}

/**
 * The exceptions after a series PATCH (f.3, EV-06 c4; `editExceptions`): a field the PATCH changes (a
 * new value) is removed from every override, so other overridden fields stay; a start change under
 * the same rule pattern re-keys every exception by the start's shift (decided 2026-12-15: the time
 * fields of overrides shift too instead of being stripped); keys that are no longer occurrences are
 * cleared (a new `timezone` keeps the keys; switching `allDay` clears them all); values equal to the
 * series are dropped. `next` is the series after the PATCH with its title and description.
 */
export function seriesExceptions(
  cur: EventRow,
  body: UpdateEventBody,
  next: Series & SeriesText,
): Exceptions {
  const current = exceptionsOf(cur);
  if (Object.keys(current).length === 0) return current;
  const strip = changedOverrideFields(overrideBase(cur), body);
  return editedExceptions(seriesOf(cur), next, current, strip);
}

/** 422 invalid_request: `baseVersion` too high, or an occurrence route on an event without a rule. */
const invalidRequest422 = () => new ApiError(422, 'invalid_request');

/** The locked event for an occurrence edit, its series and exceptions; the common checks. */
export async function loadForOccurrence(
  trx: Transaction<DB>,
  id: string,
  key: string,
  baseVersion: number,
  allowArchived = false,
): Promise<{ row: EventRow; series: Series; current: Exceptions; isArchived: boolean }> {
  const row = await lockLive(trx, 'event', id); // 404 not visible, 403 a viewer
  const { rows } = await sql<{ s: string | null }>`
    select entity_state('event'::entity_type, ${id}) as s`.execute(trx);
  const isArchived = rows[0]?.s === 'archived';
  // an archived event is read only; trashing it is allowed (ADR-021): `allowArchived`
  if (isArchived && !allowArchived) throw archived();
  if (baseVersion > row.version) throw invalidRequest422();
  if (row.rrule === null) throw invalidRequest422();
  const series = seriesOf(row);
  let ok: boolean;
  try {
    ok = isOccurrenceKey(series, key);
  } catch (err) {
    if (err instanceof InvalidSeriesError) throw notFound();
    throw err;
  }
  if (!ok) throw notFound();
  return { row, series, current: exceptionsOf(row), isArchived };
}

/** Writes `next` unless it equals the current exceptions; 409 for keys changed on both sides. */
export async function writeExceptions(
  trx: Transaction<DB>,
  row: EventRow,
  baseVersion: number,
  current: Exceptions,
  next: Exceptions,
  toApi: (r: EventRow) => unknown,
): Promise<EventRow> {
  const mine = changedKeys(current, next);
  if (mine.length === 0) return row;
  const conflicts = await exceptionConflicts(trx, row, baseVersion, mine);
  if (conflicts.length > 0) throw editConflict(toApi(row), conflicts);
  const { rows } = await sql<EventRow>`
    update events set exceptions = ${JSON.stringify(next)}::jsonb
     where id = ${row.id} returning *`.execute(trx);
  if (!rows[0]) throw new ApiError(403, 'forbidden');
  return { ...rows[0], title: row.title, description: row.description };
}

/**
 * `PATCH /api/events/:id/occurrences/:key` with scope `this`: merges the body's fields into that
 * occurrence's override. Fields of the other kind 400; a field equal to the series' value (title,
 * description) or the occurrence's original time is dropped (a start equal to the key; an end equal
 * to the original end while the start is not moved), and an override left empty is removed; the
 * effective end before the effective start 400 (only a start given: the end is the start plus the
 * series' duration, as in the expansion). A cancelled occurrence is 404 (no longer an occurrence).
 */
export async function patchOccurrence(
  trx: Transaction<DB>,
  id: string,
  key: string,
  body: OccurrenceThisBody,
  toApi: (r: EventRow) => unknown,
): Promise<EventRow> {
  const { row, series, current } = await loadForOccurrence(trx, id, key, body.baseVersion);
  const allDay = series.allDay;
  if (allDay && (body.startLocal !== undefined || body.endLocal !== undefined)) {
    throw invalidRequest();
  }
  if (!allDay && (body.startDate !== undefined || body.endDate !== undefined)) {
    throw invalidRequest();
  }
  const existing: ExceptionValue | undefined = current[key];
  if (existing !== undefined && 'cancelled' in existing) throw notFound();
  const fields: OverrideFields = { ...(existing?.fields ?? {}) };
  for (const f of OVERRIDE_FIELDS) {
    const v = body[f];
    if (v !== undefined) fields[f] = v;
  }
  const startF = allDay ? 'startDate' : 'startLocal';
  const endF = allDay ? 'endDate' : 'endLocal';
  if (fields.title === row.title) delete fields.title;
  if (fields.description === row.description) delete fields.description;
  if (fields[startF] === key) delete fields[startF];
  const origEnd = originalEnd(series, key);
  if (fields[startF] === undefined && fields[endF] === origEnd) delete fields[endF];
  // the effective start and end, in the key's form (string order is time order)
  const start = fields[startF] ?? key;
  let end = fields[endF];
  if (end === undefined) {
    const span = Date.parse(fieldMs(origEnd)) - Date.parse(fieldMs(key));
    end = new Date(Date.parse(fieldMs(start)) + span).toISOString().slice(0, allDay ? 10 : 16);
  }
  if (end < start) throw invalidRequest();
  const next: Exceptions = { ...current };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = { fields };
  return writeExceptions(trx, row, body.baseVersion, current, next, toApi);
}

/** A key-form value as a UTC ISO string for arithmetic (floating time). */
const fieldMs = (v: string): string => (v.length === 10 ? `${v}T00:00:00Z` : `${v}:00Z`);

/**
 * `DELETE /api/events/:id/occurrences/:key` with scope `this`: sets `{ cancelled: true }` for the key
 * (an override of it is replaced). Already cancelled: the event unchanged.
 */
export async function cancelOccurrence(
  trx: Transaction<DB>,
  id: string,
  key: string,
  baseVersion: number,
  toApi: (r: EventRow) => unknown,
): Promise<EventRow> {
  const { row, current } = await loadForOccurrence(trx, id, key, baseVersion);
  const next: Exceptions = { ...current, [key]: { cancelled: true } };
  return writeExceptions(trx, row, baseVersion, current, next, toApi);
}
