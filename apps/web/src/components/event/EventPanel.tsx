import { ItemHistory } from '../item/ItemHistory.tsx';
import { useItemMenu } from '../item/ItemMenu.tsx';
import { CalendarEvent } from '@organizer/shared';
import { StaleKindRedirect } from '../item/KindSwitch.tsx';
import { useQueryClient } from '@tanstack/react-query';
import { Clock, Repeat } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useBlocker, useLocation } from 'react-router';
import { documentPath } from '../../api/documents.ts';
import { useDocumentTitle } from '../../lib/document-title.ts';
import {
  useEventTimeLog,
  useLinkEventTimeLog,
  useSpaceTasks,
  useUnlinkEventTimeLog,
} from '../../api/time-logs.ts';
import { formatDuration as formatTimeLogDuration } from '../../lib/time-log-calc.ts';
import { useApi } from '../../api/context.tsx';
import {
  NEW_EVENT,
  deleteOccurrence,
  firstOccurrenceKey,
  occurrenceDeviceTimes,
  patchOccurrence,
  moveOccurrences,
  placeOccurrence,
  refreshEvent,
  undoEventChange,
  scopedTimeFields,
  useCreateEvent,
  useEvent,
  useEventLinks,
  type EventTimes,
  type OccurrenceScope,
} from '../../api/events.ts';
import { entityKey } from '../../api/keys.ts';
import { conflictOf } from '../../api/para.ts';
import { isNotFound, type Owner } from '../../api/task.ts';
import { deviceTimeZone, formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import { markPending } from '../../lib/optimistic.ts';
import { describeRule } from '../../lib/repeat.ts';
import { RuleShiftRefused, shiftRule } from '../../lib/rule-shift.ts';
import { useCanEdit } from '../../lib/role.ts';
import {
  addDays,
  addMinutes,
  convertLocal,
  daysBetween,
  formatTime,
  minutesBetween,
  nextHourRange,
} from '../../lib/time.ts';
import { DAY_PRESETS, MINUTE_PRESETS, formatDays, formatDuration } from '../../lib/duration.ts';
import { Select } from '../ui/select.tsx';
import { nb } from '../../lib/format.ts';
import { showToast, showUpdateFailed } from '../../lib/toast.ts';
import { useUserName } from '../ContainerDialogs.tsx';
import { LinkEditor } from '../task/LinkEditor.tsx';
import { RepeatEditor } from '../task/RepeatEditor.tsx';
import {
  ChangedHint,
  DescriptionField,
  NotSaved,
  useDiscardGuard,
  formatStamp,
  LinkChips,
  Row,
  TaskActions,
  TitleField,
  Unavailable,
} from '../task/TaskPanel.tsx';
import { Button } from '../ui/button.tsx';
import { Checkbox, FieldButton, TextInput, TimeInput, TitleArea } from '../ui/field.tsx';
import { DatePicker } from '../ui/date-picker.tsx';
import { ConfirmDialog } from '../ui/confirm.tsx';
import { AnchoredPopover } from '../ui/popover.tsx';
import { Sheet } from '../ui/sheet.tsx';
import { RecurringScopeDialog } from './RecurringScopeDialog.tsx';
import { usePanelDocked, usePublishDraft, type PanelDraft } from '../calendar/draft.tsx';

/** 15-minute quick-pick options (`00:00` … `23:45`) for the time inputs' datalist. */
const TIME_QUICK_PICKS = Array.from({ length: 96 }, (_, i) => {
  const h = String(Math.floor(i / 4)).padStart(2, '0');
  const m = String((i % 4) * 15).padStart(2, '0');
  return `${h}:${m}`;
});

/** Publishes the panel's times to the Calendar's draft frame (nothing elsewhere). */
function PublishDraft({ draft }: { draft: PanelDraft }) {
  usePublishDraft(draft);
  return null;
}

/** The sheet's view: the fields, the repeat or link editor, or the history. */
type EventSub = 'main' | 'repeat' | 'links' | 'history';

// The event card (plan section 5, step 5; EV-01…EV-11, LU-01…LU-06): the same panel pattern as the
// task card. Every field saves on its own (one PATCH with `baseVersion` each). A recurring event asks
// "Only this event / This and following / All events" before each change and before Delete (EV-06,
// the occurrence routes); the panel shows the occurrence it was opened from (else the first one).

/** The times a new event opens with (Calendar drag or tap): device-local. */
export type EventPrefill = EventTimes;

type Patch = Partial<
  Pick<
    CalendarEvent,
    | 'title'
    | 'description'
    | 'location'
    | 'rrule'
    | 'allDay'
    | 'startLocal'
    | 'endLocal'
    | 'startDate'
    | 'endDate'
  >
>;

/** One PATCH after another; a 409 shows the fresh event and "Updated by <name> — …". */
function useEventSaver(spaceId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const nameOf = useUserName(spaceId);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const own = useRef<Record<string, number>>({});
  const key = entityKey('event', id);

  const save = (fields: Patch, baseVersion?: number): Promise<CalendarEvent | null> => {
    const job = async () => {
      const current = qc.getQueryData<CalendarEvent>(key);
      const names = Object.keys(fields);
      const base =
        baseVersion === undefined
          ? current?.version
          : Math.max(baseVersion, ...names.map((f) => own.current[f] ?? 0));
      const unmark = markPending('event', id);
      try {
        const e = await api.request('PATCH', `/api/events/${id}`, {
          body: { baseVersion: base, ...fields },
          schema: CalendarEvent,
        });
        for (const f of names) own.current[f] = e.version;
        qc.setQueryData(key, e);
        void refreshEvent(qc, spaceId, '');
        return e;
      } catch (err) {
        const c = conflictOf(err, CalendarEvent);
        if (c) {
          qc.setQueryData(key, c.current);
          showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
            tone: 'error',
          });
        } else showUpdateFailed();
        void qc.invalidateQueries({ queryKey: key, exact: true });
        return null;
      } finally {
        unmark();
      }
    };
    const p = chain.current.then(job, job);
    chain.current = p.catch(() => undefined);
    return p;
  };

  /**
   * A change of a recurring event with its scope (`PATCH …/occurrences/:key`). "Only this event" and
   * "All events" show "Event changed" with Undo (the previous version restored); "This and
   * following" splits the series and has no Undo.
   */
  const saveScoped = (
    scope: OccurrenceScope,
    occurrence: string,
    fields: Record<string, unknown>,
    baseVersion?: number,
    /** No "Event changed" toast (the panel's time changes show their own). */
    quiet = false,
  ): Promise<CalendarEvent | null> => {
    const job = async () => {
      const current = qc.getQueryData<CalendarEvent>(key);
      if (!current) return null;
      const unmark = markPending('event', id);
      try {
        const names = Object.keys(fields);
        // like `save`: never below the version this panel's own last write of these fields made
        const base =
          baseVersion === undefined
            ? current.version
            : Math.max(baseVersion, ...names.map((f) => own.current[f] ?? 0));
        const r = await patchOccurrence(api, current, occurrence, scope, fields, base);
        for (const f of names) own.current[f] = r.event.version;
        qc.setQueryData(key, r.event);
        void refreshEvent(qc, spaceId, '');
        // the version the server changed (it may be newer than the cached one): every scoped write
        // adds exactly one version, so Undo never reverts someone else's change
        const before = r.event.version - 1;
        if (!quiet)
          showToast(
            'Event changed',
            scope === 'following'
              ? {}
              : {
                  action: {
                    label: 'Undo',
                    onClick: () => {
                      void undoEventChange(api, id, before, r.event.version, nameOf)
                        .then((e) => {
                          if (e) qc.setQueryData(key, e);
                        })
                        .finally(() => void refreshEvent(qc, spaceId, id));
                    },
                  },
                },
          );
        return r.event;
      } catch (err) {
        const c = conflictOf(err, CalendarEvent);
        if (c) {
          qc.setQueryData(key, c.current);
          showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
            tone: 'error',
          });
        } else showUpdateFailed();
        void qc.invalidateQueries({ queryKey: key, exact: true });
        return null;
      } finally {
        unmark();
      }
    };
    const p = chain.current.then(job, job);
    chain.current = p.catch(() => undefined);
    return p;
  };
  return { save, saveScoped };
}

