import { nb } from './format.ts';
import type { InboxItem } from '@organizer/shared';
import { formatTime24 } from './dates.ts';

// The meta line of an Inbox row (Main.dc.html): "Task · added 10 min ago by you",
// "Document · added 1 h ago by Anna", "Event · Thu 8 Jan, 15:30 · added yesterday",
// "Task · due Mon 22 Dec · added 2 days ago". Dates in the device locale and zone.

const kindWord = {
  task: 'Task',
  document: 'Document',
  event: 'Event',
  inbox: 'Inbox entry',
} as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Who added it is named only for recent items (under a day, as in the mockup). */
export const BY_WINDOW_MS = DAY;

const strip = (s: string) => s.replace(/\.$/, '');

/** A local calendar day number (for "yesterday" and "N days ago"). */
function dayNumber(d: Date): number {
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
}

/** "just now", "10 min ago", "1 h ago", "yesterday", "2 days ago". */
export function addedAgo(createdAt: string, now = new Date()): string {
  const at = new Date(createdAt);
  const diff = Math.max(0, now.getTime() - at.getTime());
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${nb(`${Math.floor(diff / MINUTE)} min`)} ago`;
  if (diff < DAY) return `${nb(`${Math.floor(diff / HOUR)} h`)} ago`;
  const days = Math.max(1, dayNumber(now) - dayNumber(at));
  return days === 1 ? 'yesterday' : `${nb(`${days} days`)} ago`;
}

function parts(value: Date, timeZone?: string) {
  const p = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(value);
  const get = (t: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === t)?.value ?? '';
  return nb(`${strip(get('weekday'))} ${get('day')} ${strip(get('month'))}`);
}

/** `2026-12-22` → "Tue 22 Dec" (device locale; the date as written, no zone shift). */
export function shortDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return parts(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)), 'UTC');
}

/** An instant → "Thu 8 Jan, 15:30" in the device zone. */
export function shortDateTime(instant: string): string {
  const at = new Date(instant);
  return nb(`${parts(at)}, ${formatTime24(at)}`);
}

/**
 * The whole meta line. `meId` and `names` (user id → shown name, members and former members)
 * name the creator: "by you" for me, else the name; unknown creators are not named.
 */
export function inboxMeta(
  item: InboxItem,
  opts: { meId?: string; names: ReadonlyMap<string, string>; now?: Date },
): string {
  const now = opts.now ?? new Date();
  const out: string[] = [kindWord[item.type]];
  if (item.type === 'task' && item.dueDate) out.push(`due ${shortDate(item.dueDate)}`);
  if (item.type === 'event')
    out.push(
      item.allDay && item.startDate ? shortDate(item.startDate) : shortDateTime(item.startsAt),
    );
  let added = `added ${addedAgo(item.createdAt, now)}`;
  const recent = now.getTime() - new Date(item.createdAt).getTime() < BY_WINDOW_MS;
  if (recent && item.createdBy) {
    const who = item.createdBy === opts.meId ? 'you' : opts.names.get(item.createdBy);
    if (who) added += ` by ${who}`;
  }
  out.push(added);
  return out.join(' · ');
}
