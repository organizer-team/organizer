import {
  firstLineOf,
  MAX_CARRIED_TEXT,
  textToBlocks,
  textToPlainText,
  type KindChangeWarning,
  type SwitchableKind,
} from '@organizer/shared';

/**
 * Field carry-over of a type change (capture-classify.md 6, ADR-038): applied only the first time an id
 * becomes a kind (no row of that kind yet), into the new row's empty fields; on later changes the
 * dormant row's values are used instead, and in both cases the request's `fields` override them (the
 * caller, `content/kind-change.ts`). Values are in database column names; `carried` lists the API
 * fields of the new kind that received a value from the old kind.
 */

/** What the old kind offers: its title, its text, a task's due date, an event's start date. */
export interface CarrySource {
  kind: SwitchableKind;
  title: string;
  /** inbox `text`, document `plain_text`, task / event `description` */
  text: string;
  /** a task's due date (`YYYY-MM-DD`) */
  dueDate: string | null;
  /** an event's start as a local date (all-day: `start_date`; timed: the date of `start_local`) */
  startDate: string | null;
}

/** The carry source of an item row of `kind` (a row as the API reads it, or a revision snapshot). */
export function carrySource(kind: SwitchableKind, row: Record<string, unknown>): CarrySource {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const text =
    kind === 'inbox'
      ? str(row.text)
      : kind === 'document'
        ? str(row.plain_text)
        : str(row.description);
  let startDate: string | null = null;
  if (kind === 'event') {
    startDate =
      row.all_day === true
        ? str(row.start_date) || null
        : str(String(row.start_local ?? '')).slice(0, 10) || null;
  }
  return {
    kind,
    title: str(row.title),
    text,
    dueDate: kind === 'task' ? str(row.due_date) || null : null,
    startDate,
  };
}

/**
 * Cuts `text` to at most `max` code points (ADR-038c), at the last line break within the limit when
 * there is one (the break itself dropped), else exactly at the limit.
 */
export function truncateText(
  text: string,
  max = MAX_CARRIED_TEXT,
): { text: string; truncated: boolean } {
  const points = Array.from(text);
  if (points.length <= max) return { text, truncated: false };
  const head = points.slice(0, max).join('');
  const nl = head.lastIndexOf('\n');
  return { text: nl > 0 ? head.slice(0, nl).replace(/\r$/, '') : head, truncated: true };
}

/**
 * The title of a task or event made by a type change (ADR-038a): the title, else the first non-blank
 * line of the text (≤ 200), else "Untitled". `fromText` tells whether the text gave it.
 */
export function requiredTitle(title: string, text: string): { title: string; fromText: boolean } {
  const t = title.trim();
  if (t !== '') return { title: t, fromText: false };
  const line = firstLineOf(text);
  return line !== '' ? { title: line, fromText: true } : { title: 'Untitled', fromText: false };
}

export interface CarryResult {
  values: Record<string, unknown>;
  carried: string[];
  warnings: KindChangeWarning[];
}

/**
 * The first row of kind `to` from `src` (the table of section 6). Not carried: times, repeat rules,
 * exceptions, assignee, status, location. `today` (the client's date): an event without a date source is
 * all-day on it (ADR-038b), stored with the zone `UTC` (all-day dates are the same for every viewer).
 * A document title may stay empty (documents allow it); a task's and an event's never (ADR-038a).
 */
export function carryOver(src: CarrySource, to: SwitchableKind, today: string): CarryResult {
  const values: Record<string, unknown> = {};
  const carried: string[] = [];
  const warnings: KindChangeWarning[] = [];
  const title = src.title.trim();
  const cut = (text: string) => {
    const r = truncateText(text);
    if (r.truncated) warnings.push('description_truncated');
    return r.text;
  };

  if (to === 'inbox') {
    values.title = title;
    if (title !== '') carried.push('title');
    values.text = cut(src.text);
    if (src.text !== '') carried.push('text');
  } else if (to === 'document') {
    // a document's title may be empty; the first line of the text fills it (ADR-038a)
    const line = title === '' ? firstLineOf(src.text) : '';
    values.title = title !== '' ? title : line;
    if (values.title !== '') carried.push('title');
    values.content = textToBlocks(src.text);
    values.plain_text = textToPlainText(src.text);
    if (src.text !== '') carried.push('content');
  } else {
    const t = requiredTitle(title, src.text);
    values.title = t.title;
    if (title !== '' || t.fromText) carried.push('title');
    values.description = cut(src.text);
    if (src.text !== '') carried.push('description');
    if (to === 'task') {
      if (src.startDate !== null) {
        values.due_date = src.startDate;
        carried.push('dueDate');
      }
    } else {
      const date = src.dueDate ?? today;
      values.all_day = true;
      values.start_date = date;
      values.end_date = date;
      values.start_local = null;
      values.end_local = null;
      values.timezone = 'UTC';
      if (src.dueDate !== null) carried.push('startDate', 'endDate');
    }
  }
  return { values, carried, warnings };
}