/** The open scope question of a recurring event: resolves with the choice, or null (Cancel). */
interface ScopeQuestion {
  mode: 'change' | 'delete';
  allowThis: boolean;
  resolve: (scope: OccurrenceScope | null) => void;
}

export interface EventPanelProps {
  spaceId: string;
  eventId: string;
  /** Project or area page: an event created from an empty panel is linked to it. */
  owner?: Owner;
  /** Opened from the Inbox: a new event stays there (`home: 'inbox'`); else it goes to Calendar. */
  home?: 'inbox';
  /** A new event's times (default: the next full hour, one hour long). */
  prefill?: EventPrefill;
  /** A new event's title typed elsewhere (the Inbox capture with type Event). */
  initialTitle?: string;
  /** The occurrence the panel was opened from (Calendar, Agenda); default the first one. */
  occurrenceKey?: string;
  onClose: () => void;
  onCreated?: (id: string) => void;
  onRemoved?: () => void;
  /** The Inbox panel's type tabs, above the fields (capture-classify PR 12). */
  inboxTop?: ReactNode;
  /** The Inbox panel's Ready footer. */
  inboxFooter?: ReactNode;
}

/** The event card: the same overlay sheet as the task card (full width below 768 px); Esc closes. */
export function EventPanel(props: EventPanelProps) {
  const { eventId, onClose, onRemoved } = props;
  const titleEventQ = useEvent(eventId === NEW_EVENT ? '' : eventId);
  useDocumentTitle(
    eventId === NEW_EVENT
      ? 'New event'
      : titleEventQ.data
        ? titleEventQ.data.title.trim() || 'Untitled'
        : undefined,
    { level: 'panel' },
  );
  const ref = useRef<HTMLElement>(null);
  // Calendar from 1024 px: docked on the right, the calendar stays usable (2026-12-30)
  const docked = usePanelDocked();
  const [closing, setClosing] = useState(false);
  const pendingFinish = useRef<(() => void) | null>(null);
  const finishClose = (fn: () => void) => {
    if (!docked) {
      fn();
      return;
    }
    if (pendingFinish.current) return;
    pendingFinish.current = fn;
    setClosing(true);
  };
  useEffect(() => {
    if (!closing) return;
    const finish = pendingFinish.current;
    if (!finish) return;
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      pendingFinish.current = null;
      finish();
    };
    const anims = ref.current?.getAnimations?.() ?? [];
    if (anims.length === 0) {
      run();
      return;
    }
    void Promise.allSettled(anims.map((a) => a.finished)).then(run);
    const fallback = window.setTimeout(run, 250);
    return () => window.clearTimeout(fallback);
  }, [closing]);
  const animatedClose = () => finishClose(onClose);
  const animatedRemoved = onRemoved ? () => finishClose(onRemoved) : undefined;
  const { requestClose: guardedClose, dialog } = useDiscardGuard(ref, animatedClose);
  /** A new event's close: saves its typed title first (set by `NewEventBody`). */
  const newClose = useRef<(() => void) | null>(null);
  /** An existing event's close: a recurring event's unsaved time change asks its scope first. */
  const closeGuardRef = useRef<((close: () => void) => boolean) | null>(null);
  const requestClose = () => {
    if (eventId === NEW_EVENT && newClose.current) newClose.current();
    else if (closeGuardRef.current?.(guardedClose)) return;
    else guardedClose();
  };
  const [view, setView] = useState<{ id: string; sub: EventSub }>({
    id: eventId,
    sub: 'main',
  });
  const sub = view.id === eventId ? view.sub : 'main';
  const setSub = (s: EventSub) => setView({ id: eventId, sub: s });

  useEffect(() => {
    if (eventId !== NEW_EVENT) ref.current?.focus();
  }, [eventId]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, escapeIsOurs: boolean) => {
    if (e.key !== 'Escape' || (e.defaultPrevented && !escapeIsOurs)) return;
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
    e.preventDefault();
    if (sub !== 'main') setSub('main');
    else requestClose();
  };

  const location = useLocation();
  const [menuSlot, setMenuSlot] = useState<HTMLDivElement | null>(null);

  return (
    <Sheet
      panelFields
      docked={docked}
      closing={closing}
      closeLabel="Close event"
      // about the filled panel's height (707 px at 1440 px), so loading does not make it jump
      minHeightClass="min-h-[min(640px,calc(100dvh-3rem))]"
      label="Event details"
      sheetRef={ref}
      onRequestClose={requestClose}
      onKeyDown={onKeyDown}
      top={props.inboxTop}
      footer={props.inboxFooter}
      header={
        <>
          <span className="flex-1">Event</span>
          {eventId !== NEW_EVENT && (
            <>
              <Button variant="secondary" size="sm" asChild>
                <Link
                  to={documentPath(props.spaceId, eventId)}
                  state={{ from: { path: location.pathname, label: 'Calendar' } }}
                >
                  Open
                </Link>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={sub === 'history'}
                onClick={() => setSub(sub === 'history' ? 'main' : 'history')}
              >
                History
              </Button>
              <div ref={setMenuSlot} className="contents" />
            </>
          )}
        </>
      }
    >
      {eventId === NEW_EVENT ? (
        // another Calendar drag or tap while the empty panel is open starts a fresh form
        <NewEventBody
          key={JSON.stringify(props.prefill ?? null)}
          {...props}
          onClose={animatedClose}
          closeRef={newClose}
        />
      ) : (
        <EventBody
          key={eventId}
          {...props}
          onClose={animatedClose}
          onRemoved={animatedRemoved}
          sub={sub}
          setSub={setSub}
          closeGuardRef={closeGuardRef}
          menuSlot={menuSlot}
        />
      )}
      {dialog}
    </Sheet>
  );
}

/** Times moved by whole days (timed: floating wall clock). */
function shiftByDays(t: EventTimes, days: number): EventTimes {
  if (days === 0) return t;
  return t.allDay
    ? { allDay: true, startDate: addDays(t.startDate, days), endDate: addDays(t.endDate, days) }
    : {
        allDay: false,
        start: addMinutes(t.start, days * 1440),
        end: addMinutes(t.end, days * 1440),
      };
}

const dayOf = (t: EventTimes) => (t.allDay ? t.startDate : t.start.slice(0, 10));
const endDayOf = (t: EventTimes) => (t.allDay ? t.endDate : t.end.slice(0, 10));

