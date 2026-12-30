import { ItemHistory } from '../item/ItemHistory.tsx';
import { useItemMenu } from '../item/ItemMenu.tsx';
import { CalendarEvent } from '@organizer/shared';
import { StaleKindRedirect } from '../item/KindSwitch.tsx';
import { useQueryClient } from '@tanstack/react-query';
import { Repeat, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useApi } from '../../api/context.tsx';
import {
  NEW_EVENT,
  deleteOccurrence,
  firstOccurrenceKey,
  occurrenceDeviceTimes,
  patchOccurrence,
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
import { deviceTimeZone, todayLocal } from '../../lib/dates.ts';
import { markPending } from '../../lib/optimistic.ts';
import { describeRule } from '../../lib/repeat.ts';
import { RuleShiftRefused, shiftRule } from '../../lib/rule-shift.ts';
import { useCanEdit } from '../../lib/role.ts';
import {
  addDays,
  addMinutes,
  convertLocal,
  minutesBetween,
  nextHourRange,
} from '../../lib/time.ts';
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
import { Checkbox, FieldButton, TextInput, TimeInput } from '../ui/field.tsx';
import { DatePicker } from '../ui/date-picker.tsx';
import { ConfirmDialog } from '../ui/confirm.tsx';
import { AnchoredPopover } from '../ui/popover.tsx';
import { Sheet } from '../ui/sheet.tsx';
import { RecurringScopeDialog } from './RecurringScopeDialog.tsx';
import { usePanelDocked, usePublishDraft, type PanelDraft } from '../calendar/draft.tsx';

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
  ): Promise<CalendarEvent | null> => {
    const job = async () => {
      const current = qc.getQueryData<CalendarEvent>(key);
      if (!current) return null;
      const unmark = markPending('event', id);
      try {
        const r = await patchOccurrence(
          api,
          current,
          occurrence,
          scope,
          fields,
          baseVersion ?? current.version,
        );
        qc.setQueryData(key, r.event);
        void refreshEvent(qc, spaceId, '');
        // the version the server changed (it may be newer than the cached one): every scoped write
        // adds exactly one version, so Undo never reverts someone else's change
        const before = r.event.version - 1;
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
  const { eventId, onClose } = props;
  const ref = useRef<HTMLElement>(null);
  const { requestClose: guardedClose, dialog } = useDiscardGuard(ref, onClose);
  /** A new event's close: saves its typed title first (set by `NewEventBody`). */
  const newClose = useRef<(() => void) | null>(null);
  const requestClose = () => {
    if (eventId === NEW_EVENT && newClose.current) newClose.current();
    else guardedClose();
  };
  const [view, setView] = useState<{ id: string; sub: EventSub }>({
    id: eventId,
    sub: 'main',
  });
  const sub = view.id === eventId ? view.sub : 'main';
  const setSub = (s: EventSub) => setView({ id: eventId, sub: s });
  // Calendar from 1024 px: docked on the right, the calendar stays usable (2026-12-30)
  const docked = usePanelDocked();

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

  return (
    <Sheet
      panelFields
      docked={docked}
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
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={sub === 'history'}
              onClick={() => setSub(sub === 'history' ? 'main' : 'history')}
            >
              History
            </Button>
          )}
          <Button variant="ghost" size="icon" aria-label="Close event" onClick={requestClose}>
            <X aria-hidden="true" />
          </Button>
        </>
      }
    >
      {eventId === NEW_EVENT ? (
        // another Calendar drag or tap while the empty panel is open starts a fresh form
        <NewEventBody key={JSON.stringify(props.prefill ?? null)} {...props} closeRef={newClose} />
      ) : (
        <EventBody key={eventId} {...props} sub={sub} setSub={setSub} />
      )}
      {dialog}
    </Sheet>
  );
}

