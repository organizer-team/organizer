import { InInboxMarker } from '../components/item/InInboxMarker.tsx';
import { useEdgeAutoScroll, useTouchPress } from '../components/calendar/useCalendarGesture.ts';
import {
  CalendarDraftProvider,
  DRAFT_EVENT_ID,
  usePanelDocked,
  usePanelDraft,
  withPanelDraft,
} from '../components/calendar/draft.tsx';
import {
  applyDayDrag,
  dragTarget,
  shiftTarget,
  targetOf,
} from '../components/calendar/day-drag.ts';
import { useDayDrag } from '../components/calendar/useDayDrag.ts';
import { revealInGrid, useNoTextSelection } from '../components/calendar/reveal.ts';
import type { CalendarResponse, Occurrence, Task } from '@organizer/shared';
import { ChevronLeft, ChevronRight, ChevronUp, Plus, Repeat } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  useCalendar,
  useMoveOccurrence,
  useMoveTaskDue,
  type MoveInput,
  type MoveTarget,
  type OccurrenceScope,
} from '../api/events.ts';
import { useMe } from '../api/hooks.ts';
import { RecurringScopeDialog } from '../components/event/RecurringScopeDialog.tsx';
import type { EventPrefill } from '../components/event/EventPanel.tsx';
import { eventPanelUrl, PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button, HeaderAction } from '../components/ui/button.tsx';
import { DatePicker } from '../components/ui/date-picker.tsx';
import {
  bandItems,
  daysFrom,
  lanedBars,
  layoutDay,
  movedRange,
  occurrenceId,
  splitRange,
  timedSegments,
  type Placed,
  type Segment,
} from '../lib/calendar-layout.ts';
import { deviceTimeZone, todayLocal, useDateTimeFormat } from '../lib/dates.ts';
import { readListPrefs, saveListPrefs } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { useMediaQuery } from '../lib/sidebar.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { formatRange, nb, plain } from '../lib/format.ts';
import { FilterBar } from '../components/ui/filter-sheet.tsx';
import {
  addDays,
  addMonths,
  atMinutes,
  convertLocal,
  formatDay,
  formatMonth,
  formatTime,
  isDate,
  minutesOf,
  snap,
  startOfMonth,
  startOfWeek,
  toLocal,
  type WeekStart,
} from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { PageHeader } from './PageHeader.tsx';

// The Calendar (plan section 5, step 5; EV-07…EV-11): Week (default), Month and Day, view and date
// in the URL, the last view per device; timed events in the grid (overlaps side by side), all-day and
// multi-day events and task chips in the top band, the current-time line. ≥ 768 px: drag to move
// (15-minute snap) and resize, keyboard moves, task chips dragged to another day, drag on empty
// time to create; recurring events ask for the scope. < 768 px: Day and a list, click to create.
// Touch (any width, 2026-12-29): swipes scroll natively, a tap opens an event, a long-press lifts an
// event (drag moves, its handle resizes) or starts a draft on empty time (components/calendar).
// 2026-12-30: a timed event over several local days is one segment per day in the grid (never the
// All day row); the All day row and Month create (click, drag a range), move and resize by days;
// the open panel's times are drawn live (the draft frame, an edited event's block); from 1024 px
// the event panel is docked on the right; no text is selected while dragging.

export type CalendarView = 'week' | 'month' | 'day' | 'list';
export type CalendarItemFilter = 'both' | 'events' | 'tasks';

export const CALENDAR_PREFS_KEY = 'organizer.calendar';
/** Height of one hour in the time grid (px). */
export const HOUR_PX = 48;
const PX_PER_MIN = HOUR_PX / 60;
/** A lifted event (touch) is put down after this long without a touch on it (ms). */
const LIFT_IDLE_MS = 4000;

const parseCalendarPrefs = (raw: unknown): { view: CalendarView; itemType: CalendarItemFilter } => {
  const obj = raw as { view?: unknown; itemType?: unknown } | null;
  const v = obj?.view;
  const it = obj?.itemType;
  return {
    view: v === 'month' || v === 'day' || v === 'list' || v === 'week' ? v : 'week',
    itemType: it === 'events' || it === 'tasks' || it === 'both' ? it : 'both',
  };
};

/** The days a view shows and the request range (`to` exclusive). */
export function viewRange(
  view: CalendarView,
  date: string,
  weekStart: WeekStart,
): { days: string[]; from: string; to: string } {
  if (view === 'day') return { days: [date], from: date, to: addDays(date, 1) };
  if (view === 'list') return { days: daysFrom(date, 7), from: date, to: addDays(date, 7) };
  if (view === 'month') {
    const first = startOfWeek(startOfMonth(date), weekStart);
    const days = daysFrom(first, 42);
    return { days, from: first, to: addDays(first, 42) };
  }
  const first = startOfWeek(date, weekStart);
  return { days: daysFrom(first, 7), from: first, to: addDays(first, 7) };
}

export function CalendarPage() {
  useDocumentTitle('Calendar');
  useDateTimeFormat();
  const { spaceId = '' } = useParams();
  const base = `/s/${spaceId}/calendar`;
  const docked = useMediaQuery('(min-width: 1024px)');
  return (
    <CalendarDraftProvider docked={docked}>
      <PanelLayout base={base} dock={docked}>
        <CalendarContent base={base} />
      </PanelLayout>
    </CalendarDraftProvider>
  );
}