/** The Duration field: presets, the current length when it is none of them, and Custom…. */
function DurationField({
  times,
  readOnly,
  onMinutes,
  onDays,
}: {
  times: EventTimes;
  readOnly: boolean;
  onMinutes: (m: number) => void;
  onDays: (d: number) => void;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const allDay = times.allDay;
  const length = allDay
    ? daysBetween(times.startDate, times.endDate) + 1
    : minutesBetween(times.start, times.end);
  const presets: readonly number[] = allDay ? DAY_PRESETS : MINUTE_PRESETS;
  const label = allDay ? formatDays : formatDuration;
  const valid = allDay ? length >= 1 : length >= 0;
  const values = [...presets];
  // the current length is always an option (also 0 min: start = end), so the field never blanks
  if (valid && !values.includes(length)) values.push(length);
  values.sort((x, y) => x - y);
  const options = [
    ...values.map((v) => ({ value: String(v), label: label(v) })),
    { value: 'custom', label: 'Custom…' },
  ];
  const value = custom ? 'custom' : valid ? String(length) : '';
  const hours = allDay ? 0 : Math.floor(Math.max(0, length) / 60);
  const minutes = allDay ? 0 : Math.max(0, length) % 60;
  const whole = (v: string) => (/^\d{1,4}$/.test(v) ? Number(v) : null);
  return (
    <Row label="Duration" htmlFor={id}>
      <div className="flex flex-col gap-2">
        <Select
          id={id}
          value={value}
          placeholder="—"
          disabled={readOnly}
          options={options}
          onValueChange={(v) => {
            if (v === 'custom') return setCustom(true);
            setCustom(false);
            if (allDay) onDays(Number(v));
            else onMinutes(Number(v));
          }}
        />
        {custom && !readOnly && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {allDay ? (
              <label className="flex items-center gap-2">
                <TextInput
                  className="w-20"
                  type="number"
                  min={1}
                  aria-label="Days"
                  defaultValue={String(Math.max(1, length))}
                  onChange={(e) => {
                    const n = whole(e.target.value);
                    if (n !== null && n >= 1) onDays(n);
                  }}
                />
                days
              </label>
            ) : (
              <>
                <label className="flex items-center gap-2">
                  <TextInput
                    className="w-20"
                    type="number"
                    min={0}
                    aria-label="Hours"
                    defaultValue={String(hours)}
                    onChange={(e) => {
                      const n = whole(e.target.value);
                      // a zero length is not a duration: ignored (the field keeps the last one)
                      if (n !== null && n * 60 + minutes > 0) onMinutes(n * 60 + minutes);
                    }}
                  />
                  h
                </label>
                <label className="flex items-center gap-2">
                  <TextInput
                    className="w-20"
                    type="number"
                    min={0}
                    max={59}
                    aria-label="Minutes"
                    defaultValue={String(minutes)}
                    onChange={(e) => {
                      const n = whole(e.target.value);
                      if (n !== null && n < 60 && hours * 60 + n > 0) onMinutes(hours * 60 + n);
                    }}
                  />
                  min
                </label>
              </>
            )}
          </div>
        )}
      </div>
    </Row>
  );
}

/**
 * The editable times of a panel: timed (device-local) or all-day dates (2026-12-30, decisions 1–3).
 * "Same day" (ticked: the end date is hidden and equals the start date) replaces "Multi-day"; the
 * values hidden by All day or Same day are kept while the panel is open and come back when the box
 * is switched back (moved with the start date when it changed meanwhile); Duration sets the end.
 */
function TimeFields({
  times: given,
  readOnly,
  onChange,
  onFocusIn,
  onFocusOut,
  onEnter,
}: {
  times: EventTimes;
  readOnly: boolean;
  onChange: (t: EventTimes) => void;
  /** Focus entered the time fields (the panel keeps the version seen then). */
  onFocusIn?: () => void;
  /** Focus left the time fields for `next` (null: nowhere focusable). */
  onFocusOut?: (next: Element | null) => void;
  /** Enter pressed in a time input. */
  onEnter?: () => void;
}) {
  const id = useId();
  // while a time field has focus it shows its own value: a live update does not overwrite it
  const [local, setLocal] = useState<EventTimes | null>(null);
  const times = local ?? given;
  const startDate = dayOf(times);
  const endDate = endDayOf(times);
  const [same, setSame] = useState(endDate === startDate);
  const sameDay = same && endDate === startDate;
  /** Values hidden by All day and Same day (kept while the panel is open). */
  const kept = useRef<{ timed?: EventTimes; allDay?: EventTimes; span?: number }>({});
  const error = times.allDay ? times.endDate < times.startDate : times.end < times.start;

  const emit = (t: EventTimes) => {
    // an end on another day (a duration over midnight, a longer all-day span) unticks Same day
    if (endDayOf(t) !== dayOf(t)) setSame(false);
    if (local !== null) setLocal(t);
    onChange(t);
  };

  const setAllDay = (allDay: boolean) => {
    if (allDay === times.allDay) return;
    const back = allDay ? kept.current.allDay : kept.current.timed;
    if (allDay) kept.current.timed = times;
    else kept.current.allDay = times;
    if (back) {
      // the hidden values, moved with the start date if it changed meanwhile
      const t = shiftByDays(back, daysBetween(dayOf(back), startDate));
      if (endDayOf(t) === dayOf(t)) setSame(true);
      emit(t);
      return;
    }
    if (allDay) emit({ allDay: true, startDate, endDate: sameDay ? startDate : endDate });
    else
      emit({
        allDay: false,
        start: `${startDate}T09:00`,
        end: `${sameDay ? startDate : endDate}T10:00`,
      });
  };
  const setStart = (date: string, time?: string) => {
    if (times.allDay) {
      const span = Math.max(0, daysBetween(times.startDate, times.endDate));
      emit({ allDay: true, startDate: date, endDate: addDays(date, span) });
    } else {
      // the end keeps the duration
      const start = `${date}T${time ?? times.start.slice(11)}`;
      emit({
        allDay: false,
        start,
        end: addMinutes(start, minutesBetween(times.start, times.end)),
      });
    }
  };
  const setEnd = (date: string, time?: string) => {
    if (times.allDay) emit({ allDay: true, startDate: times.startDate, endDate: date });
    else
      emit({
        allDay: false,
        start: times.start,
        end: `${date}T${time ?? times.end.slice(11)}`,
      });
  };
  const setSameDay = (on: boolean) => {
    setSame(on);
    if (on) {
      if (endDate === startDate) return;
      kept.current.span = daysBetween(startDate, endDate);
      setEnd(startDate);
    } else if (kept.current.span !== undefined) {
      const span = kept.current.span;
      kept.current.span = undefined;
      setEnd(addDays(startDate, span));
    }
  };
  const dateBox = 'min-w-0 flex-[1_1_9rem]';
  const timeBox = 'w-[6.75rem] flex-none';
  const complete = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1000;
  const time = (v: string) => /^\d{2}:\d{2}$/.test(v);
  const showEnd = !times.allDay || !sameDay;

  return (
    <div
      className="flex flex-col gap-2"
      onFocus={() => {
        if (local === null) {
          setLocal(given);
          onFocusIn?.();
        }
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setLocal(null);
        onFocusOut?.(e.relatedTarget instanceof Element ? e.relatedTarget : null);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        const el = e.target as HTMLElement | null;
        if (!el || el.tagName !== 'INPUT') return;
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio'))
          return;
        onEnter?.();
      }}
    >
      {/* a date and a time share a row: the date takes the remaining width, the time its natural
          width (never cut); when they do not fit, the time wraps under the date (2026-12-29) */}
      <Row label="Starts" htmlFor={`${id}-sd`}>
        <div className="flex flex-wrap gap-2">
          <DatePicker
            id={`${id}-sd`}
            className={dateBox}
            aria-label="Start date"
            value={startDate}
            disabled={readOnly}
            clearable={false}
            onValueChange={(v) => complete(v) && setStart(v)}
          />
          {!times.allDay && (
            <TimeInput
              className={timeBox}
              aria-label="Start time"
              step={60}
              list={`${id}-times`}
              value={times.start.slice(11)}
              disabled={readOnly}
              onChange={(e) => time(e.target.value) && setStart(startDate, e.target.value)}
            />
          )}
        </div>
      </Row>
      {showEnd && (
        <Row label="Ends" htmlFor={`${id}-ed`}>
          <div className="flex flex-wrap gap-2">
            {!sameDay && (
              <DatePicker
                id={`${id}-ed`}
                className={dateBox}
                aria-label="End date"
                value={endDate}
                min={startDate}
                disabled={readOnly}
                clearable={false}
                onValueChange={(v) => complete(v) && setEnd(v)}
              />
            )}
            {/* a single-day event: the end time under the start time (the second track) */}
            {!times.allDay && sameDay && <span aria-hidden="true" className={dateBox} />}
            {!times.allDay && (
              <TimeInput
                id={sameDay ? `${id}-ed` : undefined}
                aria-label="End time"
                className={timeBox}
                data-field-track={sameDay ? '2' : undefined}
                step={60}
                list={`${id}-times`}
                value={times.end.slice(11)}
                disabled={readOnly}
                onChange={(e) => time(e.target.value) && setEnd(endDate, e.target.value)}
              />
            )}
          </div>
        </Row>
      )}
      {!times.allDay && (
        <datalist id={`${id}-times`}>
          {TIME_QUICK_PICKS.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      )}
      <DurationField
        times={times}
        readOnly={readOnly}
        onMinutes={(m) =>
          !times.allDay &&
          emit({ allDay: false, start: times.start, end: addMinutes(times.start, m) })
        }
        onDays={(d) =>
          times.allDay &&
          emit({
            allDay: true,
            startDate: times.startDate,
            endDate: addDays(times.startDate, d - 1),
          })
        }
      />
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox
            checked={times.allDay}
            disabled={readOnly}
            onChange={(e) => setAllDay(e.target.checked)}
          />
          All day
        </label>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={sameDay}
            disabled={readOnly}
            onChange={(e) => setSameDay(e.target.checked)}
          />
          Same day
        </label>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          The end is before the start.
        </p>
      )}
      {!times.allDay && <p className="text-xs text-muted">Times in {deviceTimeZone()}</p>}
    </div>
  );
}