/** The editable times of a panel: timed (device-local) or all-day dates. */
function TimeFields({
  times: given,
  readOnly,
  onChange,
  onFocusIn,
}: {
  times: EventTimes;
  readOnly: boolean;
  onChange: (t: EventTimes) => void;
  /** Focus entered the time fields (the panel keeps the version seen then). */
  onFocusIn?: () => void;
}) {
  const id = useId();
  // while a time field has focus it shows its own value: a live update does not overwrite it
  const [local, setLocal] = useState<EventTimes | null>(null);
  const times = local ?? given;
  const emit = (t: EventTimes) => {
    if (local !== null) setLocal(t);
    onChange(t);
  };
  const startDate = times.allDay ? times.startDate : times.start.slice(0, 10);
  const endDate = times.allDay ? times.endDate : times.end.slice(0, 10);
  const [multi, setMulti] = useState(endDate !== startDate);
  const multiDay = multi || endDate !== startDate;
  const error = times.allDay ? times.endDate < times.startDate : times.end < times.start;

  const setAllDay = (allDay: boolean) => {
    if (allDay === times.allDay) return;
    if (allDay) emit({ allDay: true, startDate, endDate });
    else {
      const start = `${startDate}T09:00`;
      emit({
        allDay: false,
        start,
        end: endDate === startDate ? `${startDate}T10:00` : `${endDate}T10:00`,
      });
    }
  };
  const setStart = (date: string, time?: string) => {
    if (times.allDay) {
      const span = Math.max(
        0,
        minutesBetween(`${times.startDate}T00:00`, `${times.endDate}T00:00`) / 1440,
      );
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
  const dateBox = 'min-w-0 flex-[1_1_9rem]';
  const timeBox = 'w-auto flex-none';
  const complete = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1000;
  const time = (v: string) => /^\d{2}:\d{2}$/.test(v);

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
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLocal(null);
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
              step={900}
              value={times.start.slice(11)}
              disabled={readOnly}
              onChange={(e) => time(e.target.value) && setStart(startDate, e.target.value)}
            />
          )}
        </div>
      </Row>
      <Row label="Ends" htmlFor={`${id}-ed`}>
        <div className="flex flex-wrap gap-2">
          {multiDay && (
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
          {!times.allDay && !multiDay && <span aria-hidden="true" className={dateBox} />}
          {!times.allDay && (
            <TimeInput
              id={multiDay ? undefined : `${id}-ed`}
              aria-label="End time"
              className={timeBox}
              data-field-track={multiDay ? undefined : '2'}
              step={900}
              value={times.end.slice(11)}
              disabled={readOnly}
              onChange={(e) => time(e.target.value) && setEnd(endDate, e.target.value)}
            />
          )}
          {times.allDay && !multiDay && <span className="text-sm text-muted">Same day</span>}
        </div>
      </Row>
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
            checked={multiDay}
            disabled={readOnly}
            onChange={(e) => {
              setMulti(e.target.checked);
              if (!e.target.checked && endDate !== startDate) setEnd(startDate);
            }}
          />
          Multi-day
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

const valid = (t: EventTimes) => (t.allDay ? t.endDate >= t.startDate : t.end >= t.start);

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
      <TitleField
        task={{ title: '', version: 1 }}
        readOnly={create.isPending}
        placeholder="Event title"
        initialDraft={initialTitle}
        autoFocus
        changedBy={() => ''}
        onDraft={(text) => (draft.current = text)}
        onSave={(title) => {
          // null keeps the typed title in the field ("Not saved"): invalid times, a failed create,
          // or a create already started by the close
          if (!valid(times) || started.current) return Promise.resolve(null);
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
          return run.then((ok) => (ok ? undefined : null));
        }}
      />
      <TimeFields times={times} readOnly={create.isPending} onChange={setTimes} />
      <PublishDraft draft={{ eventId: 'new', times }} />
      <p className="text-sm text-muted">
        {create.isPending ? 'Creating…' : 'Enter a title to create the event.'}
      </p>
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
}: EventPanelProps & {
  sub: EventSub;
  setSub: (s: EventSub) => void;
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
    new Promise<OccurrenceScope | null>((resolve) =>
      setQuestion({
        mode,
        allowThis,
        resolve: (scope) => {
          setQuestion(null);
          resolve(scope);
        },
      }),
    );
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
    if (!occKey) return save(fields, base);
    const scope = await ask('change', allowThis);
    if (!scope) return null;
    return saveScoped(scope, occKey, fields, base);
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
            timesBase.current = event.version;
          }}
          onChange={(t) => {
            if (!valid(t)) {
              setDraftTimes(t);
              return;
            }
            if (occKey) {
              // recurring: the scope first, then that scope's fields (Cancel: the old times)
              setDraftTimes(t);
              const switched = t.allDay !== shownTimes.allDay;
              void ask('change', !switched)
                .then((scope) => {
                  if (!scope) return null;
                  const fields = scopedTimeFields(event, occKey, scope, shownTimes, t);
                  return saveScoped(scope, occKey, fields, timesBase.current ?? undefined).then(
                    (saved) => {
                      // drawn at the new times until the calendar list is refetched
                      if (saved) placeOccurrence(qc, spaceId, event.id, occKey, t);
                      return saved;
                    },
                  );
                })
                .catch((err: unknown) => {
                  if (!(err instanceof RuleShiftRefused)) throw err;
                  showToast('Couldn’t move: the repeat rule can’t follow this day', {
                    tone: 'error',
                  });
                })
                .finally(() => setDraftTimes(null));
              return;
            }
            let patch: Patch;
            try {
              patch = timePatch(event, t);
            } catch (err) {
              if (!(err instanceof RuleShiftRefused)) throw err;
              showToast('Couldn’t move: the repeat rule can’t follow this day', { tone: 'error' });
              return;
            }
            setDraftTimes(t);
            void save(patch, timesBase.current ?? undefined)
              .then((saved) => {
                // drawn at the new times until the calendar list is refetched
                if (saved) placeOccurrence(qc, spaceId, event.id, null, t);
              })
              .finally(() => setDraftTimes(null));
          }}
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
