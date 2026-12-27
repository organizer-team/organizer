import type { LinkedItem } from '@organizer/shared';
import { daysFromToday, formatDate, todayLocal, weekdayShort } from './dates.ts';
import { addedAgo, shortDate } from './inbox-meta.ts';
import { describeRule } from './repeat.ts';

// Row parts of the project and area pages (Project.dc.html, WArea.dc.html), from the link list's
// per-kind fields (optional: an older server sends none, then the part is left empty).

const HOUR = 3_600_000;

export interface TaskMeta {
  text: string;
  overdue: boolean;
}

/**
 * A linked task's date part. Project page: "Overdue · 18 Dec", "Today", "Tue 23 Dec", "" (no date),
 * "Done". Area page (`withRule`): also the routine's rule ("Today · weekly", "Sat 26 Dec · monthly")
 * and "No due date".
 */
export function linkedTaskMeta(
  item: LinkedItem,
  opts: { withRule?: boolean; now?: Date } = {},
): TaskMeta {
  const now = opts.now ?? new Date();
  if (item.status === 'done') return { text: 'Done', overdue: false };
  const due = item.dueDate ?? null;
  const overdue = due !== null && due < todayLocal(now);
  const date =
    due === null
      ? opts.withRule && item.dueDate !== undefined
        ? 'No due date'
        : ''
      : overdue
        ? `Overdue · ${formatDate(due, now)}`
        : due === todayLocal(now)
          ? 'Today'
          : shortDate(due);
  const rule = opts.withRule && item.repeatRule ? describeRule(item.repeatRule).toLowerCase() : '';
  return { text: [date, rule].filter(Boolean).join(' · '), overdue };
}

/** A linked document's "Edited 1 h ago", "Edited Mon" (this week), "Edited 3 Dec"; '' without data. */
export function linkedDocumentMeta(item: LinkedItem, now = new Date()): string {
  if (!item.updatedAt) return '';
  const at = new Date(item.updatedAt);
  if (now.getTime() - at.getTime() < 24 * HOUR) return `Edited ${addedAgo(item.updatedAt, now)}`;
  const day = todayLocal(at);
  const ago = -daysFromToday(day, now);
  return `Edited ${ago > 0 && ago < 7 ? weekdayShort(day) : formatDate(day, now)}`;
}

const hhmm = (d: Date) =>
  new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);

/** A linked event's date column ("Thu 7 Jan") and time ("09:00–10:00", "All day"); null without data. */
export function linkedEventMeta(item: LinkedItem): { date: string; time: string } | null {
  if (item.allDay && item.startDate) return { date: shortDate(item.startDate), time: 'All day' };
  if (!item.startsAt || !item.endsAt) return null;
  const start = new Date(item.startsAt);
  return {
    date: shortDate(todayLocal(start)),
    time: `${hhmm(start)}–${hhmm(new Date(item.endsAt))}`,
  };
}