/** How long the panel waits after the last time change before it saves the burst. */
export const TIME_BURST_MS = 1000;

const sameTimes = (a: EventTimes, b: EventTimes) => JSON.stringify(a) === JSON.stringify(b);

/** "Thu 31 Dec, 2:00 PM" (all-day: "Thu 31 Dec"): the start of moved times, for the toast. */
export function movedLabel(t: EventTimes): string {
  if (t.allDay) return formatWeekdayDate(t.startDate);
  return nb(`${formatWeekdayDate(t.start.slice(0, 10))}, ${formatTime(t.start)}`);
}

const valid = (t: EventTimes) => (t.allDay ? t.endDate >= t.startDate : t.end >= t.start);

export const TITLE_HINT = 'Enter a title to create the event.';
export const TITLE_REQUIRED = 'A title is required';

/**
 * A new event's title (2026-12-30, decision 5): borderless like the other panel fields (the focus
 * ring only on keyboard focus, `TitleArea`), one message under it: the hint, "Creating…", or "A
 * title is required" only after a save attempt (Enter) or after the field was typed in and left
 * empty; a plain open and blur shows nothing new.
 */
function NewEventTitle({
  busy,
  initialTitle,
  onDraft,
  onSave,
}: {
  busy: boolean;
  initialTitle?: string;
  onDraft: (text: string) => void;
  /** `failed`: the create was refused; `held`: not sent (invalid times, a create running). */
  onSave: (title: string) => Promise<'created' | 'failed' | 'held'>;
}) {
  const [text, setText] = useState(initialTitle ?? '');
  const [required, setRequired] = useState(false);
  const [failed, setFailed] = useState(false);
  const typed = useRef(false);
  const commit = (attempt: boolean) => {
    const t = text.trim();
    if (t === '') {
      if (attempt || typed.current) setRequired(true);
      return;
    }
    setRequired(false);
    setFailed(false);
    void onSave(t).then((r) => setFailed(r === 'failed'));
  };
  const message = busy
    ? { text: 'Creating…', alert: false }
    : required
      ? { text: TITLE_REQUIRED, alert: true }
      : failed
        ? { text: 'The event was not created. Press Enter to try again.', alert: true }
        : { text: TITLE_HINT, alert: false };
  const enter = useRef(false);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="task-title" className="sr-only">
        Title
      </label>
      <TitleArea
        variant="inline"
        id="task-title"
        value={text}
        readOnly={busy}
        maxLength={200}
        autoFocus
        placeholder="Event title"
        aria-invalid={required || undefined}
        aria-describedby="new-event-title-message"
        className="text-2xl leading-tight font-semibold"
        onValue={(v) => {
          typed.current = true;
          setText(v);
          onDraft(v);
          if (v.trim() !== '') setRequired(false);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          enter.current = true;
          e.currentTarget.blur();
        }}
        onBlur={() => {
          const attempt = enter.current;
          enter.current = false;
          commit(attempt);
        }}
      />
      <p
        id="new-event-title-message"
        role={message.alert ? 'alert' : undefined}
        className={message.alert ? 'text-xs text-danger' : 'text-sm text-muted'}
      >
        {message.text}
      </p>
    </div>
  );
}

export const DISCARD_NEW_EVENT = 'Discard new event?';

/**
 * Add → Event, Calendar drag or tap, the Inbox capture: an empty panel with the times; created on
 * the first title (Enter or blur). Closing with a typed title that was not saved yet (the Inbox
 * capture's carried title) creates the event first; when that is not possible (the times are
 * invalid, the create fails) it asks "Discard new event?" (Cancel keeps the panel open).
 */