function CalendarContent({ base }: { base: string }) {
  const { spaceId = '', eventId: openEventId, taskId: openTaskId } = useParams();
  const panelDraft = usePanelDraft();
  const docked = usePanelDocked();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const wide = useMediaQuery('(min-width: 768px)');
  const narrow = useNarrow();
  const canEdit = useCanEdit(spaceId);
  const me = useMe();
  const weekStart = (me.data?.preferences.weekStart ?? 'monday') as WeekStart;
  const today = todayLocal();

  const asked = params.get('view');
  const storedPrefs = readListPrefs(CALENDAR_PREFS_KEY, parseCalendarPrefs);
  const stored = storedPrefs.view;
  const [itemType, setItemTypeState] = useState<CalendarItemFilter>(storedPrefs.itemType);
  let view: CalendarView =
    asked === 'week' || asked === 'month' || asked === 'day' || asked === 'list' ? asked : stored;
  if (!wide && view !== 'day') view = 'list';
  if (wide && view === 'list') view = 'week';
  const dateParam = params.get('date');
  const date = isDate(dateParam) ? dateParam : today;
  const { days, from, to } = viewRange(view, date, weekStart);
  const calendar = useCalendar(spaceId, from, to);
  const move = useMoveOccurrence(spaceId);
  const moveTask = useMoveTaskDue(spaceId);
  const eventLink = usePanelLink(base, 'event');
  const taskLink = usePanelLink(base);
  const [asking, setAsking] = useState<MoveInput | null>(null);
  const canDrag = canEdit && wide;

  const setItemType = (nextType: CalendarItemFilter) => {
    setItemTypeState(nextType);
    saveListPrefs(CALENDAR_PREFS_KEY, {
      view: view === 'list' ? stored : view,
      ...(nextType !== 'both' ? { itemType: nextType } : {}),
    });
  };
  const go = (change: { view?: CalendarView; date?: string }) => {
    const next = new URLSearchParams(params);
    if (change.view) {
      next.set('view', change.view);
      if (change.view !== 'list')
        saveListPrefs(CALENDAR_PREFS_KEY, {
          view: change.view,
          ...(itemType !== 'both' ? { itemType } : {}),
        });
    } else if (!next.get('view')) next.set('view', view);
    if (change.date) next.set('date', change.date);
    setParams(next);
  };
  const step = (dir: 1 | -1) =>
    go({
      date: view === 'month' ? addMonths(date, dir) : addDays(date, dir * (view === 'day' ? 1 : 7)),
    });

  const onMove = (input: MoveInput) => {
    if (input.occurrence.recurring) setAsking(input);
    else move.mutate(input);
  };
  const onCreate = (prefill?: EventPrefill) => {
    if (!canEdit) return;
    // a panel already open (docked: the calendar stays usable) is swapped, not stacked
    const open = openEventId !== undefined || openTaskId !== undefined;
    const prev = (location.state as { panel?: boolean } | null)?.panel;
    void navigate(
      { pathname: eventPanelUrl(base, 'new'), search: params.toString() ? `?${params}` : '' },
      { state: { panel: open ? prev : true, prefill }, replace: open },
    );
  };
  const openEvent = (o: Occurrence) => {
    const l = eventLink(o.eventId, o.recurring ? o.key : undefined);
    void navigate(l.to, { state: l.state, replace: l.replace });
  };

  const filterByType = (data: CalendarResponse): CalendarResponse => ({
    ...data,
    events: itemType === 'tasks' ? [] : data.events,
    tasks: itemType === 'events' ? [] : data.tasks,
  });
  const shown = calendar.data
    ? filterByType({ ...calendar.data, events: withPanelDraft(calendar.data.events, panelDraft) })
    : undefined;
  const listData = calendar.data ? filterByType(calendar.data) : undefined;
  const editingEventId = openEventId && openEventId !== 'new' ? openEventId : undefined;
  const editingOccurrenceKey =
    panelDraft && panelDraft.eventId === editingEventId
      ? (panelDraft.occurrenceKey ?? undefined)
      : undefined;
  const itemTypeSection = {
    kind: 'choice' as const,
    id: 'show',
    label: 'Show',
    options: [
      { value: 'both', label: 'Both' },
      { value: 'events', label: 'Events only' },
      { value: 'tasks', label: 'Tasks only' },
    ],
    value: itemType,
    defaultValue: 'both',
    onChange: (v: string) => setItemType(v as CalendarItemFilter),
  };

  const title =
    view === 'month'
      ? formatMonth(date)
      : view === 'day'
        ? formatDay(date)
        : formatRange(formatDay(days[0]!), formatDay(days[days.length - 1]!));
  const views: CalendarView[] = wide ? ['day', 'week', 'month'] : ['day', 'list'];
  const viewLabel: Record<CalendarView, string> = {
    day: 'Day',
    week: 'Week',
    month: 'Month',
    list: 'List',
  };

  return (
    <Page width="full">
      <PageHeader
        subtitleInline
        title={formatMonth(view === 'week' ? days[0]! : date)}
        subtitle={
          view === 'week'
            ? `Week ${isoWeek(days[0]!)}`
            : view === 'day'
              ? formatDay(date)
              : undefined
        }
        actions={
          canEdit && (
            <HeaderAction onClick={() => onCreate()}>
              <Plus aria-hidden="true" />
              New event
            </HeaderAction>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="icon" aria-label="Previous" onClick={() => step(-1)}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button variant="secondary" size="sm" onClick={() => go({ date: today })}>
          Today
        </Button>
        <Button variant="ghost" size="icon" aria-label="Next" onClick={() => step(1)}>
          <ChevronRight aria-hidden="true" />
        </Button>
        <DatePicker
          aria-label="Jump to date"
          compact
          clearable={false}
          value={date}
          onValueChange={(v) => v && go({ date: v })}
          className="w-36"
        />
        {/* the range is announced on every step; the visible title is the month (Calendar.dc.html) */}
        <h2 aria-live="polite" className="sr-only">
          {title}
        </h2>
        <span className="flex-1" />
        {narrow ? (
          <FilterBar
            resultLabel="Show results"
            onReset={() => setItemType('both')}
            sections={[
              {
                kind: 'choice',
                id: 'view',
                label: 'View',
                options: views.map((v) => ({ value: v, label: viewLabel[v] })),
                value: view,
                onChange: (v) => go({ view: v as typeof view }),
              },
              itemTypeSection,
            ]}
          />
        ) : (
          <div className="flex items-center gap-2">
            <FilterBar
              resultLabel="Show results"
              onReset={() => setItemType('both')}
              sections={[itemTypeSection]}
            />
            <div
              role="group"
              aria-label="View"
              className="flex overflow-hidden rounded-[10px] border border-border-card bg-surface-raised"
            >
              {views.map((v) => (
                <Button
                  variant="ghost"
                  size="sm"
                  key={v}
                  type="button"
                  aria-pressed={v === view}
                  onClick={() => go({ view: v })}
                  className={cn(
                    'h-[38px] px-3.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
                    v === view
                      ? 'bg-primary-soft font-semibold text-on-primary-soft'
                      : 'text-ink hover:bg-plum-soft',
                  )}
                >
                  {viewLabel[v]}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>

      {calendar.isPending ? (
        <p aria-busy="true" className="py-8 text-center text-muted">
          Loading…
        </p>
      ) : calendar.isError && !calendar.data ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <p>Couldn’t load the calendar.</p>
          <Button variant="secondary" onClick={() => void calendar.refetch()}>
            Retry
          </Button>
        </div>
      ) : calendar.data ? (
        <div className="mt-4">
          {/* the open panel's times drawn live: a new event's draft, an edited event's preview */}
          {view === 'month' ? (
            <MonthGrid
              days={days}
              month={date.slice(0, 7)}
              data={shown!}
              today={today}
              editingEventId={editingEventId}
              editingOccurrenceKey={editingOccurrenceKey}
              canDrag={canDrag}
              canCreate={canEdit}
              canTouchDrag={canEdit}
              onOpenEvent={openEvent}
              taskLink={taskLink}
              onMove={onMove}
              onMoveTask={(task, dueDate) => moveTask.mutate({ task, dueDate })}
              onCreate={onCreate}
            />
          ) : view === 'list' ? (
            <ListView
              days={days}
              data={listData!}
              editingEventId={editingEventId}
              editingOccurrenceKey={editingOccurrenceKey}
              onOpenEvent={openEvent}
              taskLink={taskLink}
              onCreateDay={
                canEdit ? (d) => onCreate({ allDay: true, startDate: d, endDate: d }) : undefined
              }
            />
          ) : (
            <TimeGrid
              days={days}
              data={shown!}
              today={today}
              editingEventId={editingEventId}
              editingOccurrenceKey={editingOccurrenceKey}
              canDrag={canDrag}
              canCreate={canEdit}
              canTouchDrag={canEdit}
              tapOnly={!wide}
              onOpenEvent={openEvent}
              taskLink={taskLink}
              onMove={onMove}
              onMoveTask={(task, dueDate) => moveTask.mutate({ task, dueDate })}
              onCreate={onCreate}
            />
          )}
        </div>
      ) : null}

      {/* below 1024 px the bottom sheet covers the lower screen: room to scroll the draft above it */}
      {panelDraft && !docked && (
        <div aria-hidden="true" data-sheet-room="" className="h-[min(640px,calc(100dvh-3rem))]" />
      )}
      <RecurringScopeDialog
        open={asking !== null}
        title={asking?.occurrence.title ?? ''}
        onCancel={() => setAsking(null)}
        onChoose={(scope: OccurrenceScope) => {
          if (asking) move.mutate({ ...asking, scope });
          setAsking(null);
        }}
      />
    </Page>
  );
}

type TaskLinkFn = ReturnType<typeof usePanelLink>;

/** The current minute of the device clock, refreshed every minute. */
function useNowMinutes(): { date: string; minutes: number } {
  const read = () => {
    const local = toLocal(new Date());
    return { date: local.slice(0, 10), minutes: minutesOf(local) };
  };
  const [now, setNow] = useState(read);
  useEffect(() => {
    const id = window.setInterval(() => setNow(read()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** A project deadline in the all-day band (Calendar.dc.html "⚑ Deadline: …"): read only, no drag. */
function DeadlineChip({ project }: { project: CalendarResponse['projects'][number] }) {
  const { spaceId = '' } = useParams();
  return (
    <Link
      to={`/s/${spaceId}/projects/${project.id}`}
      data-deadline-chip={project.id}
      aria-label={`Project deadline: ${project.title}`}
      className={cn(
        'block truncate rounded-md bg-danger-bg px-1.5 py-0.5 text-xs font-medium text-danger hover:underline',
        project.status === 'completed' && 'line-through opacity-70',
      )}
    >
      <span aria-hidden="true">⚑ </span>Deadline: {project.title}
    </Link>
  );
}

function TaskChip({
  task,
  canDrag,
  taskLink,
}: {
  task: Task;
  canDrag: boolean;
  taskLink: TaskLinkFn;
}) {
  const l = taskLink(task.id);
  const inProgress = task.status === 'in_progress' && !task.done;
  const chip = (
    <Link
      to={l.to}
      state={l.state}
      replace={l.replace}
      draggable={canDrag}
      data-task-link={task.id}
      data-task-chip={task.id}
      data-in-progress={inProgress ? 'true' : undefined}
      aria-label={`Task: ${task.title}${task.done ? ', done' : inProgress ? ', in progress' : ''}`}
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.setData('text/plain', `task:${task.id}`);
        e.dataTransfer.effectAllowed = 'move';
      }}
      className={cn(
        'block truncate rounded-md px-1.5 py-0.5 text-xs font-medium hover:underline',
        inProgress
          ? 'bg-accent-soft text-on-accent-soft ring-1 ring-accent/40'
          : 'bg-plum-soft text-on-plum-soft',
        task.done && 'text-muted line-through',
      )}
    >
      {inProgress && (
        <span
          aria-hidden="true"
          className="mr-1 inline-block size-1.5 rounded-full bg-accent-solid align-middle"
        />
      )}
      {task.title}
    </Link>
  );
  if (task.home !== 'inbox') return chip;
  // a configured, unsent task: the "In Inbox" marker next to it (P13Markers)
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 flex-1">{chip}</span>
      <InInboxMarker id={task.id} title={task.title} />
    </span>
  );
}

/** Drop target props for task chips: a chip dropped on `date` gets that due date. */
function dropProps(
  date: string,
  data: CalendarResponse,
  enabled: boolean,
  onMoveTask: (task: Task, date: string) => void,
) {
  if (!enabled) return {};
  return {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes('text/plain')) e.preventDefault();
    },
    onDrop: (e: DragEvent) => {
      const v = e.dataTransfer.getData('text/plain');
      if (!v.startsWith('task:')) return;
      e.preventDefault();
      const task = data.tasks.find((t) => t.id === v.slice(5));
      if (task && task.dueDate !== date) onMoveTask(task, date);
    },
  };
}

interface DragState {
  id: string;
  mode: 'move' | 'resize';
  x: number;
  y: number;
  col: number;
  deltaMin: number;
  deltaDays: number;
  moved: boolean;
  /** The grid's scrollTop at the start (auto-scroll keeps the drag under the finger). */
  sy: number;
  /** A touch drag (scrolling is blocked while it runs). */
  touch?: boolean;
  /** It began with a long-press (the click that may follow is swallowed). */
  longPress?: boolean;
}

interface CreateState {
  date: string;
  startMin: number;
  endMin: number;
  y: number;
  moved: boolean;
  sy: number;
  /** A touch draft (after a long-press): shown at once, extends by dragging even when narrow. */
  touch?: boolean;
}

/** The draft of a create: the dragged range, or the one-hour default of a touch draft not dragged yet. */
function draftBox(c: CreateState): { top: number; height: number } {
  const a = c.moved ? Math.min(c.startMin, c.endMin) : c.startMin;
  const b = c.moved ? Math.max(c.startMin, c.endMin) : Math.min(c.startMin + 60, 1440);
  return { top: a * PX_PER_MIN, height: (b - a) * PX_PER_MIN };
}

/** The ISO 8601 week number of a `YYYY-MM-DD` date ("Week 52"). */
export function isoWeek(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

/**
 * A segment's whole occurrence moved (whole days and minutes) or resized (its end) by the grid
 * drag: every segment of a multi-day event moves the whole event (2026-12-30).
 */
function nextRange(seg: Segment, deltaMin: number, deltaDays: number, resize: boolean) {
  const shifted = { start: seg.start, end: seg.end };
  if (deltaDays !== 0 && !resize) {
    shifted.start = `${addDays(seg.start.slice(0, 10), deltaDays)}${seg.start.slice(10)}`;
    shifted.end = `${addDays(seg.end.slice(0, 10), deltaDays)}${seg.end.slice(10)}`;
  }
  return movedRange(shifted, deltaMin, resize);
}

/** "Wed" of a date. */
const weekday = (date: string) => formatDay(date).slice(0, 3);
/** The other end of a multi-day segment: "↦ ends Wed 12:45 AM" (first day), "from Tue 5:45 PM". */
function continuation(seg: Segment): string {
  return seg.part === 0
    ? `↦ ends ${nb(`${weekday(seg.end.slice(0, 10))} ${formatTime(seg.end)}`)}`
    : `from ${nb(`${weekday(seg.start.slice(0, 10))} ${formatTime(seg.start)}`)}`;
}

/** A move of an occurrence by whole days (all-day dates keep their length, timed its times). */
function moveByDays(o: Occurrence, days: number): MoveInput {
  const from = targetOf(o);
  return { occurrence: o, from, to: shiftTarget(from, days) };
}

/** The key a moved occurrence has after "All events" (its new start in the event's zone). */
function movedKey(m: MoveInput): string {
  if (m.to.allDay) return m.to.startDate;
  return convertLocal(m.to.start, deviceTimeZone(), m.occurrence.timezone).slice(0, 16);
}

/** A press on an empty spot (no entry, link or button under it). */
const onEmpty = (e: { target: EventTarget }) => !(e.target as Element).closest('button, a');

/** Whether an occurrence matches the event currently open in the editing panel. */
function isEditingOccurrence(
  o: Occurrence,
  editingEventId?: string,
  editingOccurrenceKey?: string,
): boolean {
  if (!editingEventId || o.eventId !== editingEventId) return false;
  return !o.recurring || !editingOccurrenceKey || o.key === editingOccurrenceKey;
}

/** Week and Day: the All day row and the time grid. */
function TimeGrid({
  days,
  data,
  today,
  editingEventId,
  editingOccurrenceKey,
  canDrag,
  canCreate,
  canTouchDrag,
  tapOnly,
  onOpenEvent,
  taskLink,
  onMove,
  onMoveTask,
  onCreate,
}: {
  days: string[];
  data: CalendarResponse;
  today: string;
  editingEventId?: string;
  editingOccurrenceKey?: string;
  canDrag: boolean;
  canCreate: boolean;
  /** Touch: a long-press lifts an event to move or resize it (any width). */
  canTouchDrag: boolean;
  /** Narrow, mouse: a click on empty time creates a one-hour event (no drag). */
  tapOnly: boolean;
  onOpenEvent: (o: Occurrence) => void;
  taskLink: TaskLinkFn;
  onMove: (m: MoveInput) => void;
  onMoveTask: (task: Task, date: string) => void;
  onCreate: (p: EventPrefill) => void;
}) {
  const columnsRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLElement>(null);
  const [drag, setDragState] = useState<DragState | null>(null);
  const [create, setCreateState] = useState<CreateState | null>(null);
  // the latest values for the window listeners (state updaters must stay free of side effects)
  const dragRef = useRef<DragState | null>(null);
  const createRef = useRef<CreateState | null>(null);
  const setDrag = (d: DragState | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const setCreate = (c: CreateState | null) => {
    createRef.current = c;
    setCreateState(c);
  };
  const justDragged = useRef(false);
  // touch (2026-12-29): a long-press lifts an event or starts a draft; the click that follows is
  // swallowed until this time; a lifted event keeps its resize handle until a touch elsewhere
  const suppressClick = useRef(0);
  const [lifted, setLifted] = useState<string | null>(null);
  const [allDayExpanded, setAllDayExpanded] = useState(false);
  // the segments of a multi-day event share the hover (2026-12-30)
  const [hover, setHover] = useState<string | null>(null);
  const { press, pending } = useTouchPress();
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollTopNow = () => scrollRef.current?.scrollTop ?? 0;
  const now = useNowMinutes();
  const panelDraft = usePanelDraft();
  // the new event's draft of the open panel is drawn as the draft frame, apart from the events
  const draftOcc = data.events.find((o) => o.eventId === DRAFT_EVENT_ID);
  const events = data.events.filter((o) => o.eventId !== DRAFT_EVENT_ID);
  const segments = timedSegments(events, days);
  const placed = days.map((d) => layoutDay(segments.filter((s) => s.date === d)));
  const tasksOn = (d: string) => data.tasks.filter((t) => t.dueDate === d);
  const cols = days.length;

  useEffect(() => {
    // start the grid at 7:00
    if (scrollRef.current) scrollRef.current.scrollTop = 7 * HOUR_PX;
  }, []);

  const colAt = (clientX: number): number | null => {
    const rect = columnsRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    return Math.min(cols - 1, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * cols)));
  };

  // the All day row (2026-12-30): create (a click, a drag over days), move and resize by days
  const bandDrag = useDayDrag({
    rootRef: bandRef,
    dayAt: (x) => colAt(x),
    canMouse: canDrag,
    canTouch: canTouchDrag,
    canCreate,
    onCreate: (a, b) => onCreate({ allDay: true, startDate: days[a]!, endDate: days[b]! }),
    onCommit: (d) => {
      const t = dragTarget(d);
      if (t && d.occurrence) onMove({ occurrence: d.occurrence, ...t });
    },
  });
  const creating = !!create || bandDrag.drag?.kind === 'create';
  // while a new create runs, the open panel's draft is not drawn
  const band = bandItems(applyDayDrag(creating ? events : data.events, bandDrag.drag, days), days);
  const draftSegs =
    draftOcc && !draftOcc.allDay && !creating
      ? splitRange(draftOcc, toLocal(draftOcc.startsAt), toLocal(draftOcc.endsAt), days)
      : [];
  useNoTextSelection(!!drag || !!create || !!bandDrag.drag);

  // keyboard moves re-render the entry; `alt` is its id once a series move re-keyed it
  const refocus = useRef<{ eventId: string; occurrence: string; alt?: string } | null>(null);
  const expectKey = (o: Occurrence, key: string) => {
    if (refocus.current?.eventId === o.eventId)
      refocus.current = { ...refocus.current, alt: occurrenceId({ eventId: o.eventId, key }) };
  };
  const commitMove = (seg: Segment, deltaMin: number, deltaDays: number, resize: boolean) => {
    const next = nextRange(seg, deltaMin, deltaDays, resize);
    const from: MoveTarget = { allDay: false, start: seg.start, end: seg.end };
    if (next.start === seg.start && next.end === seg.end) return;
    // after "All events" the occurrence has a new key (its new start in the event's zone)
    expectKey(seg.occurrence, convertLocal(next.start, deviceTimeZone(), seg.occurrence.timezone));
    onMove({ occurrence: seg.occurrence, from, to: { allDay: false, ...next } });
  };

  /** An all-day entry moved by whole days (keyboard). */
  const commitBand = (o: Occurrence, days: number) => {
    const m = moveByDays(o, days);
    expectKey(o, movedKey(m));
    onMove(m);
  };

  const dragAt = (x: number, y: number, fine = false) => {
    const d = dragRef.current;
    if (!d) return;
    const scrolled = scrollTopNow() - d.sy;
    const deltaMin = snap((y - d.y + scrolled) / PX_PER_MIN, fine ? 5 : 15);
    const col = d.mode !== 'resize' ? colAt(x) : null;
    const deltaDays = col === null ? 0 : col - d.col;
    setDrag({
      ...d,
      deltaMin,
      deltaDays,
      moved: d.moved || Math.abs(y - d.y) > 3 || Math.abs(x - d.x) > 3,
    });
  };
  const createAt = (y: number, fine = false) => {
    const c = createRef.current;
    if (!c || (tapOnly && !c.touch)) return;
    const dy = y - c.y + scrollTopNow() - c.sy;
    const endMin = Math.min(1440, Math.max(0, snap(c.startMin + dy / PX_PER_MIN, fine ? 5 : 15)));
    setCreate({ ...c, endMin, moved: c.moved || Math.abs(y - c.y) > 3 });
  };
  // only a drag or draft that really started scrolls the grid (a mouse click near an edge never
  // does; neither does a narrow mouse create, which has no drag)
  const autoScroll =
    (!!drag && (drag.moved || !!drag.touch)) ||
    (!!create && (!!create.touch || (create.moved && !tapOnly)));
  useEdgeAutoScroll(scrollRef, autoScroll, (x, y) => {
    if (dragRef.current) dragAt(x, y);
    else createAt(y);
  });

  useEffect(() => {
    if (!drag) return;
    const onMoveEvt = (e: PointerEvent) => dragAt(e.clientX, e.clientY, e.altKey);
    const onCancel = () => {
      // the browser took the pointer (or the touch was lost): nothing is saved
      setDrag(null);
      setLifted(null);
    };
    const onUp = () => {
      const d = dragRef.current;
      setDrag(null);
      if (d?.touch) {
        if (d.moved || d.longPress) suppressClick.current = Date.now() + 700;
        // a lift released without moving stays lifted (handle shown) until a touch elsewhere
        setLifted(!d.moved ? d.id : null);
        if (!d.moved) return;
      }
      if (d && d.moved) {
        if (!d.touch) justDragged.current = true;
        const seg = segments.find((s) => s.id === d.id);
        if (seg) commitMove(seg, d.deltaMin, d.deltaDays, d.mode === 'resize');
      }
    };
    window.addEventListener('pointermove', onMoveEvt);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMoveEvt);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.id, drag?.mode]);

  // pointer drag on empty time (create)
  useEffect(() => {
    if (!create) return;
    const onMoveEvt = (e: PointerEvent) => createAt(e.clientY, e.altKey);
    const onCancel = () => setCreate(null);
    const onUp = () => {
      const c = createRef.current;
      setCreate(null);
      if (!c) return;
      let a = Math.min(c.startMin, c.endMin);
      let b = Math.max(c.startMin, c.endMin);
      if (!c.moved || a === b) {
        a = c.startMin;
        b = Math.min(c.startMin + 60, 1440);
      }
      onCreate({ allDay: false, start: atMinutes(c.date, a), end: atMinutes(c.date, b) });
    };
    window.addEventListener('pointermove', onMoveEvt);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMoveEvt);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [create?.date, create?.startMin]);

  // touch: once a long-press has fired, the finger drags instead of scrolling (touch-action is
  // fixed at touchstart, so a non-passive touchmove listener cancels the scroll from here on); the
  // long-press must not open the context menu or select text
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const touchDragging = () => !!(dragRef.current?.touch || createRef.current?.touch);
    const onTouchMove = (e: TouchEvent) => {
      if (touchDragging() && e.cancelable) e.preventDefault();
    };
    const onMenu = (e: Event) => {
      if (pending() || touchDragging()) e.preventDefault();
    };
    root.addEventListener('touchmove', onTouchMove, { passive: false });
    root.addEventListener('contextmenu', onMenu);
    return () => {
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('contextmenu', onMenu);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!lifted) return;
    // put down after LIFT_IDLE_MS without a touch on it, so a later swipe cannot move it
    let idle = 0;
    const restart = () => {
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        if (dragRef.current) restart();
        else setLifted(null);
      }, LIFT_IDLE_MS);
    };
    restart();
    // a touch anywhere but the lifted event puts it down
    const drop = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.(`[data-occurrence="${CSS.escape(lifted)}"]`)) setLifted(null);
      else restart();
    };
    // the grid scrolled (not by a drag's auto-scroll): put it down
    const onScroll = () => {
      if (!dragRef.current) setLifted(null);
    };
    const el = scrollRef.current;
    window.addEventListener('pointerdown', drop, true);
    el?.addEventListener('scroll', onScroll);
    return () => {
      window.clearTimeout(idle);
      window.removeEventListener('pointerdown', drop, true);
      el?.removeEventListener('scroll', onScroll);
    };
  }, [lifted]);

  // keyboard moves re-render the entry (another column, a new key after the refetch): focus follows
  useEffect(() => {
    const want = refocus.current;
    if (!want || !columnsRef.current) return;
    const root = columnsRef.current.closest('[data-calendar-grid]') ?? columnsRef.current;
    const active = document.activeElement as HTMLElement | null;
    if (active?.dataset.eventLink === want.eventId) return;
    const el =
      root.querySelector<HTMLElement>(`[data-occurrence="${CSS.escape(want.occurrence)}"]`) ??
      (want.alt
        ? root.querySelector<HTMLElement>(`[data-occurrence="${CSS.escape(want.alt)}"]`)
        : null) ??
      root.querySelector<HTMLElement>(`[data-event-link="${CSS.escape(want.eventId)}"]`);
    el?.focus();
  });
  useEffect(() => {
    // a click anywhere ends the keyboard session
    const clear = (e: PointerEvent) => {
      // answering the scope dialog of that move keeps the session
      if ((e.target as Element | null)?.closest?.('[role="dialog"]')) return;
      refocus.current = null;
    };
    window.addEventListener('pointerdown', clear, true);
    return () => window.removeEventListener('pointerdown', clear, true);
  }, []);
  // the open panel's draft or event comes into view (above the bottom sheet when narrow)
  const revealKey = panelDraft ? JSON.stringify(panelDraft) : '';
  useEffect(() => {
    if (!panelDraft || dragRef.current || createRef.current) return;
    const root = rootRef.current;
    const id = panelDraft.eventId;
    const key = panelDraft.occurrenceKey;
    const el =
      id === 'new'
        ? root?.querySelector<HTMLElement>('[data-testid="create-draft"]')
        : ((key
            ? root?.querySelector<HTMLElement>(`[data-occurrence="${CSS.escape(`${id}|${key}`)}"]`)
            : null) ?? root?.querySelector<HTMLElement>(`[data-event-link="${CSS.escape(id)}"]`));
    if (el) revealInGrid(el);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealKey]);
  const keepFocus = (eventId: string, occurrence: string) => {
    refocus.current = { eventId, occurrence };
  };
  const onBlurEntry = (e: { relatedTarget: EventTarget | null }) => {
    // focus moved elsewhere by the user (not lost by a re-render)
    const to = e.relatedTarget as Element | null;
    // the scope dialog of this move takes focus for a moment: the session goes on
    if (to && !to.closest?.('[role="dialog"]')) refocus.current = null;
  };

  const onBandKey = (o: Occurrence, id: string) => (e: KeyboardEvent) => {
    if (!canDrag || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    keepFocus(o.eventId, id);
    commitBand(o, e.key === 'ArrowLeft' ? -1 : 1);
  };

  const onKey = (seg: Segment) => (e: KeyboardEvent) => {
    if (!canDrag) return;
    const step = e.altKey ? 5 : 15;
    const keys: Record<string, [number, number]> = {
      ArrowUp: [-step, 0],
      ArrowDown: [step, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const k = keys[e.key];
    if (!k) return;
    e.preventDefault();
    keepFocus(seg.occurrence.eventId, seg.id);
    if (e.shiftKey) {
      if (k[0] !== 0) commitMove(seg, k[0], 0, true);
      return;
    }
    commitMove(seg, k[0], k[1], false);
  };

  // the dragged occurrence drawn at its new range: one preview segment per day; the segments
  // shown now keep their elements (the pointer is on one of them) and take the preview's places
  const dragSegs = drag ? segments.filter((s) => s.id === drag.id) : [];
  const previewSegs =
    drag?.moved && dragSegs[0]
      ? splitRange(
          dragSegs[0].occurrence,
          ...((r) => [r.start, r.end] as const)(
            nextRange(dragSegs[0], drag.deltaMin, drag.deltaDays, drag.mode === 'resize'),
          ),
          days,
        )
      : null;
  const extraPreview = previewSegs ? previewSegs.slice(dragSegs.length) : [];

  const preview = (p: Placed): { date: string; top: number; height: number } | null | 'hidden' => {
    if (!previewSegs || drag?.id !== p.id) return null;
    const pv = previewSegs[dragSegs.findIndex((s) => s.date === p.date)];
    if (!pv) return 'hidden';
    return {
      date: pv.date,
      top: pv.startMin * PX_PER_MIN,
      height: Math.max(15, pv.endMin - pv.startMin) * PX_PER_MIN,
    };
  };

  const block = (p: Placed) => {
    const o = p.occurrence;
    const past = p.date < today || (p.date === now.date && p.endMin <= now.minutes);
    const pvAny = preview(p);
    const hidden = pvAny === 'hidden';
    const pv = pvAny === 'hidden' ? null : pvAny;
    const isLifted = lifted === p.id;
    const isEditing = isEditingOccurrence(o, editingEventId, editingOccurrenceKey);
    const multi = p.parts > 1;
    const last = p.part === p.parts - 1;
    const pos = {
      top: `${pv ? pv.top : p.startMin * PX_PER_MIN}px`,
      height: `${Math.max(pv ? pv.height : (p.endMin - p.startMin) * PX_PER_MIN, 18)}px`,
      left: pv ? '0%' : `${(p.col / p.cols) * 100}%`,
      width: pv ? '100%' : `${100 / p.cols}%`,
      ...(pv && pv.date !== p.date
        ? { transform: `translateX(${(days.indexOf(pv.date) - days.indexOf(p.date)) * 100}%)` }
        : {}),
    };
    const unsent = o.home === 'inbox';
    // a single event keeps its element when moved within the day (its key is its start); the
    // later days of a multi-day event have their own
    const key = `${o.recurring ? p.id : o.eventId}${p.part > 0 ? `@${p.part}` : ''}`;
    const chip = (
      // eslint-disable-next-line no-restricted-syntax -- raw button: row target
      <button
        key={key}
        type="button"
        data-event-link={o.eventId}
        data-occurrence={p.id}
        data-editing={isEditing ? 'true' : undefined}
        data-segment={multi ? `${p.part + 1}/${p.parts}` : undefined}
        onBlur={onBlurEntry}
        aria-describedby={canDrag ? 'calendar-drag-help' : undefined}
        onPointerEnter={multi ? () => setHover(p.id) : undefined}
        onPointerLeave={multi ? () => setHover(null) : undefined}
        onClick={(e) => {
          if (justDragged.current || Date.now() < suppressClick.current) {
            justDragged.current = false;
            e.preventDefault();
            return;
          }
          setLifted(null);
          onOpenEvent(o);
        }}
        onKeyDown={onKey(p)}
        onPointerDown={(e: ReactPointerEvent) => {
          const touch = e.pointerType === 'touch';
          if (!(touch ? canTouchDrag : canDrag) || e.button !== 0) return;
          const mode = (e.target as HTMLElement).closest('[data-resize]') ? 'resize' : 'move';
          e.stopPropagation();
          const start = (longPress: boolean) =>
            setDrag({
              id: p.id,
              mode,
              x: e.clientX,
              y: e.clientY,
              sy: scrollTopNow(),
              col: days.indexOf(p.date),
              deltaMin: 0,
              deltaDays: 0,
              moved: false,
              ...(touch ? { touch, longPress } : {}),
            });
          // touch: a lifted event drags at once, any other waits for the long-press
          if (!touch || isLifted) start(false);
          else
            press(e, () => {
              setLifted(p.id);
              start(true);
            });
        }}
        style={pos}
        className={cn(
          'absolute overflow-hidden rounded-md border px-1.5 py-0.5 text-left text-xs hover:z-10 focus:z-10',
          unsent && 'pr-14',
          past
            ? 'border-border-card bg-plum-soft text-on-plum-soft'
            : 'border-primary/20 bg-primary-soft text-on-primary-soft',
          isEditing &&
            'z-10 shadow-md ring-2 ring-primary ring-offset-1 ring-offset-surface-raised',
          // the days of a multi-day event read as one: square inner edges, a shared hover
          multi && p.part > 0 && 'rounded-t-none',
          multi && !last && 'rounded-b-none',
          multi && hover === p.id && 'z-10 ring-1 ring-primary',
          pv && 'z-20 opacity-80 shadow-lg',
          hidden && 'invisible',
          canDrag && 'cursor-grab',
          (canDrag || canTouchDrag) && 'select-none',
          // lifted: raised, and touch-none so the next touch on it drags instead of scrolling
          isLifted && 'z-20 touch-none shadow-lg ring-2 ring-primary',
        )}
      >
        <span className="flex items-center gap-1 font-semibold">
          {o.recurring && <Repeat aria-hidden="true" className="size-3 shrink-0" />}
          <span className="truncate">
            {o.title}
            <span className="sr-only">,</span>
          </span>
        </span>
        <span className="block truncate">
          {!multi ? (
            <>
              {formatTime(p.start)}
              <span className="sr-only"> – {formatTime(p.end)}</span>
            </>
          ) : p.part === 0 ? (
            <>
              {formatTime(p.start)} <span data-continuation="">{continuation(p)}</span>
            </>
          ) : (
            <>
              <span data-continuation="">{continuation(p)}</span>
              <span className="sr-only">
                {' '}
                – {nb(`${weekday(p.end.slice(0, 10))} ${formatTime(p.end)}`)}
              </span>
            </>
          )}
        </span>
        {(canDrag || isLifted) && last && (
          <span
            aria-hidden="true"
            data-resize="true"
            data-testid={isLifted ? 'resize-handle' : undefined}
            className={cn(
              'absolute inset-x-0 bottom-0 cursor-ns-resize',
              isLifted ? 'flex h-4 items-end justify-center pb-0.5' : 'h-1.5',
            )}
          >
            {isLifted && <span className="h-1 w-8 rounded-full bg-primary" />}
          </span>
        )}
      </button>
    );
    if (!unsent) return chip;
    // the "In Inbox" link over the chip's corner: a sibling, never inside the button
    return (
      <Fragment key={key}>
        {chip}
        <span
          style={pos}
          className={cn('pointer-events-none absolute z-10', hidden && 'invisible')}
        >
          <InInboxMarker
            compact
            id={o.eventId}
            title={o.title}
            className="pointer-events-auto absolute top-0.5 right-1"
          />
        </span>
      </Fragment>
    );
  };

  /** A frame without an element of its own: the new event's draft, a preview's extra day. */
  const frame = (s: Segment, testId: string | undefined, k: string) => (
    <div
      key={k}
      aria-hidden="true"
      data-testid={testId}
      className={cn(
        'pointer-events-none absolute inset-x-0.5 rounded-md',
        testId
          ? 'z-10 bg-primary/20 ring-1 ring-primary'
          : 'z-20 bg-primary-soft opacity-80 shadow-lg',
      )}
      style={{
        top: s.startMin * PX_PER_MIN,
        height: Math.max(18, (s.endMin - s.startMin) * PX_PER_MIN),
      }}
    />
  );

  const template = { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` };
  // All-day strip row limit (#20): up to 4 rows, or 3 rows + "+N" expander; "^" collapses back
  const dayDeadlines = (d: string) => data.projects.filter((p) => p.deadline === d);
  const allDayOverflows = days.some(
    (d) =>
      band.filter((b) => b.from <= d && b.to >= d).length +
        dayDeadlines(d).length +
        tasksOn(d).length >
      4,
  );
  const visibleBand =
    !allDayExpanded && allDayOverflows && band.length > 3 ? band.slice(0, 3) : band;

  return (
    <div
      ref={rootRef}
      data-calendar-grid
      data-calendar-surface
      className="touch-pan-x touch-pan-y rounded-xl border border-border-card bg-surface-raised select-none [-webkit-touch-callout:none]"
    >
      {canDrag && (
        <p id="calendar-drag-help" className="sr-only">
          Arrow keys move by 15 minutes or one day; Shift with up or down changes the length.
        </p>
      )}
      {canDrag && (
        <p id="calendar-band-help" className="sr-only">
          Left and right arrow keys move by one day.
        </p>
      )}
      <div className="flex border-b border-border">
        <div className="w-14 shrink-0" />
        <div className="grid flex-1" style={template}>
          {days.map((d) => (
            <div
              key={d}
              className={cn(
                'border-l border-border px-1 py-1 text-center text-xs',
                d === today ? 'font-semibold text-primary' : 'text-muted',
              )}
            >
              {formatDay(d)}
            </div>
          ))}
        </div>
      </div>
      <section ref={bandRef} aria-label="All day" className="flex border-b border-border">
        <div className="flex w-14 shrink-0 flex-col items-end justify-between px-1 py-1 text-right text-xs text-muted">
          <span>All day</span>
          {allDayExpanded && allDayOverflows && (
            <Button
              variant="ghost"
              size="icon"
              type="button"
              data-allday-collapse=""
              aria-label="Collapse all-day strip"
              className="size-6 text-muted hover:text-ink"
              onClick={() => setAllDayExpanded(false)}
            >
              <ChevronUp aria-hidden="true" className="size-3.5" />
            </Button>
          )}
        </div>
        <div
          data-allday-row=""
          className={cn('grid flex-1 gap-y-0.5 py-1', canCreate && 'cursor-cell')}
          style={template}
          onPointerDown={bandDrag.pressEmpty}
          onClick={bandDrag.clickEmpty}
        >
          {visibleBand.map((b) => {
            const span = {
              gridColumn: `${days.indexOf(b.from) + 1} / ${days.indexOf(b.to) + 2}`,
            };
            if (b.occurrence.eventId === DRAFT_EVENT_ID)
              return (
                <div
                  key="draft"
                  aria-hidden="true"
                  data-testid="create-draft"
                  style={span}
                  className="pointer-events-none mx-0.5 h-5 rounded bg-primary/20 ring-1 ring-primary"
                />
              );
            const dragged = bandDrag.drag?.id === b.id;
            const handles = canDrag || canTouchDrag;
            const isEditing = isEditingOccurrence(
              b.occurrence,
              editingEventId,
              editingOccurrenceKey,
            );
            return (
              <div
                key={b.occurrence.recurring ? b.id : b.occurrence.eventId}
                style={span}
                className="relative mx-0.5 flex min-w-0"
              >
                {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                <button
                  type="button"
                  data-event-link={b.occurrence.eventId}
                  data-occurrence={b.id}
                  data-editing={isEditing ? 'true' : undefined}
                  aria-describedby={canDrag ? 'calendar-band-help' : undefined}
                  onBlur={onBlurEntry}
                  onKeyDown={onBandKey(b.occurrence, b.id)}
                  onPointerDown={(e: ReactPointerEvent) =>
                    bandDrag.pressEntry(e, b.occurrence, b.id)
                  }
                  onClick={(e) => {
                    if (bandDrag.swallow()) {
                      e.preventDefault();
                      return;
                    }
                    onOpenEvent(b.occurrence);
                  }}
                  className={cn(
                    'relative min-w-0 flex-1 truncate rounded bg-primary-soft px-1.5 py-0.5 text-left text-xs text-on-primary-soft ring-1 ring-primary/20 select-none',
                    b.startsBefore && 'rounded-l-none',
                    b.endsAfter && 'rounded-r-none',
                    canDrag && 'cursor-grab',
                    b.occurrence.home === 'inbox' && 'pr-16',
                    isEditing &&
                      'z-10 shadow-md ring-2 ring-primary ring-offset-1 ring-offset-surface-raised',
                    dragged && bandDrag.drag?.moved && 'z-20 opacity-80 shadow-lg',
                    dragged &&
                      bandDrag.drag?.touch &&
                      'relative z-20 shadow-lg ring-2 ring-primary',
                  )}
                >
                  {handles && !b.startsBefore && (
                    <span
                      aria-hidden="true"
                      data-resize="start"
                      className="absolute inset-y-0 left-0 w-2 cursor-ew-resize"
                    />
                  )}
                  {b.occurrence.title}
                  <span className="sr-only">, all day</span>
                  {handles && !b.endsAfter && (
                    <span
                      aria-hidden="true"
                      data-resize="end"
                      className="absolute inset-y-0 right-0 w-2 cursor-ew-resize"
                    />
                  )}
                </button>
                {b.occurrence.home === 'inbox' && (
                  <InInboxMarker
                    compact
                    id={b.occurrence.eventId}
                    title={b.occurrence.title}
                    className="absolute top-1/2 right-1 -translate-y-1/2"
                  />
                )}
              </div>
            );
          })}
          {days.map((d, i) => {
            const totalBand = band.filter((b) => b.from <= d && b.to >= d).length;
            const shownBand = visibleBand.filter((b) => b.from <= d && b.to >= d).length;
            const dayItems = [
              ...dayDeadlines(d).map((p) => ({
                key: `deadline:${p.id}`,
                node: <DeadlineChip project={p} />,
              })),
              ...tasksOn(d).map((t) => ({
                key: t.id,
                node: <TaskChip task={t} canDrag={canDrag} taskLink={taskLink} />,
              })),
            ];
            const totalInCol = totalBand + dayItems.length;
            const collapseCol = !allDayExpanded && totalInCol > 4;
            const limit = collapseCol ? Math.max(0, 3 - shownBand) : dayItems.length;
            const shownItems = dayItems.slice(0, limit);
            const hiddenCount = collapseCol ? totalInCol - (shownBand + shownItems.length) : 0;
            return (
              <ul
                key={d}
                aria-label={plain(`Tasks ${formatDay(d)}`)}
                data-drop-date={d}
                style={{ gridColumn: `${i + 1} / ${i + 2}` }}
                className="flex min-h-6 flex-col gap-0.5 px-0.5"
                {...dropProps(d, data, canDrag, onMoveTask)}
              >
                {shownItems.map((item) => (
                  <li key={item.key}>{item.node}</li>
                ))}
                {hiddenCount > 0 && (
                  <li>
                    {/* eslint-disable-next-line no-restricted-syntax -- raw button: compact expander */}
                    <button
                      type="button"
                      data-allday-expand=""
                      aria-label={`Show ${hiddenCount} more all-day items`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setAllDayExpanded(true);
                      }}
                      className="w-full rounded-md px-1.5 py-0.5 text-left text-xs font-medium text-primary hover:bg-primary-soft"
                    >
                      +{hiddenCount}
                    </button>
                  </li>
                )}
              </ul>
            );
          })}
        </div>
      </section>
      <div ref={scrollRef} className="max-h-[70dvh] overflow-y-auto">
        <div className="flex">
          <div className="w-14 shrink-0" aria-hidden="true">
            {Array.from({ length: 24 }, (_, h) => (
              <div
                key={h}
                style={{ height: HOUR_PX }}
                className="pr-1 text-right text-xs text-muted"
              >
                {h === 0 ? '' : formatTime(atMinutes('2000-01-01', h * 60))}
              </div>
            ))}
          </div>
          <div ref={columnsRef} className="relative grid flex-1" style={template}>
            {days.map((d, i) => (
              <div
                key={d}
                role="group"
                aria-label={plain(formatDay(d))}
                data-date={d}
                onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
                  if (!canCreate || e.button !== 0 || e.target !== e.currentTarget) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const startMin = Math.min(
                    1425,
                    Math.max(0, Math.floor((e.clientY - rect.top) / PX_PER_MIN / 15) * 15),
                  );
                  const begin = (touch: boolean) =>
                    setCreate({
                      date: d,
                      startMin,
                      endMin: startMin,
                      y: e.clientY,
                      sy: scrollTopNow(),
                      moved: false,
                      ...(touch ? { touch } : {}),
                    });
                  // touch: a tap does nothing, a long-press starts a draft at the slot
                  if (e.pointerType === 'touch') press(e, () => begin(true));
                  else begin(false);
                }}
                className={cn('relative border-l border-border', canCreate && 'cursor-crosshair')}
                style={{
                  height: 24 * HOUR_PX,
                  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--color-border) ${HOUR_PX - 1}px, var(--color-border) ${HOUR_PX}px)`,
                }}
              >
                {placed[i]!.map(block)}
                {extraPreview
                  .filter((s) => s.date === d)
                  .map((s) => frame(s, undefined, `preview@${s.part}`))}
                {/* the open panel's new event: the frame stays and follows the panel */}
                {draftSegs
                  .filter((s) => s.date === d)
                  .map((s) => frame(s, 'create-draft', `draft@${s.part}`))}
                {create && create.date === d && (create.moved || create.touch) && (
                  <div
                    aria-hidden="true"
                    data-testid="create-draft"
                    className="pointer-events-none absolute inset-x-0.5 rounded-md bg-primary/20 ring-1 ring-primary"
                    style={draftBox(create)}
                  />
                )}
                {d === now.date && (
                  <div
                    role="presentation"
                    data-testid="now-line"
                    className="pointer-events-none absolute inset-x-0 z-30 border-t-2 border-danger"
                    style={{ top: now.minutes * PX_PER_MIN }}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Month bars: the height of one lane and the top of the first one inside a week row (px). */
const LANE_PX = 22;
const BAR_PX = 20;
const BARS_TOP_PX = 27;

/**
 * Month: six weeks of day cells. All-day events are bars across their days (continuing on the
 * next week's row), timed events one entry per covered day, then deadlines and task chips (chips
 * drag to another day). A click on a day creates an all-day event there, a drag over days one
 * over the range; bars and entries move by days, a bar's edges resize it (2026-12-30).
 */
function MonthGrid({
  days,
  month,
  data,
  today,
  editingEventId,
  editingOccurrenceKey,
  canDrag,
  canCreate,
  canTouchDrag,
  onOpenEvent,
  taskLink,
  onMove,
  onMoveTask,
  onCreate,
}: {
  days: string[];
  month: string;
  data: CalendarResponse;
  today: string;
  editingEventId?: string;
  editingOccurrenceKey?: string;
  canDrag: boolean;
  canCreate: boolean;
  canTouchDrag: boolean;
  onOpenEvent: (o: Occurrence) => void;
  taskLink: TaskLinkFn;
  onMove: (m: MoveInput) => void;
  onMoveTask: (task: Task, date: string) => void;
  onCreate: (p: EventPrefill) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, w) =>
    days.slice(w * 7, w * 7 + 7),
  );
  /** The day under a pointer: its week row by height, its column by width. */
  const dayAt = (x: number, y: number): number | null => {
    const els = rows.current.slice(0, weeks.length);
    let r = els.findIndex((el) => !!el && y < el.getBoundingClientRect().bottom);
    if (r === -1) r = els.length - 1;
    const rect = els[r]?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    return r * 7 + Math.min(6, Math.max(0, Math.floor(((x - rect.left) / rect.width) * 7)));
  };
  const dd = useDayDrag({
    rootRef,
    dayAt,
    canMouse: canDrag,
    canTouch: canTouchDrag,
    canCreate,
    onCreate: (a, b) => onCreate({ allDay: true, startDate: days[a]!, endDate: days[b]! }),
    onCommit: (d) => {
      const t = dragTarget(d);
      if (t && d.occurrence) onMove({ occurrence: d.occurrence, ...t });
    },
  });
  useNoTextSelection(!!dd.drag);
  const base =
    dd.drag?.kind === 'create'
      ? data.events.filter((o) => o.eventId !== DRAFT_EVENT_ID)
      : data.events;
  // the dragged entry stays where it is (faded; the pointer is on it), its preview is a ghost
  const events = applyDayDrag(base, dd.drag, days);
  const dragId = dd.drag && dd.drag.kind !== 'create' && dd.drag.moved ? dd.drag.id : undefined;
  const timed = timedSegments(base, days);
  const ghosts = dragId ? timedSegments(events, days).filter((s) => s.id === dragId) : [];
  const entryClass = (id: string) =>
    cn(
      dragId === id && 'opacity-40',
      dd.drag?.id === id && dd.drag.touch && 'relative z-20 shadow-lg ring-2 ring-primary',
    );
  const open = (o: Occurrence) => (e: { preventDefault: () => void }) => {
    if (dd.swallow()) {
      e.preventDefault();
      return;
    }
    onOpenEvent(o);
  };
  const handles = canDrag || canTouchDrag;

  return (
    <div
      ref={rootRef}
      data-calendar-surface
      data-month-grid
      className="touch-pan-x touch-pan-y overflow-hidden rounded-xl border border-border-card bg-surface-raised select-none [-webkit-touch-callout:none]"
    >
      <div className="grid grid-cols-7">
        {days.slice(0, 7).map((d) => (
          <div
            key={`h-${d}`}
            className="border-b border-border px-1 py-1 text-center text-xs text-muted"
          >
            {formatDay(d).slice(0, 3)}
          </div>
        ))}
      </div>
      {weeks.map((week, w) => {
        const bars = lanedBars(events, week);
        // the dragged bar's own element, where it was
        const held = dragId ? lanedBars(base, week).filter((b) => b.id === dragId) : [];
        const lanes = bars.reduce((n, b) => Math.max(n, b.lane + 1), 0);
        return (
          <div
            key={week[0]}
            ref={(el) => {
              rows.current[w] = el;
            }}
            data-week-row={w}
            className="relative grid grid-cols-7"
          >
            {week.map((d) => (
              <div
                key={d}
                role="group"
                aria-label={plain(formatDay(d))}
                data-drop-date={d}
                onPointerDown={(e) => {
                  if (onEmpty(e)) dd.pressEmpty(e);
                }}
                onClick={dd.clickEmpty}
                className={cn(
                  'flex min-h-24 min-w-0 flex-col gap-0.5 border-t border-l border-border p-1',
                  d.slice(0, 7) !== month && 'bg-surface-raised/50',
                  canCreate && 'cursor-cell',
                )}
                {...dropProps(d, data, canDrag, onMoveTask)}
              >
                <span
                  className={cn(
                    'h-5 self-end text-xs leading-5',
                    d === today
                      ? 'rounded-full bg-primary px-1.5 font-semibold text-on-primary'
                      : 'text-muted',
                  )}
                >
                  {Number(d.slice(8, 10))}
                </span>
                {/* room for the week's bars (drawn over the cells) */}
                {lanes > 0 && <div aria-hidden="true" style={{ height: lanes * LANE_PX - 2 }} />}
                {timed
                  .filter((s) => s.date === d)
                  .sort((a, b) => a.startMin - b.startMin)
                  .map((seg) => {
                    const o = seg.occurrence;
                    const k = `${seg.id}@${seg.part}`;
                    if (o.eventId === DRAFT_EVENT_ID)
                      return (
                        <div
                          key={k}
                          aria-hidden="true"
                          data-testid="create-draft"
                          className="truncate rounded bg-primary/20 px-1 text-xs ring-1 ring-primary"
                        >
                          {formatTime(seg.start)} {o.title}
                        </div>
                      );
                    const isEditing = isEditingOccurrence(o, editingEventId, editingOccurrenceKey);
                    return (
                      <div key={k} className="relative flex min-w-0">
                        {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                        <button
                          type="button"
                          data-event-link={o.eventId}
                          data-occurrence={seg.id}
                          data-editing={isEditing ? 'true' : undefined}
                          onPointerDown={(e: ReactPointerEvent) => dd.pressEntry(e, o, seg.id)}
                          onClick={open(o)}
                          className={cn(
                            'min-w-0 flex-1 truncate rounded bg-primary-soft px-1 text-left text-xs text-on-primary-soft',
                            canDrag && 'cursor-grab',
                            o.home === 'inbox' && 'pr-14',
                            isEditing &&
                              'z-10 shadow-md ring-2 ring-primary ring-offset-1 ring-offset-surface-raised',
                            entryClass(seg.id),
                          )}
                        >
                          {seg.part === 0 ? (
                            <span className="font-normal">{formatTime(seg.start)} </span>
                          ) : (
                            <span aria-hidden="true">↦ </span>
                          )}
                          {o.title}
                          <span className="sr-only">
                            {seg.parts === 1
                              ? ` until ${formatTime(seg.end)}`
                              : seg.part === 0
                                ? ` until ${nb(`${weekday(seg.end.slice(0, 10))} ${formatTime(seg.end)}`)}`
                                : `, from ${nb(`${weekday(seg.start.slice(0, 10))} ${formatTime(seg.start)}`)}`}
                          </span>
                        </button>
                        {o.home === 'inbox' && (
                          <InInboxMarker
                            compact
                            id={o.eventId}
                            title={o.title}
                            className="absolute top-1/2 right-0.5 -translate-y-1/2"
                          />
                        )}
                      </div>
                    );
                  })}
                {ghosts
                  .filter((s) => s.date === d)
                  .map((s) => (
                    <div
                      key={`ghost@${s.part}`}
                      aria-hidden="true"
                      data-testid="drag-preview"
                      className="pointer-events-none truncate rounded bg-primary-soft px-1 text-xs text-on-primary-soft shadow-lg"
                    >
                      {s.part === 0 ? `${formatTime(s.start)} ` : '↦ '}
                      {s.occurrence.title}
                    </div>
                  ))}
                {data.projects
                  .filter((p) => p.deadline === d)
                  .map((p) => (
                    <DeadlineChip key={`deadline:${p.id}`} project={p} />
                  ))}
                {data.tasks
                  .filter((t) => t.dueDate === d)
                  .map((t) => (
                    <TaskChip key={t.id} task={t} canDrag={canDrag} taskLink={taskLink} />
                  ))}
              </div>
            ))}
            <div className="pointer-events-none absolute inset-x-0" style={{ top: BARS_TOP_PX }}>
              {[
                ...bars.map((b) => ({ b, ghost: b.id === dragId })),
                ...held.map((b) => ({ b, ghost: false })),
              ].map(({ b, ghost }) => {
                const o = b.occurrence;
                const left = week.indexOf(b.from);
                const span = week.indexOf(b.to) - left + 1;
                const style = {
                  left: `${(left / 7) * 100}%`,
                  width: `${(span / 7) * 100}%`,
                  top: b.lane * LANE_PX,
                  height: BAR_PX,
                };
                if (o.eventId === DRAFT_EVENT_ID || ghost)
                  return (
                    <div
                      key={ghost ? 'ghost' : 'draft'}
                      aria-hidden="true"
                      data-testid={ghost ? 'drag-preview' : 'create-draft'}
                      style={style}
                      className="absolute px-0.5"
                    >
                      <div
                        className={cn(
                          'h-full truncate rounded px-1.5 text-xs leading-5',
                          ghost
                            ? 'bg-primary-soft text-on-primary-soft shadow-lg'
                            : 'bg-primary/20 ring-1 ring-primary',
                        )}
                      >
                        {ghost ? o.title : null}
                      </div>
                    </div>
                  );
                const isEditing = isEditingOccurrence(o, editingEventId, editingOccurrenceKey);
                return (
                  <div
                    key={`${o.recurring ? b.id : o.eventId}`}
                    style={style}
                    className="pointer-events-auto absolute flex px-0.5"
                  >
                    {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                    <button
                      type="button"
                      data-event-link={o.eventId}
                      data-occurrence={b.id}
                      data-editing={isEditing ? 'true' : undefined}
                      data-month-bar=""
                      onPointerDown={(e: ReactPointerEvent) => dd.pressEntry(e, o, b.id)}
                      onClick={open(o)}
                      className={cn(
                        'relative min-w-0 flex-1 truncate rounded bg-primary-soft px-1.5 text-left text-xs leading-5 text-on-primary-soft',
                        b.startsBefore && 'rounded-l-none',
                        b.endsAfter && 'rounded-r-none',
                        canDrag && 'cursor-grab',
                        o.home === 'inbox' && 'pr-14',
                        isEditing &&
                          'z-10 shadow-md ring-2 ring-primary ring-offset-1 ring-offset-surface-raised',
                        entryClass(b.id),
                      )}
                    >
                      {handles && !b.startsBefore && (
                        <span
                          aria-hidden="true"
                          data-resize="start"
                          className="absolute inset-y-0 left-0 w-2 cursor-ew-resize"
                        />
                      )}
                      {o.title}
                      <span className="sr-only">, all day</span>
                      {handles && !b.endsAfter && (
                        <span
                          aria-hidden="true"
                          data-resize="end"
                          className="absolute inset-y-0 right-0 w-2 cursor-ew-resize"
                        />
                      )}
                    </button>
                    {o.home === 'inbox' && (
                      <InInboxMarker
                        compact
                        id={o.eventId}
                        title={o.title}
                        className="absolute top-1/2 right-1 -translate-y-1/2"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Narrow: the days as a list (agenda-like), no drag. */
function ListView({
  days,
  data,
  editingEventId,
  editingOccurrenceKey,
  onOpenEvent,
  taskLink,
  onCreateDay,
}: {
  days: string[];
  data: CalendarResponse;
  editingEventId?: string;
  editingOccurrenceKey?: string;
  onOpenEvent: (o: Occurrence) => void;
  taskLink: TaskLinkFn;
  onCreateDay?: (date: string) => void;
}) {
  const band = bandItems(data.events, days);
  const timed = timedSegments(data.events, days);
  return (
    <div className="flex flex-col gap-4">
      {days.map((d) => {
        const allDay = band.filter((b) => b.from <= d && b.to >= d);
        const segs = timed.filter((s) => s.date === d).sort((a, b) => a.startMin - b.startMin);
        const tasks = data.tasks.filter((t) => t.dueDate === d);
        const empty = allDay.length + segs.length + tasks.length === 0;
        return (
          <section key={d} aria-label={plain(formatDay(d))}>
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-heading">{formatDay(d)}</h3>
              {onCreateDay && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={plain(`New event on ${formatDay(d)}`)}
                  onClick={() => onCreateDay(d)}
                >
                  <Plus aria-hidden="true" />
                </Button>
              )}
            </div>
            {empty ? (
              <p className="text-sm text-muted">Nothing planned.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
                {allDay.map((b) => {
                  const isEditing = isEditingOccurrence(
                    b.occurrence,
                    editingEventId,
                    editingOccurrenceKey,
                  );
                  return (
                    <li
                      key={b.id}
                      className={cn(
                        'flex min-h-11 items-center gap-3 px-3 py-2 text-sm',
                        isEditing && 'bg-primary-soft text-on-primary-soft',
                      )}
                    >
                      <span className="w-24 shrink-0 text-xs text-muted">All day</span>
                      {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                      <button
                        type="button"
                        data-event-link={b.occurrence.eventId}
                        data-editing={isEditing ? 'true' : undefined}
                        className="min-w-0 flex-1 truncate text-left hover:underline"
                        onClick={() => onOpenEvent(b.occurrence)}
                      >
                        {b.occurrence.title}
                      </button>
                      {b.occurrence.home === 'inbox' && (
                        <InInboxMarker id={b.occurrence.eventId} title={b.occurrence.title} />
                      )}
                    </li>
                  );
                })}
                {segs.map((s) => {
                  const isEditing = isEditingOccurrence(
                    s.occurrence,
                    editingEventId,
                    editingOccurrenceKey,
                  );
                  return (
                    <li
                      key={`${s.id}@${s.part}`}
                      className={cn(
                        'flex min-h-11 items-center gap-3 px-3 py-2 text-sm',
                        isEditing && 'bg-primary-soft text-on-primary-soft',
                      )}
                    >
                      <span className="w-24 shrink-0 text-xs tabular-nums text-muted">
                        {/* a multi-day event: its part of the day and where it continues */}
                        {s.parts === 1
                          ? formatRange(formatTime(s.start), formatTime(s.end))
                          : s.part === 0
                            ? `${formatTime(s.start)} ${continuation(s)}`
                            : continuation(s)}
                      </span>
                      {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                      <button
                        type="button"
                        data-event-link={s.occurrence.eventId}
                        data-editing={isEditing ? 'true' : undefined}
                        className="min-w-0 flex-1 truncate text-left hover:underline"
                        onClick={() => onOpenEvent(s.occurrence)}
                      >
                        {s.occurrence.title}
                      </button>
                      {s.occurrence.home === 'inbox' && (
                        <InInboxMarker id={s.occurrence.eventId} title={s.occurrence.title} />
                      )}
                    </li>
                  );
                })}
                {tasks.map((t) => (
                  <li key={t.id} className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm">
                    <span className="w-24 shrink-0 text-xs text-muted">Task</span>
                    <div className="min-w-0 flex-1">
                      <TaskChip task={t} canDrag={false} taskLink={taskLink} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
