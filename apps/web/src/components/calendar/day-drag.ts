import type { Occurrence } from '@organizer/shared';
import type { MoveTarget } from '../../api/events.ts';
import { addDays, toLocal } from '../../lib/time.ts';
import { DRAFT_EVENT_ID, occurrenceFields } from './draft.tsx';

// Moves by whole days (the All day row, Month; 2026-12-30): pure helpers shared by the drag preview
// and the commit, so what is drawn while dragging is what is saved.

/** A day gesture: a create over a range, a move, or a resize of a bar's start or end. */
export type DayDragKind = 'create' | 'move' | 'start' | 'end';

export interface DayDrag {
  kind: DayDragKind;
  /** The dragged occurrence (move and resize) and its id (`eventId|key`). */
  occurrence?: Occurrence;
  id?: string;
  /** Day indexes (into the view's days) at the press and now. */
  origin: number;
  current: number;
  x: number;
  y: number;
  moved: boolean;
  /** A touch drag (after a long-press). */
  touch?: boolean;
}

/** The occurrence's current times (timed: device-local wall clock). */
export function targetOf(o: Occurrence): MoveTarget {
  if (o.allDay) {
    const startDate = o.startDate ?? o.startsAt.slice(0, 10);
    return { allDay: true, startDate, endDate: o.endDate ?? startDate };
  }
  return { allDay: false, start: toLocal(o.startsAt), end: toLocal(o.endsAt) };
}

const shiftLocal = (l: string, days: number) => `${addDays(l.slice(0, 10), days)}${l.slice(10)}`;

/** Moved by whole days: all-day dates keep their length, a timed occurrence keeps its times. */
export function shiftTarget(t: MoveTarget, days: number): MoveTarget {
  if (t.allDay)
    return {
      allDay: true,
      startDate: addDays(t.startDate, days),
      endDate: addDays(t.endDate, days),
    };
  return { allDay: false, start: shiftLocal(t.start, days), end: shiftLocal(t.end, days) };
}

/** An all-day bar's start or end moved by whole days (never past the other end). */
export function resizeTarget(t: MoveTarget, edge: 'start' | 'end', days: number): MoveTarget {
  if (!t.allDay) return t;
  if (edge === 'start') {
    const startDate = addDays(t.startDate, days);
    return { ...t, startDate: startDate > t.endDate ? t.endDate : startDate };
  }
  const endDate = addDays(t.endDate, days);
  return { ...t, endDate: endDate < t.startDate ? t.startDate : endDate };
}

const sameTarget = (a: MoveTarget, b: MoveTarget) =>
  a.allDay && b.allDay
    ? a.startDate === b.startDate && a.endDate === b.endDate
    : !a.allDay && !b.allDay && a.start === b.start && a.end === b.end;

/** The target of a finished move or resize gesture; null when nothing changes (the same day). */
export function dragTarget(d: DayDrag): { from: MoveTarget; to: MoveTarget } | null {
  if (!d.occurrence || d.kind === 'create') return null;
  const delta = d.current - d.origin;
  if (delta === 0) return null;
  const from = targetOf(d.occurrence);
  const to = d.kind === 'move' ? shiftTarget(from, delta) : resizeTarget(from, d.kind, delta);
  return sameTarget(from, to) ? null : { from, to };
}

/** The occurrence drawn at `t`. */
export function occurrenceAt(o: Occurrence, t: MoveTarget): Occurrence {
  return t.allDay
    ? { ...o, ...occurrenceFields({ allDay: true, startDate: t.startDate, endDate: t.endDate }) }
    : { ...o, ...occurrenceFields({ allDay: false, start: t.start, end: t.end }) };
}

/**
 * The events drawn while a day gesture runs: the dragged occurrence at its new days; a create's
 * range as the all-day draft (the panel's own draft is left out meanwhile).
 */
export function applyDayDrag(
  events: Occurrence[],
  d: DayDrag | null,
  days: string[],
): Occurrence[] {
  if (!d) return events;
  if (d.kind === 'create') {
    const a = days[Math.min(d.origin, d.current)];
    const b = days[Math.max(d.origin, d.current)];
    if (!a || !b) return events;
    const rest = events.filter((o) => o.eventId !== DRAFT_EVENT_ID);
    return [
      ...rest,
      {
        eventId: DRAFT_EVENT_ID,
        key: DRAFT_EVENT_ID,
        title: 'New event',
        timezone: 'UTC',
        recurring: false,
        modified: false,
        location: null,
        home: 'calendar',
        ...occurrenceFields({ allDay: true, startDate: a, endDate: b }),
      },
    ];
  }
  const t = d.moved ? dragTarget(d) : null;
  if (!t || !d.occurrence) return events;
  const o = d.occurrence;
  return events.map((e) =>
    e.eventId === o.eventId && e.key === o.key ? occurrenceAt(e, t.to) : e,
  );
}