function NewEventBody({
  spaceId,
  owner,
  home,
  prefill,
  initialTitle,
  onCreated,
  onClose,
  closeRef,
}: EventPanelProps & { closeRef: { current: (() => void) | null } }) {
  const create = useCreateEvent(spaceId);
  const [times, setTimes] = useState<EventTimes>(
    () => prefill ?? { allDay: false, ...nextHourRange() },
  );
  const [asking, setAsking] = useState(false);
  const alive = useRef(true);
  /** The title in the field, saved or not. */
  const draft = useRef(initialTitle ?? '');
  /** A create was started (Enter, blur or close): closing never starts a second one. */
  const started = useRef(false);
  /** The create started by Enter or blur: resolves true when it succeeded. */
  const inflight = useRef<Promise<boolean> | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const linkTo = { ...(owner ? { linkTo: [owner] } : {}), ...(home ? { home } : {}) };
  const close = () => {
    const title = draft.current.trim();
    // a click on Close or the overlay blurs the field first, which starts the create: wait for it
    if (inflight.current) {
      void inflight.current.then((ok) => {
        if (!alive.current) return;
        if (ok) onClose();
        else {
          started.current = true;
          setAsking(true);
        }
      });
      return;
    }
    if (started.current || title === '') return onClose();
    if (!valid(times)) {
      started.current = true;
      return setAsking(true);
    }
    started.current = true;
    create.mutate(
      { title, times, ...linkTo },
      {
        onSuccess: () => {
          if (alive.current) onClose();
        },
        // `started` stays set while the question is open (its focus change blurs the field)
        onError: () => {
          if (alive.current) setAsking(true);
        },
      },
    );
  };
  useEffect(() => {
    closeRef.current = close;
    return () => {
      closeRef.current = null;
    };
  });
  return (
    <div className="flex flex-col gap-3">
      <NewEventTitle
        busy={create.isPending}
        initialTitle={initialTitle}
        onDraft={(text) => (draft.current = text)}
        onSave={(title) => {
          // false keeps the typed title in the field: invalid times, a failed create, or a create
          // already started by the close
          // held: invalid times (their own error shows) or a create already started by the close
          if (!valid(times) || started.current) return Promise.resolve('held' as const);
          started.current = true;
          const run = create.mutateAsync({ title, times, ...linkTo }).then(
            (e) => {
              if (alive.current) onCreated?.(e.id);
              return true;
            },
            () => {
              started.current = false;
              return false;
            },
          );
          inflight.current = run;
          void run.finally(() => {
            if (inflight.current === run) inflight.current = null;
          });
          return run.then((ok) => (ok ? ('created' as const) : ('failed' as const)));
        }}
      />
      <TimeFields times={times} readOnly={create.isPending} onChange={setTimes} />
      <PublishDraft draft={{ eventId: 'new', times }} />
      <ConfirmDialog
        open={asking}
        title={DISCARD_NEW_EVENT}
        description="The event could not be created. If you close the panel now, its title is lost."
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          setAsking(false);
          onClose();
        }}
        onCancel={() => {
          started.current = false;
          setAsking(false);
        }}
      />
    </div>
  );
}

/** The event's times as the device shows them. */
export function timesOf(e: CalendarEvent, zone = deviceTimeZone()): EventTimes {
  if (e.allDay) return { allDay: true, startDate: e.startDate ?? '', endDate: e.endDate ?? '' };
  return {
    allDay: false,
    start: convertLocal(e.startLocal ?? '', e.timezone, zone),
    end: convertLocal(e.endLocal ?? '', e.timezone, zone),
  };
}

/**
 * The PATCH fields of new times (timed: in the event's zone). A repeating event whose start moves to
 * another day (same kind) gets its rule rewritten in the same body (`shiftRule`; throws
 * `RuleShiftRefused` when the rule cannot follow).
 */
export function timePatch(e: CalendarEvent, t: EventTimes, zone = deviceTimeZone()): Patch {
  let patch: Patch;
  if (t.allDay)
    patch = e.allDay
      ? { startDate: t.startDate, endDate: t.endDate }
      : { allDay: true, startDate: t.startDate, endDate: t.endDate };
  else {
    const fields = {
      startLocal: convertLocal(t.start, zone, e.timezone),
      endLocal: convertLocal(t.end, zone, e.timezone),
    };
    patch = e.allDay ? { allDay: false, ...fields } : fields;
  }
  if (e.rrule && e.allDay === t.allDay) {
    const from = (e.allDay ? e.startDate : e.startLocal)?.slice(0, 10) ?? '';
    const to = (t.allDay ? patch.startDate : patch.startLocal)?.slice(0, 10) ?? '';
    const rule = from && to ? shiftRule(e.rrule, from, to) : null;
    if (rule) patch = { ...patch, rrule: rule };
  }
  return patch;
}

/** Location: plain text, at most 200; saved on blur or Enter; Esc reverts. */
function LocationField({
  event,
  readOnly,
  onSave,
  changedBy,
}: {
  event: CalendarEvent;
  readOnly: boolean;
  onSave: (location: string | null, baseVersion: number) => Promise<unknown>;
  changedBy: () => string;
}) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(event.location ?? '');
  const [pending, setPending] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  /** A location the server refused: kept until Retry, Use theirs or a new edit. */
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const at = useRef({ value: event.location ?? '', version: event.version, skip: false });
  const shown = focused ? draft : (unsaved ?? pending ?? event.location ?? '');
  const send = (t: string, version: number) => {
    setPending(t);
    setUnsaved(null);
    void onSave(t === '' ? null : t, version)
      .then((r) => {
        if (r === null) setUnsaved(t);
      })
      .finally(() => setPending(null));
  };
  return (
    <Row label="Location" htmlFor={id}>
      <TextInput
        id={id}
        value={shown}
        readOnly={readOnly}
        maxLength={200}
        placeholder={readOnly ? '' : 'Add a location'}
        onFocus={() => {
          // a refused location is the baseline: a plain focus and blur sends nothing
          const value = unsaved ?? pending ?? event.location ?? '';
          setFocused(true);
          setDraft(value);
          setHint(null);
          at.current = { value, version: event.version, skip: false };
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && draft !== at.current.value) {
            e.preventDefault();
            e.stopPropagation();
            at.current.skip = true;
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          setFocused(false);
          if (at.current.skip) {
            at.current.skip = false;
            return;
          }
          const t = draft.trim();
          if (t !== at.current.value) send(t, at.current.version);
          else if (unsaved !== null) return;
          else if ((event.location ?? '') !== at.current.value)
            setHint(`Changed by ${changedBy()}`);
        }}
      />
      {unsaved !== null && !focused && (
        <NotSaved
          what="location"
          onRetry={() => send(unsaved, event.version)}
          onUseTheirs={() => setUnsaved(null)}
        />
      )}
      <ChangedHint text={hint} />
    </Row>
  );
}

