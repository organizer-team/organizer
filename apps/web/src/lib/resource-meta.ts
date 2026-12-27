import type { TaskListLink, TypedItem } from '@organizer/shared';
import { describeRule } from './repeat.ts';
import { addedAgo, BY_WINDOW_MS, shortDate, shortDateTime } from './inbox-meta.ts';
import { formatDate, todayLocal } from './dates.ts';

// The meta line of a Resources row (WResources.dc.html): "Document · edited 3 Dec",
// "Document · Anna · 1 h ago", "Routine · weekly · next due today", "Routine · monthly · next Sat 26 Dec",
// "Task · no due date", "Task · due Mon 22 Dec", "Event · Thu 7 Jan, 09:00".

/** `2026-12-03T…` → "3 Dec" (device locale and zone). */
function dayMonth(instant: string, now = new Date()): string {
  return formatDate(todayLocal(new Date(instant)), now);
}

/**
 * The meta line plus "· linked to Home" (WResources.dc.html) when the entry carries its direct links
 * to projects and areas (`links`, sent by the Resources list).
 */
export function resourceMeta(
  item: TypedItem & { links?: TaskListLink[] },
  opts: { meId?: string; names: ReadonlyMap<string, string>; now?: Date },
): string {
  const base = baseMeta(item, opts);
  const links = item.links ?? [];
  return links.length > 0 ? `${base} · linked to ${links.map((l) => l.title).join(', ')}` : base;
}

function baseMeta(
  item: TypedItem,
  opts: { meId?: string; names: ReadonlyMap<string, string>; now?: Date },
): string {
  const now = opts.now ?? new Date();
  if (item.type === 'document') {
    const recent = now.getTime() - new Date(item.updatedAt).getTime() < BY_WINDOW_MS;
    const who =
      item.updatedBy === null
        ? undefined
        : item.updatedBy === opts.meId
          ? 'you'
          : opts.names.get(item.updatedBy);
    if (recent && who) return `Document · ${who} · ${addedAgo(item.updatedAt, now)}`;
    return `Document · edited ${dayMonth(item.updatedAt, now)}`;
  }
  if (item.type === 'event')
    return `Event · ${item.allDay && item.startDate ? shortDate(item.startDate) : shortDateTime(item.startsAt)}`;
  if (item.repeatRule) {
    const rule = describeRule(item.repeatRule).toLowerCase();
    const due = item.dueDate;
    const next =
      due === null
        ? 'no next date'
        : due === todayLocal(now)
          ? 'next due today'
          : `next ${shortDate(due)}`;
    return `Routine · ${rule} · ${next}`;
  }
  if (item.done) return 'Task · done';
  return item.dueDate ? `Task · due ${shortDate(item.dueDate)}` : 'Task · no due date';
}
