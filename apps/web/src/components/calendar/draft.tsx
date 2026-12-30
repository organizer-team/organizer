import type { Occurrence } from '@organizer/shared';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { EventTimes } from '../../api/events.ts';
import { deviceTimeZone } from '../../lib/dates.ts';
import { addDays, toInstant } from '../../lib/time.ts';

// The Calendar's live draft (2026-12-30, decision 2): an open event panel publishes the times of its
// form (a new event's draft, an existing event's shown times) and the Calendar draws them: the draft
// frame of a new event, or the event's block moved and resized live. Built on the panel's form
// state (`EventTimes`), so any field that changes those times drives the frame. The panel's
// docked layout (decision 3) is a second context: from 1024 px the Calendar docks its event panel.

/** The panel's draft: `eventId` 'new' for a create, else the event (and the occurrence key shown). */
export interface PanelDraft {
  eventId: string;
  /** The occurrence key of a recurring event's panel (null: a single event). */
  occurrenceKey?: string | null;
  /**
   * The times to draw; absent for an existing event whose panel changes nothing right now (its
   * block then shows the calendar's own data, so a drag or a refetch is never overridden).
   */
  times?: EventTimes;
}

/** The synthetic occurrence id of a new event's draft frame. */
export const DRAFT_EVENT_ID = 'draft';

const DraftValue = createContext<PanelDraft | null>(null);
const DraftSetter = createContext<((d: PanelDraft | null) => void) | null>(null);
const Docked = createContext(false);

/** Calendar: holds the open panel's draft and tells the event panel whether it is docked. */
export function CalendarDraftProvider({
  docked,
  children,
}: {
  docked: boolean;
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<PanelDraft | null>(null);
  return (
    <DraftSetter.Provider value={setDraft}>
      <DraftValue.Provider value={draft}>
        <Docked.Provider value={docked}>{children}</Docked.Provider>
      </DraftValue.Provider>
    </DraftSetter.Provider>
  );
}

/** The open panel's draft (null: no panel, or not under a Calendar). */
export function usePanelDraft(): PanelDraft | null {
  return useContext(DraftValue);
}

/** Whether the event panel is docked on the right (Calendar, ≥ 1024 px). */
export function usePanelDocked(): boolean {
  return useContext(Docked);
}

const validTimes = (t: EventTimes) => (t.allDay ? t.endDate >= t.startDate : t.end >= t.start);

/**
 * The event panel publishes its form's times while it is mounted (nothing outside a Calendar).
 * Invalid times (the end before the start) keep the last valid frame; unmounting removes it.
 */
export function usePublishDraft(draft: PanelDraft | null) {
  const set = useContext(DraftSetter);
  const invalid = !!draft?.times && !validTimes(draft.times);
  const sig = draft ? (invalid ? 'invalid' : JSON.stringify(draft)) : 'none';
  useEffect(() => {
    if (!set || invalid) return;
    set(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set, sig]);
  useEffect(() => () => set?.(null), [set]);
}

/** The occurrence fields of panel times (timed: device-local wall clock). */
export function occurrenceFields(
  t: EventTimes,
): Pick<Occurrence, 'allDay' | 'startsAt' | 'endsAt'> & { startDate?: string; endDate?: string } {
  if (t.allDay)
    return {
      allDay: true,
      startDate: t.startDate,
      endDate: t.endDate,
      startsAt: `${t.startDate}T00:00:00.000Z`,
      endsAt: `${addDays(t.endDate, 1)}T00:00:00.000Z`,
    };
  const zone = deviceTimeZone();
  return {
    allDay: false,
    startsAt: toInstant(t.start, zone).toISOString(),
    endsAt: toInstant(t.end, zone).toISOString(),
  };
}

/**
 * The events the Calendar draws with the panel's draft applied: the shown event moved to the
 * panel's times (a preview; saving is the panel's), a new event's draft added as a synthetic
 * occurrence (`DRAFT_EVENT_ID`).
 */
export function withPanelDraft(events: Occurrence[], draft: PanelDraft | null): Occurrence[] {
  if (!draft?.times) return events;
  const fields = occurrenceFields(draft.times);
  if (draft.eventId === 'new')
    return [
      ...events,
      {
        eventId: DRAFT_EVENT_ID,
        key: DRAFT_EVENT_ID,
        title: 'New event',
        timezone: deviceTimeZone(),
        recurring: false,
        modified: false,
        location: null,
        home: 'calendar',
        ...fields,
      },
    ];
  return events.map((o) =>
    o.eventId === draft.eventId && (!draft.occurrenceKey || o.key === draft.occurrenceKey)
      ? { ...o, ...fields }
      : o,
  );
}