function EventBody({
  spaceId: urlSpaceId,
  eventId,
  occurrenceKey,
  onRemoved,
  sub,
  setSub,
  closeGuardRef,
  menuSlot,
}: EventPanelProps & {
  sub: EventSub;
  setSub: (s: EventSub) => void;
  /** Set while mounted: handles a close itself (returns true) while a recurring change waits. */
  closeGuardRef: { current: ((close: () => void) => boolean) | null };
  menuSlot?: HTMLDivElement | null;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const eventQ = useEvent(eventId);
  const spaceId = eventQ.data?.spaceId ?? urlSpaceId;
  const linksQ = useEventLinks(eventId, eventQ.data !== undefined);
  const canEdit = useCanEdit(spaceId);
  const nameOf = useUserName(spaceId);
  const { save, saveScoped } = useEventSaver(spaceId, eventId);
  const itemMenu = useItemMenu(spaceId);
  const [question, setQuestion] = useState<ScopeQuestion | null>(null);
  // a question still open when the panel goes away answers Cancel
  const questionRef = useRef<ScopeQuestion | null>(null);
  useEffect(() => {
    questionRef.current = question;
  });
  useEffect(() => () => questionRef.current?.resolve(null), []);
  /** Times being edited but not valid yet (end before start): shown, not saved. */
  const [draftTimes, setDraftTimes] = useState<EventTimes | null>(null);
  /** The version when focus entered the time fields (a change by someone else since: 409). */
  const timesBase = useRef<number | null>(null);
  /** The burst being sent (its scope question, its save): resolved when done. */
  const flushing = useRef<Promise<void>>(Promise.resolve());
  /** The active flush promise, if any (used by close guard and route-leave blocker). */
  const pendingFlush = useRef<Promise<boolean | void> | null>(null);
  /** The times changed since the last save: from, to, the base version, the pending save. */
  const burst = useRef<{
    from: EventTimes;
    to: EventTimes;
    base: number;
    timer: ReturnType<typeof setTimeout> | undefined;
    /** The save of the render that saw the last change. */
    flush: (closing?: boolean) => Promise<boolean | void>;
    recurring: boolean;
  } | null>(null);
  // closing the panel saves a pending change of a single event at once
  useEffect(() => () => void burst.current?.flush(true), []);
  // closing with a recurring event's unsaved time change: the scope question first, then the save
  // and the close; Cancel keeps the panel open with the pending edits preserved
  useEffect(() => {
    closeGuardRef.current = (close) => {
      const b = burst.current;
      if (b?.recurring) {
        void b.flush().then((r) => {
          if (r !== false) close();
        });
        return true;
      }
      if (pendingFlush.current) {
        void pendingFlush.current.then((r) => {
          if (r !== false) close();
        });
        return true;
      }
      return false;
    };
    return () => {
      closeGuardRef.current = null;
    };
  }, [closeGuardRef]);
  // route-leave guard: a pending recurring change is never dropped silently on navigation
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search) &&
      (Boolean(burst.current?.recurring) || pendingFlush.current !== null),
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    let active = true;
    const wait = burst.current?.recurring
      ? burst.current.flush()
      : (pendingFlush.current ?? Promise.resolve());
    void wait.then((r) => {
      if (!active) return;
      if (r === false) blocker.reset();
      else blocker.proceed();
    });
    return () => {
      active = false;
    };
  }, [blocker]);
  // page unload with a pending change uses the browser's leave prompt
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!burst.current && !pendingFlush.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
  const repeatAnchor = useRef<HTMLButtonElement>(null);
  const linksAnchor = useRef<HTMLDivElement>(null);
  const linksEdit = useRef<HTMLElement | null>(null);
  useEffect(() => {
    linksEdit.current = linksAnchor.current?.querySelector<HTMLElement>('[data-link-edit]') ?? null;
  });

  if (eventQ.isPending)
    return (
      <p aria-busy="true" className="text-sm text-muted">
        Loading…
      </p>
    );
  if (eventQ.isError && isNotFound(eventQ.error))
    // an old event URL of an item that has another kind now redirects (CC-06)
    return <StaleKindRedirect id={eventId} own="event" fallback={<Unavailable id={eventId} />} />;
  if (eventQ.isError && !eventQ.data)
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <p>Couldn’t load the event.</p>
        <Button variant="secondary" onClick={() => void eventQ.refetch()}>
          Retry
        </Button>
      </div>
    );
  const event = eventQ.data;
  const archived = event.archivedAt !== null;
  const readOnly = !canEdit || archived;
  const changedBy = () =>
    nameOf(qc.getQueryData<CalendarEvent>(entityKey('event', eventId))?.updatedBy ?? null);
  // a recurring event: the occurrence it was opened from, else the first one
  const occKey = event.rrule ? (occurrenceKey ?? firstOccurrenceKey(event)) : null;
  const shownTimes = occKey ? occurrenceDeviceTimes(event, occKey) : timesOf(event);
  const times = draftTimes ?? shownTimes;
  const ask = (mode: ScopeQuestion['mode'], allowThis = true) =>
    new Promise<OccurrenceScope | null>((resolve) => {
      // one question at a time: a question still open answers Cancel first
      questionRef.current?.resolve(null);
      const q: ScopeQuestion = {
        mode,
        allowThis,
        resolve: (scope) => {
          if (questionRef.current === q) questionRef.current = null;
          setQuestion((cur) => (cur === q ? null : cur));
          resolve(scope);
        },
      };
      questionRef.current = q;
      setQuestion(q);
    });
  /**
   * Saves a field change: a single event at once; a recurring one after the scope question (Cancel:
   * nothing is saved). `allowThis`: false for fields an occurrence cannot override (location,
   * repeat, all day).
   */
  const saveField = async (
    fields: Patch,
    base?: number,
    allowThis = true,
  ): Promise<CalendarEvent | null> => {
    // a pending time change is sent first (its own question), so the two never overlap
    if (burst.current) await burst.current.flush();
    else await flushing.current;
    if (!occKey) return save(fields, base);
    const scope = await ask('change', allowThis);
    if (!scope) return null;
    return saveScoped(scope, occKey, fields, base);
  };
  /**
   * A change of the times (2026-12-30, decision 8): shown at once (the Calendar block follows),
   * saved when the burst of changes pauses (`TIME_BURST_MS`), one toast "Moved to …" with Undo per
   * burst; a recurring event asks the scope once per burst and every shown occurrence of that scope
   * moves at once.
   */
  const changeTimes = (t: EventTimes) => {
    setDraftTimes(t);
    const prev = burst.current;
    clearTimeout(prev?.timer);
    const recurring = occKey !== null;
    // non-recurring: save after a pause; recurring: never auto-open the scope dialog
    const timer =
      !recurring && valid(t)
        ? setTimeout(() => void burst.current?.flush(), TIME_BURST_MS)
        : undefined;
    burst.current = {
      // the times shown now (a previous burst may still be on its way: not the cached event)
      from: prev?.from ?? times,
      base: prev?.base ?? timesBase.current ?? event.version,
      to: t,
      timer,
      flush,
      recurring,
    };
  };
  const endBurst = () => {
    if (!burst.current) setDraftTimes(null);
  };
  const refusedRule = (err: unknown) => {
    if (!(err instanceof RuleShiftRefused)) throw err;
    showToast('Couldn’t move: the repeat rule can’t follow this day', { tone: 'error' });
  };
  /** Undo of a single event's burst: one PATCH back to its starting times; refused: drawn back. */
  const undoSingle = async (saved: CalendarEvent, from: EventTimes, to: EventTimes) => {
    const latest = qc.getQueryData<CalendarEvent>(entityKey('event', saved.id)) ?? saved;
    let patch: Patch;
    try {
      patch = timePatch(latest, from);
    } catch (err) {
      return refusedRule(err);
    }
    placeOccurrence(qc, spaceId, saved.id, null, from);
    const back = await save(patch, saved.version);
    if (!back) placeOccurrence(qc, spaceId, saved.id, null, to);
  };
  /** Undo of a recurring event's burst with its scope ("All events": the series PATCH). */
  const undoScoped = async (
    saved: CalendarEvent,
    key: string,
    scope: OccurrenceScope,
    from: EventTimes,
    to: EventTimes,
  ) => {
    const latest = qc.getQueryData<CalendarEvent>(entityKey('event', saved.id)) ?? saved;
    let back: Record<string, unknown>;
    try {
      back = scopedTimeFields(latest, key, scope, to, from);
    } catch (err) {
      return refusedRule(err);
    }
    const rollback = moveOccurrences(qc, spaceId, saved.id, key, scope, to, from);
    // "All events" is the series PATCH (the key may have moved with the series)
    const done =
      scope === 'all'
        ? await save(back as Patch, saved.version)
        : await saveScoped('this', key, back, saved.version, true);
    if (!done) rollback();
  };
  /** Sends the burst; other saves wait for it (`flushing`). */
  const flush = (closing = false) => {
    const prev = flushing.current;
    const run = flushNow(closing, prev);
    pendingFlush.current = run;
    void run.finally(() => {
      if (pendingFlush.current === run) pendingFlush.current = null;
    });
    flushing.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const flushNow = async (
    closing = false,
    prev: Promise<void> = Promise.resolve(),
  ): Promise<boolean | void> => {
    const b = burst.current;
    if (!b) return;
    clearTimeout(b.timer);
    burst.current = null;
    if (!valid(b.to) || sameTimes(b.from, b.to)) return endBurst();
    const moved = `Moved to ${movedLabel(b.to)}`;
    if (!occKey) {
      await prev;
      const ev = qc.getQueryData<CalendarEvent>(entityKey('event', eventId)) ?? event;
      let patch: Patch;
      try {
        patch = timePatch(ev, b.to);
      } catch (err) {
        refusedRule(err);
        return endBurst();
      }
      const saved = await save(patch, b.base);
      if (saved) {
        timesBase.current = saved.version;
        placeOccurrence(qc, spaceId, ev.id, null, b.to);
        showToast(moved, {
          action: {
            label: 'Undo',
            onClick: () => void undoSingle(saved, b.from, b.to),
          },
        });
      }
      if (!closing) endBurst();
      return;
    }
    // a recurring event: the panel closing cannot ask, the burst is dropped
    if (closing) return;
    const switched = b.to.allDay !== b.from.allDay;
    const scope = await ask('change', !switched);
    if (!scope) {
      // Cancel: preserve the pending edits so nothing is lost
      if (!burst.current) burst.current = b;
      return false;
    }
    // wait for any earlier save so we compute the shift from the server's latest series start
    await prev;
    const ev = qc.getQueryData<CalendarEvent>(entityKey('event', eventId)) ?? event;
    let fields: Record<string, unknown>;
    try {
      fields = scopedTimeFields(ev, occKey, scope, b.from, b.to);
    } catch (err) {
      refusedRule(err);
      return endBurst();
    }
    const rollback = moveOccurrences(qc, spaceId, ev.id, occKey, scope, b.from, b.to);
    const saved = await saveScoped(scope, occKey, fields, b.base, true);
    if (!saved) {
      rollback();
      return endBurst();
    }
    timesBase.current = saved.version;
    placeOccurrence(qc, spaceId, ev.id, occKey, b.to);
    // "This and following" split the series: no Undo (like a Calendar drag)
    if (scope === 'following') showToast(moved);
    else
      showToast(moved, {
        action: {
          label: 'Undo',
          onClick: () => void undoScoped(saved, occKey, scope, b.from, b.to),
        },
      });
    endBurst();
  };
  const startDate = times.allDay ? times.startDate : times.start.slice(0, 10);

  const refresh = () => void refreshEvent(qc, spaceId, event.id);

  /** Delete of a recurring event: the scope first (Cancel: nothing happens). */
  const deleteScoped = async (key: string) => {
    const scope = await ask('delete');
    if (!scope) return;
    try {
      const r = await deleteOccurrence(api, event, key, scope);
      onRemoved?.();
      // the first occurrence's "This and following" trashes the series (`event: null`)
      if (r.event === null)
        showToast('Event moved to Trash', {
          action: {
            label: 'Undo',
            onClick: () => {
              api
                .request('POST', `/api/events/${event.id}/restore`, {
                  body: {},
                  schema: CalendarEvent,
                })
                .catch(() => showUpdateFailed())
                .finally(refresh);
            },
          },
        });
      else if (scope === 'following') showToast('Events deleted');
      else {
        const after = r.event.version;
        const before = after - 1;
        showToast('Event deleted', {
          action: {
            label: 'Undo',
            onClick: () => {
              void undoEventChange(api, event.id, before, after, nameOf).finally(refresh);
            },
          },
        });
      }
    } catch (err) {
      const c = conflictOf(err, CalendarEvent);
      if (c) {
        qc.setQueryData(entityKey('event', c.current.id), c.current);
        showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
          tone: 'error',
        });
      } else showUpdateFailed();
    } finally {
      refresh();
    }
  };

  // the version history across kinds (P13History), the task panel's component
  if (sub === 'history')
    return (
      <ItemHistory
        spaceId={event.spaceId}
        item={{ id: event.id, type: 'event', version: event.version }}
        canRestore={!readOnly}
        label="Event history"
        onRestored={() => setSub('main')}
        header={
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-heading">History</h2>
            <Button variant="secondary" size="sm" onClick={() => setSub('main')}>
              Back to event
            </Button>
          </div>
        }
      />
    );

  return (
    <>
      {archived && (
        <p className="rounded-md bg-surface px-3 py-2 text-sm text-muted">
          This event is archived and read only.
        </p>
      )}
      {!canEdit && (
        <p className="rounded-md bg-surface px-3 py-2 text-sm text-muted">
          Viewers can’t make changes in this space.
        </p>
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TitleField
            task={event}
            readOnly={readOnly}
            placeholder="Event title"
            changedBy={changedBy}
            onSave={(title, base) => saveField({ title }, base)}
          />
        </div>
        {itemMenu.dialog}
        {(() => {
          const actions = (
            <TaskActions
              title={event.title}
              canEdit={canEdit}
              archived={archived}
              extra={itemMenu.items(
                {
                  type: 'event',
                  id: event.id,
                  title: event.title,
                  version: event.version,
                  home: event.home,
                  folderId: event.folderId,
                },
                // hidden for viewers and archived events (CC-05 c5); in the Inbox its tabs change the type
                { canEdit: !readOnly, changeType: event.home !== 'inbox' },
              )}
              onCopy={() => {
                const url = `${window.location.origin}/s/${spaceId}/calendar/events/${event.id}`;
                void navigator.clipboard
                  ?.writeText(url)
                  .then(() => showToast('Link copied'))
                  .catch(() => showUpdateFailed());
              }}
              onUnarchive={() => {
                api
                  .request('POST', `/api/events/${event.id}/unarchive`, { schema: CalendarEvent })
                  .then((e) => {
                    qc.setQueryData(entityKey('event', e.id), e);
                    showToast('Event unarchived');
                  })
                  .catch(() => showUpdateFailed())
                  .finally(refresh);
              }}
              onArchive={() => {
                api
                  .request('POST', `/api/events/${event.id}/archive`, {
                    body: { baseVersion: event.version },
                    schema: CalendarEvent,
                  })
                  .then(() => {
                    onRemoved?.();
                    showToast('Event archived', {
                      action: {
                        label: 'Undo',
                        onClick: () => {
                          api
                            .request('POST', `/api/events/${event.id}/unarchive`, {
                              schema: CalendarEvent,
                            })
                            .catch(() => showUpdateFailed())
                            .finally(refresh);
                        },
                      },
                    });
                  })
                  .catch((err: unknown) => {
                    const c = conflictOf(err, CalendarEvent);
                    if (!c) {
                      showUpdateFailed();
                      return;
                    }
                    qc.setQueryData(entityKey('event', c.current.id), c.current);
                    showToast(
                      `Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`,
                      { tone: 'error' },
                    );
                  })
                  .finally(refresh);
              }}
              onDelete={() => {
                if (occKey) {
                  void deleteScoped(occKey);
                  return;
                }
                api
                  .request('DELETE', `/api/events/${event.id}`)
                  .then(() => {
                    onRemoved?.();
                    showToast('Event moved to Trash', {
                      action: {
                        label: 'Undo',
                        onClick: () => {
                          api
                            .request('POST', `/api/events/${event.id}/restore`, {
                              body: {},
                              schema: CalendarEvent,
                            })
                            .catch(() => showUpdateFailed())
                            .finally(refresh);
                        },
                      },
                    });
                  })
                  .catch(() => showUpdateFailed())
                  .finally(refresh);
              }}
            />
          );
          return menuSlot ? createPortal(actions, menuSlot) : actions;
        })()}
      </div>

      {/* only times being changed are drawn: a calendar drag or a refetch is never overridden */}
      <PublishDraft
        draft={{
          eventId: event.id,
          occurrenceKey: occKey,
          ...(draftTimes ? { times: draftTimes } : {}),
        }}
      />
      <div className="flex flex-col gap-3">
        <TimeFields
          times={times}
          readOnly={readOnly}
          onFocusIn={() => {
            // the version seen now, unless this panel's own last time save is newer
            timesBase.current = Math.max(event.version, timesBase.current ?? 0);
          }}
          onFocusOut={() => {
            // focus left the time fields (inside or outside the panel): ask scope now
            const b = burst.current;
            if (b?.recurring) void b.flush();
          }}
          onEnter={() => {
            const b = burst.current;
            if (b?.recurring) void b.flush();
          }}
          onChange={changeTimes}
        />
        <div className="relative">
          <Row label="Repeat">
            {readOnly ? (
              <span className="flex min-h-10 items-center gap-2 px-3 text-sm">
                {event.rrule && <Repeat aria-hidden="true" className="size-4 text-muted" />}
                {describeRule(event.rrule)}
              </span>
            ) : (
              <FieldButton
                ref={repeatAnchor}
                icon={<Repeat />}
                placeholder={!event.rrule}
                aria-label={`Repeat: ${describeRule(event.rrule)}`}
                aria-haspopup="dialog"
                aria-expanded={sub === 'repeat'}
                onClick={() => setSub(sub === 'repeat' ? 'main' : 'repeat')}
              >
                {describeRule(event.rrule)}
              </FieldButton>
            )}
          </Row>
          {sub === 'repeat' && !readOnly && (
            <AnchoredPopover label="Repeat" anchor={repeatAnchor} onClose={() => setSub('main')}>
              <RepeatEditor
                popover
                kind="event"
                timedUntil={!event.allDay}
                task={{ repeatRule: event.rrule, repeatMode: 'by_schedule', dueDate: startDate }}
                today={todayLocal()}
                onBack={() => setSub('main')}
                onDone={(r) => {
                  setSub('main');
                  if (r.repeatRule === undefined) return;
                  void saveField({ rrule: r.repeatRule }, undefined, false);
                }}
              />
            </AnchoredPopover>
          )}
        </div>
        <LocationField
          event={event}
          readOnly={readOnly}
          changedBy={changedBy}
          onSave={(location, base) => saveField({ location }, base, false)}
        />
        <div className="relative" ref={linksAnchor}>
          <Row label="Links">
            <LinkChips
              spaceId={spaceId}
              links={linksQ.data}
              onEdit={readOnly ? undefined : () => setSub(sub === 'links' ? 'main' : 'links')}
            />
          </Row>
          {sub === 'links' && !readOnly && (
            <AnchoredPopover
              label="Link to project or area"
              anchor={linksEdit}
              onClose={() => setSub('main')}
            >
              <LinkEditor
                popover
                spaceId={spaceId}
                taskId={eventId}
                kind="event"
                links={linksQ.data}
                onBack={() => setSub('main')}
              />
            </AnchoredPopover>
          )}
        </div>
        <EventTimeLogSection spaceId={spaceId} eventId={eventId} readOnly={readOnly} />
      </div>

      <DescriptionField
        task={event}
        readOnly={readOnly}
        changedBy={changedBy}
        // recurring: one question per change, so the description is saved on blur only
        debounce={occKey === null}
        latest={() => qc.getQueryData<CalendarEvent>(entityKey('event', eventId))}
        onSave={(description, base) => saveField({ description }, base)}
      />
      <RecurringScopeDialog
        open={question !== null}
        title={event.title}
        mode={question?.mode ?? 'change'}
        allowThis={question?.allowThis ?? true}
        onChoose={(scope) => question?.resolve(scope)}
        onCancel={() => question?.resolve(null)}
      />

      <p className="text-xs text-muted">
        Created {formatStamp(event.createdAt)}
        {event.createdBy ? ` by ${nameOf(event.createdBy)}` : ''} · Updated{' '}
        {formatStamp(event.updatedAt)}
        {event.updatedBy ? ` by ${nameOf(event.updatedBy)}` : ''}
      </p>
    </>
  );
}

/** 1-to-1 Calendar event <-> Task time logging section (#44). */
function EventTimeLogSection({
  spaceId,
  eventId,
  readOnly,
}: {
  spaceId: string;
  eventId: string;
  readOnly: boolean;
}) {
  const timeLogQ = useEventTimeLog(eventId);
  const log = timeLogQ.data?.log ?? null;
  const tasksQ = useSpaceTasks(spaceId, !readOnly && log === null);
  const link = useLinkEventTimeLog(spaceId, eventId);
  const unlink = useUnlinkEventTimeLog(spaceId, eventId);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const selectId = useId();

  const tasks = tasksQ.data?.items ?? [];

  return (
    <Row label="Time log" htmlFor={log === null && !readOnly ? selectId : undefined}>
      {log ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Clock aria-hidden="true" className="size-4 text-muted" />
          <Link
            to={`/s/${spaceId}/tasks/${log.taskId}`}
            className="font-medium text-primary underline underline-offset-4"
          >
            {log.taskTitle ?? 'Linked task'}
          </Link>
          <span className="text-xs text-muted">({formatTimeLogDuration(log.durationSeconds)})</span>
          {!readOnly && (
            <Button
              variant="ghost"
              size="sm"
              disabled={unlink.isPending}
              onClick={() => unlink.mutate(log.taskId)}
            >
              Unlink
            </Button>
          )}
        </div>
      ) : readOnly ? (
        <span className="flex min-h-10 items-center text-sm text-muted">Not linked to a task</span>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            id={selectId}
            aria-label="Task to log time to"
            value={selectedTaskId}
            disabled={link.isPending}
            onValueChange={setSelectedTaskId}
            options={[
              { value: '', label: 'Select a task…' },
              ...tasks.map((t) => ({ value: t.id, label: t.title })),
            ]}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={!selectedTaskId || link.isPending}
            onClick={() => {
              if (!selectedTaskId) return;
              link.mutate({ taskId: selectedTaskId }, { onSuccess: () => setSelectedTaskId('') });
            }}
          >
            Log to task
          </Button>
        </div>
      )}
    </Row>
  );
}
