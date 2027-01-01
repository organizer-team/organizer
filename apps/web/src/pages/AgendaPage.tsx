import { nb } from '../lib/format.ts';
import { InInboxMarker } from '../components/item/InInboxMarker.tsx';
import { OverdueButton } from '../components/task/OverdueReschedule.tsx';
import {
  inboxEntryLabel,
  type AgendaDeadline,
  type AgendaEvent,
  type AgendaItem,
  type AgendaRoutineCompletion,
  type AgendaTask,
} from '@organizer/shared';
import { Check, Flag, Plus, Repeat, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agendaPrefsKey,
  defaultAgendaFilters,
  parseAgendaFilters,
  useAgenda,
  type AgendaFilters,
  type AgendaKinds,
} from '../api/agenda.ts';
import { documentPath, useCreateDocument } from '../api/documents.ts';
import { useCaptureEntry } from '../api/inbox.ts';
import { homeChipLabel, useFolderActions } from '../api/storage.ts';
import { useMe, useSpaces } from '../api/hooks.ts';
import { itemsOf, useAreasList, useMembers, useProjectsList } from '../api/para.ts';
import { useFormerMembers } from '../api/people.ts';
import { useQuickCheck } from '../api/tasks.ts';
import {
  CANT_UNDO,
  isUndoable,
  lastCompletionQuery,
  taskQuery,
  useUndoCompletion,
} from '../api/completions.ts';
import { useApi } from '../api/context.tsx';
import { Tooltip } from '../components/ui/tooltip.tsx';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { AskDateDialog } from '../components/task/AskDateDialog.tsx';
import {
  eventPanelUrl,
  PanelLayout,
  panelUrl,
  usePanelLink,
} from '../components/task/PanelLayout.tsx';
import { ContainerDialog } from '../components/ContainerDialogs.tsx';
import { CaptureDialog } from '../components/inbox/classify.tsx';
import { NameDialog } from '../components/storage/pickers.tsx';
import { ActionMenu, ActionMenuItem } from '../components/ui/menus.tsx';
import { Button, HeaderAction } from '../components/ui/button.tsx';
import { Sheet } from '../components/ui/sheet.tsx';
import {
  formatDateShort,
  formatTime24,
  formatWeekdayDateShort,
  getDateTimeFormat,
  todayLocal,
  useDateTimeFormat,
} from '../lib/dates.ts';
import { useListPrefs } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { useMediaQuery } from '../lib/sidebar.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { rowControl, rowPadX, rowTap, rowTarget } from '../components/ui/row.tsx';
import { FilterBar, type ActiveFilter } from '../components/ui/filter-sheet.tsx';
import { addDays, msUntilMidnight } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { useOptionalSendTo } from '../components/SendToProvider.tsx';
import type { SendableItem } from '../lib/send-to.ts';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { PageHeader } from './PageHeader.tsx';
import { Checkbox, FieldButton } from '../components/ui/field.tsx';

// The Agenda (plan section 5, step 5; NV-13, NV-14; WAgenda.dc.html): Now, Overdue, Today, Tomorrow
// from the agenda API in the device zone; rows in three parts (time, marker and title, meta); the
// filters panel (Show, Tasks assigned to, Projects & areas, done / past / tomorrow; per device and
// space); task checkboxes with Undo, event rows opening the event panel.

export function AgendaPage() {
  useDocumentTitle('Agenda');
  useDateTimeFormat();
  const { spaceId = '' } = useParams();
  const base = `/s/${spaceId}/agenda`;
  return (
    <PanelLayout base={base}>
      <AgendaContent key={spaceId} base={base} />
    </PanelLayout>
  );
}

/** Today's local date; changes at the device's midnight (the Agenda re-queries). */
export function useToday(): string {
  const [today, setToday] = useState(todayLocal);
  useEffect(() => {
    const id = window.setTimeout(() => setToday(todayLocal()), msUntilMidnight());
    return () => window.clearTimeout(id);
  }, [today]);
  return today;
}

// ------------------------------------------------------------------------------ date formats

const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);
function dateParts(date: string, opts: Intl.DateTimeFormatOptions) {
  const parts = new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' }).formatToParts(
    utcDate(date),
  );
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  return { weekday: get('weekday'), day: get('day'), month: get('month') };
}

/** "Tuesday 22 December" (dmy), "Tuesday December 22" (mdy), or "Tuesday 2026-12-22" (iso). */
export function longDate(date: string): string {
  const { dateFormat } = getDateTimeFormat();
  const p = dateParts(date, { weekday: 'long', day: 'numeric', month: 'long' });
  if (dateFormat === 'iso') return nb(`${p.weekday} ${date}`);
  if (dateFormat === 'mdy') return nb(`${p.weekday} ${p.month} ${p.day}`);
  return nb(`${p.weekday} ${p.day} ${p.month}`);
}

/** "Tue 22 Dec" / "Tue Dec 22" / "Tue 2026-12-22" (section headings, shown upper case). */
export function headingDate(date: string): string {
  return formatWeekdayDateShort(date);
}

/** "18 Dec" / "Dec 18" / "2026-12-18" (an overdue row's date). */
export function shortDate(date: string): string {
  return formatDateShort(date);
}

/** Local time of an instant in the device zone, respecting `timeFormat` (`24h` or `12h`). */
export const clock = (at: string | number) => formatTime24(at);

function AgendaContent({ base }: { base: string }) {
  useDateTimeFormat();
  const { spaceId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const canEdit = useCanEdit(spaceId);
  const spaces = useSpaces();
  const spaceName = spaces.data?.find((s) => s.id === spaceId)?.name ?? '';
  const today = useToday();
  const nowMs = useNowMs();
  const [capturing, setCapturing] = useState(false);
  const [newContainer, setNewContainer] = useState<'project' | 'area' | null>(null);
  const [newFolder, setNewFolder] = useState(false);
  const captureEntry = useCaptureEntry(spaceId);
  const createDocument = useCreateDocument(spaceId);
  const folderActions = useFolderActions(spaceId);
  const newTask = () => {
    if (!canEdit) return;
    void navigate(panelUrl(base, 'new'), { state: { panel: true, dueDate: today } });
  };
  const newEvent = () => {
    if (!canEdit) return;
    void navigate(eventPanelUrl(base, 'new'), { state: { panel: true } });
  };
  const newDocument = () => {
    if (!canEdit || createDocument.isPending) return;
    const from = { path: `${location.pathname}${location.search}`, label: 'Back' };
    createDocument.mutate(
      {},
      {
        onSuccess: (d) =>
          void navigate(documentPath(spaceId, d.id), { state: { from, focusTitle: true } }),
      },
    );
  };
  const [filters, setFilters] = useListPrefs<AgendaFilters>(
    agendaPrefsKey(spaceId),
    parseAgendaFilters,
  );
  const agenda = useAgenda(spaceId, filters, today);
  const quick = useQuickCheck(spaceId);
  // re-query when the next timed event of today starts or ends (Now and the muted past rows change)
  const ends = useMemo(() => {
    const d = agenda.data;
    if (!d) return [];
    return [...d.now, ...d.today]
      .filter((it) => it.kind === 'event' && !it.allDay)
      .flatMap((it) => {
        const e = it as { startsAt: string; endsAt: string };
        // a start fills Now, an end empties it and mutes the row
        return [Date.parse(e.startsAt), Date.parse(e.endsAt)];
      });
  }, [agenda.data]);
  const { refetch } = agenda;
  useEffect(() => {
    const now = Date.now();
    const next = ends.filter((e) => e > now).sort((a, b) => a - b)[0];
    if (next === undefined) return;
    const id = window.setTimeout(() => void refetch(), next - now + 1000);
    return () => window.clearTimeout(id);
  }, [ends, refetch]);
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  // the filters panel is persistent from 1280 px, else an overlay opened by "Filters"; it is
  // mounted (and loads members, projects and areas) only while it is visible
  const wide = useMediaQuery('(min-width: 1280px)');
  // below 600 px: the shared Filters bar and bottom sheet
  const narrow = useNarrow();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButton = useRef<HTMLButtonElement | null>(null);
  const closeFilters = () => {
    setFiltersOpen(false);
    filtersButton.current?.focus();
  };
  const activeCount = activeAgendaFilters(filters);
  const panel = <AgendaFiltersPanel spaceId={spaceId} filters={filters} onChange={setFilters} />;
  const data = agenda.data;
  const doneBy = useDoneByName(spaceId, data);
  const rowProps = { spaceId, canEdit, taskLink, eventLink, onCheck: quick.check, nowMs, doneBy };
  const empty =
    data &&
    data.now.length === 0 &&
    data.overdue.length === 0 &&
    data.today.length === 0 &&
    data.tomorrow.length === 0;
  const tomorrow = addDays(today, 1);

  return (
    <Page width="wide">
      <PageHeader
        title="Agenda"
        subtitle={longDate(today)}
        subtitleInline
        actions={
          canEdit && (
            <ActionMenu
              label="New"
              align="end"
              trigger={
                <HeaderAction aria-label="Add">
                  <Plus aria-hidden="true" />
                </HeaderAction>
              }
            >
              <ActionMenuItem onSelect={() => setCapturing(true)}>Capture</ActionMenuItem>
              <ActionMenuItem onSelect={newTask}>Task</ActionMenuItem>
              <ActionMenuItem onSelect={newDocument}>Document</ActionMenuItem>
              <ActionMenuItem onSelect={newEvent}>Event</ActionMenuItem>
              <ActionMenuItem onSelect={() => setNewContainer('project')}>Project</ActionMenuItem>
              <ActionMenuItem onSelect={() => setNewContainer('area')}>Area</ActionMenuItem>
              <ActionMenuItem onSelect={() => setNewFolder(true)}>Folder</ActionMenuItem>
            </ActionMenu>
          )
        }
      />

      <div className="flex items-start gap-8">
        <div className="min-w-0 max-w-[760px] flex-1">
          {narrow && (
            <FilterBar
              className="mb-4"
              resultLabel="Show results"
              onReset={() => setFilters(defaultAgendaFilters)}
              sections={[
                {
                  kind: 'custom',
                  id: 'agenda',
                  label: 'Agenda',
                  content: (
                    <AgendaFiltersPanel
                      bare
                      spaceId={spaceId}
                      filters={filters}
                      onChange={setFilters}
                    />
                  ),
                  chips: agendaFilterChips(filters, setFilters),
                },
              ]}
            />
          )}
          {!wide && !narrow && (
            <div className="mb-4">
              <Button
                ref={filtersButton}
                variant="secondary"
                size="sm"
                aria-haspopup="dialog"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen(true)}
              >
                <SlidersHorizontal aria-hidden="true" />
                Filters
                {activeCount > 0 && (
                  <span className="rounded-full bg-primary-soft px-1.5 text-xs text-on-primary-soft">
                    {activeCount}
                  </span>
                )}
              </Button>
            </div>
          )}

          {agenda.isPending ? (
            <p aria-busy="true" className="py-8 text-center text-muted">
              Loading…
            </p>
          ) : agenda.isError && !data ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <p>Couldn’t load the agenda.</p>
              <Button variant="secondary" onClick={() => void agenda.refetch()}>
                Retry
              </Button>
            </div>
          ) : data ? (
            <div className="flex flex-col gap-[18px]">
              {empty && (
                <p className="px-4 py-2 text-muted max-[600px]:px-0">Nothing planned for today.</p>
              )}
              {data.now.length > 0 && (
                <NowCard events={data.now} eventLink={eventLink} nowMs={nowMs} />
              )}
              {data.overdue.length > 0 && (
                <Section
                  label="Overdue"
                  title="Overdue"
                  tone="text-danger"
                  footer={
                    data.overdueTotal > data.overdue.length ? (
                      <Link
                        to={`/s/${spaceId}/tasks`}
                        className="text-sm text-muted underline-offset-4 hover:underline"
                      >
                        {data.overdueTotal - data.overdue.length} more
                      </Link>
                    ) : null
                  }
                >
                  {data.overdue.map((i) => (
                    <AgendaRow
                      key={`overdue-${i.kind}-${i.id}`}
                      item={i}
                      section="overdue"
                      {...rowProps}
                    />
                  ))}
                </Section>
              )}
              {!empty && (
                <Section
                  label="Today"
                  title={`Today · ${headingDate(today)}`}
                  tone="text-ink"
                  footer={data.truncated.today ? <Truncated /> : null}
                  emptyText="Nothing else today."
                >
                  {withNowLine(data.today, nowMs).map((i) =>
                    i === NOW_LINE ? (
                      <NowLine key="now-line" nowMs={nowMs} />
                    ) : (
                      <AgendaRow
                        key={`today-${rowKey(i)}`}
                        item={i}
                        section="today"
                        {...rowProps}
                      />
                    ),
                  )}
                </Section>
              )}
              {filters.showTomorrow && !empty && (
                <Section
                  label="Tomorrow"
                  title={`Tomorrow · ${headingDate(tomorrow)}`}
                  tone="text-muted"
                  footer={data.truncated.tomorrow ? <Truncated /> : null}
                  emptyText="Nothing planned for tomorrow."
                >
                  {data.tomorrow.map((i) => (
                    <AgendaRow
                      key={`tomorrow-${rowKey(i)}`}
                      item={i}
                      section="tomorrow"
                      {...rowProps}
                    />
                  ))}
                </Section>
              )}
              <p className="px-4 text-[13px] text-muted max-[600px]:px-0">
                That’s everything up to tomorrow.{' '}
                <Link
                  to={`/s/${spaceId}/calendar`}
                  className="text-primary underline underline-offset-4"
                >
                  Open Calendar
                </Link>
              </p>
            </div>
          ) : null}
        </div>
        {wide && (
          <aside
            aria-label="Filters"
            className="sticky top-0 w-[300px] shrink-0 rounded-[14px] border border-border-card bg-surface-raised p-[18px]"
          >
            {panel}
          </aside>
        )}
      </div>
      {!wide && !narrow && filtersOpen && (
        <FiltersSheet onClose={closeFilters}>{panel}</FiltersSheet>
      )}

      <AskDateDialog task={quick.asking} onClose={quick.cancel} onConfirm={quick.confirm} />
      <CaptureDialog
        open={capturing}
        spaceName={spaceName}
        saving={captureEntry.isPending}
        onClose={() => setCapturing(false)}
        onSave={(v) =>
          captureEntry.mutateAsync({ title: v.title, text: v.text }).then((e) => {
            setCapturing(false);
            showToast(`Saved “${inboxEntryLabel(e)}” to the Inbox`);
          })
        }
      />
      {spaceId && (
        <ContainerDialog
          kind={newContainer ?? 'project'}
          spaceId={spaceId}
          open={newContainer !== null}
          defaultDeadline={newContainer === 'project' ? today : undefined}
          onOpenChange={(o) => !o && setNewContainer(null)}
        />
      )}
      <NameDialog
        open={newFolder}
        title="New folder"
        label="Folder name"
        submitLabel="Create"
        onClose={() => setNewFolder(false)}
        onSubmit={(name) => {
          setNewFolder(false);
          folderActions.create.mutate({ parentId: null, title: name });
        }}
      />
    </Page>
  );
}

const rowKey = (i: AgendaItem) =>
  i.kind === 'event' ? `event-${i.id}-${i.key}-${i.dayIndex}` : `${i.kind}-${i.id}`;

/** The current time, re-read every 30 s (NOW, "ends in", the Now status and line). */
function useNowMs(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/**
 * "by you" / "by <name>" of a completion: me, a current member, a former member, else "someone".
 * The member lists load only when a done row was completed by someone else.
 */
function useDoneByName(spaceId: string, data: ReturnType<typeof useAgenda>['data']) {
  const meId = useMe().data?.id;
  const others = useMemo(() => {
    if (!data || !meId) return false;
    return [...data.today, ...data.tomorrow].some(
      (i) =>
        (i.kind === 'task' || i.kind === 'routine_completion') &&
        i.done &&
        i.completedBy !== null &&
        i.completedBy !== meId,
    );
  }, [data, meId]);
  const members = useMembers(spaceId, others);
  const former = useFormerMembers(spaceId, others);
  return (userId: string | null): string => {
    if (userId !== null && userId === meId) return 'you';
    const m =
      members.data?.find((x) => x.userId === userId) ??
      former.data?.find((x) => x.userId === userId);
    return m?.name ?? 'someone';
  };
}

/** "ends in 30 min", "ends in 1 h 5 min" (rounded up to the minute). */
export function endsInText(endsAt: string, nowMs: number): string {
  const min = Math.max(1, Math.ceil((Date.parse(endsAt) - nowMs) / 60_000));
  if (min < 60) return `ends in ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `ends in ${h} h${m > 0 ? ` ${m} min` : ''}`;
}

/** Where a row lives (the right meta): its first project or area, else its home (Inbox, Tasks, …). */
export function locationOf(item: AgendaItem): string | null {
  if (item.links[0]) return item.links[0].title;
  if (item.kind === 'project_deadline') return null;
  // a task in Tasks or an event in the Calendar is where its kind lives: no home chip (2026-12-29)
  return homeChipLabel(item.home, item.kind === 'event' ? 'calendar' : 'tasks');
}

/** NOW (WAgenda.dc.html): a highlighted card per current event: time, time left, place, location. */
function NowCard({
  events,
  eventLink,
  nowMs,
}: {
  events: AgendaEvent[];
  eventLink: PanelLinkFn;
  nowMs: number;
}) {
  return (
    <section aria-label="Now">
      <h2 className="mb-2 flex items-center gap-2 text-xs font-bold tracking-wider text-on-accent-soft uppercase">
        <span aria-hidden="true" className="size-2 rounded-full bg-accent-solid" />
        Now · {clock(nowMs)}
      </h2>
      <ul className="flex flex-col gap-2">
        {events.map((e) => {
          const l = eventLink(e.id, e.recurring ? e.key : undefined);
          const where = locationOf(e);
          return (
            <li
              key={`now-${e.id}-${e.key}`}
              className={cn(
                'flex gap-3.5 rounded-[14px] border border-accent/30 bg-accent-soft px-[18px] py-4 text-on-accent-soft max-[600px]:px-2.5',
                rowTap,
                'hover:bg-accent-soft',
              )}
            >
              <span aria-hidden="true" className="w-1 shrink-0 rounded-sm bg-accent-solid" />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <Link
                  to={l.to}
                  state={l.state}
                  replace={l.replace}
                  data-event-link={e.id}
                  className={cn('truncate text-[17px] font-semibold hover:underline', rowTarget)}
                >
                  {e.title}
                </Link>
                <span className="text-sm">
                  {eventTimeText(e)} · {endsInText(e.endsAt, nowMs)}
                  {e.location ? ` · ${e.location}` : ''}
                </span>
              </span>
              {where && <span className="hidden self-center text-[13px] md:inline">{where}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Truncated() {
  return <p className="text-xs text-muted">Only the first 200 entries are shown.</p>;
}

function Section({
  label,
  title,
  tone,
  footer,
  emptyText,
  children,
}: {
  label: string;
  title: string;
  tone: string;
  footer?: ReactNode;
  emptyText?: string;
  children: ReactNode[];
}) {
  return (
    <section aria-label={label}>
      <h2 className={cn('mb-2 text-xs font-semibold tracking-wider uppercase', tone)}>{title}</h2>
      {children.length === 0 ? (
        <p className="px-4 text-sm text-muted max-[600px]:px-0">{emptyText}</p>
      ) : (
        <ul className="@container/list flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border-card bg-surface-raised">
          {children}
        </ul>
      )}
      {footer && <div className="mt-2">{footer}</div>}
    </section>
  );
}

const NOW_LINE = Symbol('now-line');

/**
 * Today's rows with the NOW line where the current time falls: after the all-day rows and the timed
 * events and completions that started or happened by now, before the later ones and the open tasks.
 * Open `in_progress` tasks are pinned directly against the NOW line.
 */
export function withNowLine(items: AgendaItem[], nowMs: number): (AgendaItem | typeof NOW_LINE)[] {
  const timeOf = (i: AgendaItem): number => {
    if (i.kind === 'event') return i.allDay || i.dayCount > 1 ? -Infinity : Date.parse(i.startsAt);
    if (i.kind === 'project_deadline') return -Infinity;
    if (i.kind === 'routine_completion') return Date.parse(i.completedAt);
    return i.done && i.completedAt ? Date.parse(i.completedAt) : Infinity;
  };
  if (items.length === 0) return [];
  const isInProgress = (i: AgendaItem) =>
    i.kind === 'task' && i.status === 'in_progress' && !i.done;
  const inProgress = items.filter(isInProgress);
  const rest = items.filter((i) => !isInProgress(i));
  const at = rest.findIndex((i) => timeOf(i) > nowMs);
  const index = at === -1 ? rest.length : at;
  return [...rest.slice(0, index), NOW_LINE, ...inProgress, ...rest.slice(index)];
}

function NowLine({ nowMs }: { nowMs: number }) {
  return (
    <li
      aria-label="Now"
      className={cn('flex h-6 items-center gap-2', rowPadX)}
      data-now-line="true"
    >
      <span className="text-[11px] font-bold text-accent-solid">NOW {clock(nowMs)}</span>
      <span aria-hidden="true" className="h-0.5 flex-1 bg-accent-solid" />
    </li>
  );
}

type PanelLinkFn = ReturnType<typeof usePanelLink>;
type SectionKind = 'overdue' | 'today' | 'tomorrow';

interface RowProps {
  spaceId: string;
  canEdit: boolean;
  taskLink: PanelLinkFn;
  eventLink: PanelLinkFn;
  onCheck: ReturnType<typeof useQuickCheck>['check'];
  nowMs: number;
  doneBy: (userId: string | null) => string;
  section: SectionKind;
}

function AgendaRow(props: RowProps & { item: AgendaItem }) {
  const { item } = props;
  if (item.kind === 'task') return <TaskRow {...props} task={item} />;
  if (item.kind === 'event') return <EventRow {...props} event={item} />;
  if (item.kind === 'routine_completion') return <CompletionRow {...props} completion={item} />;
  return <DeadlineRow {...props} deadline={item} />;
}

const meta = (...parts: (string | null | false | undefined)[]) =>
  parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ');

/**
 * The parts of a row (WAgenda.dc.html): time column, marker, title, markers, meta. One line while
 * the list is at least 36 rem wide (2026-12-29: time 92 + marker 18 + title 16 rem + gaps and
 * padding ≈ 30 rem, the rest for the meta); narrower two lines like the Inbox rows (a container
 * query on the list `list`): the marker (a task's checkbox) and the title (two lines); under the
 * title the time (an event's leads line 1 instead), the markers and the meta.
 */
function RowShell({
  time,
  late,
  muted,
  inProgress,
  marker,
  title,
  metaText,
  extra,
  hasExtra = false,
  timeFirst = false,
  timeNode,
  ...rest
}: {
  time: string;
  /** Replaces the time text (the Overdue section's reschedule button). */
  timeNode?: ReactNode;
  late?: boolean;
  muted?: boolean;
  inProgress?: boolean;
  marker: ReactNode;
  title: ReactNode;
  metaText: string;
  'data-ended'?: string;
  /** Markers (repeat, In Inbox): after the title on one line, on line 2 otherwise. */
  extra?: ReactNode;
  hasExtra?: boolean;
  /** Two lines: the time leads line 1 (event rows) instead of starting line 2. */
  timeFirst?: boolean;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent<HTMLLIElement>) => void;
  onDragEnd?: () => void;
  onFocusCapture?: () => void;
  onMouseEnter?: () => void;
}) {
  const timeText = (
    <span
      data-part="time"
      className={cn(
        'shrink-0 text-[13px] font-medium tabular-nums @min-[36rem]/list:w-[92px] @min-[36rem]/list:[grid-area:time]',
        timeFirst && 'pt-0.5 [grid-area:time]',
        late ? 'text-danger' : 'text-muted',
      )}
    >
      {timeNode ?? time}
    </span>
  );
  const timeOnLine2 = !timeFirst && !!time;
  return (
    <li
      data-in-progress={inProgress ? 'true' : undefined}
      className={cn(
        'grid items-start gap-x-3 py-2',
        timeFirst
          ? "grid-cols-[auto_auto_minmax(0,1fr)] [grid-template-areas:'time_lead_main'_'._._line2']"
          : "grid-cols-[auto_minmax(0,1fr)] [grid-template-areas:'lead_main'_'._line2']",
        "@min-[36rem]/list:min-h-[50px] @min-[36rem]/list:grid-cols-[92px_18px_minmax(16rem,1fr)_auto_minmax(0,max-content)] @min-[36rem]/list:items-center @min-[36rem]/list:gap-x-3.5 @min-[36rem]/list:[grid-template-areas:'time_lead_main_extra_meta']",
        rowPadX,
        rowTap,
        inProgress && 'border-l-3 border-l-accent-solid bg-accent-soft/40',
        muted && 'text-muted',
      )}
      {...rest}
    >
      {timeFirst && timeText}
      {/* no time: an empty time cell on one line, nothing on two */}
      {!timeFirst && !time && (
        <span
          data-part="time"
          className="hidden @min-[36rem]/list:block @min-[36rem]/list:[grid-area:time]"
        />
      )}
      {/* two lines: a 44 px hit area around the 18 px checkbox (the label toggles it), as on Tasks */}
      <label
        data-check-area=""
        className={cn(
          'flex min-h-6 shrink-0 items-center justify-center [grid-area:lead]',
          '-m-[13px] p-[13px] @min-[36rem]/list:m-0 @min-[36rem]/list:w-[18px] @min-[36rem]/list:p-0',
          rowControl,
          muted && 'opacity-60',
        )}
      >
        {marker}
      </label>
      <span className="flex min-w-0 items-center gap-1.5 [grid-area:main]">{title}</span>
      {(timeOnLine2 || hasExtra || metaText) && (
        <span
          data-part="line2"
          className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] [grid-area:line2] @min-[36rem]/list:contents"
        >
          {timeOnLine2 && timeText}
          {hasExtra && (
            <span className="flex items-center gap-1.5 @min-[36rem]/list:[grid-area:extra]">
              {extra}
            </span>
          )}
          {metaText && (
            <span
              data-part="meta"
              className="text-muted @min-[36rem]/list:truncate @min-[36rem]/list:text-right @min-[36rem]/list:[grid-area:meta]"
            >
              {metaText}
            </span>
          )}
        </span>
      )}
    </li>
  );
}

/** A row title: two lines at most, one line in one-line rows (`list` ≥ 36 rem). */
const TITLE_LINES =
  'line-clamp-2 w-fit max-w-full @min-[36rem]/list:line-clamp-1 @min-[36rem]/list:break-all';

const repeatIcon = (
  <Repeat role="img" aria-label="Repeats" className="size-3.5 shrink-0 text-muted" />
);

function TaskRow({
  task,
  canEdit,
  taskLink,
  onCheck,
  section,
  doneBy,
  spaceId,
}: RowProps & { task: AgendaTask }) {
  const l = taskLink(task.id);
  const sendTo = useOptionalSendTo();
  const sendable: SendableItem = {
    type: 'task',
    id: task.id,
    title: task.title,
    version: task.version,
    home: task.home,
    folderId: null,
    date: task.dueDate,
  };
  // The query cache notifies a tick later, so without this React restores the controlled checkbox
  // to the old `checked` right after the click (a one-tick untick); it flips in the click's own
  // event and follows the cached row again as soon as that changes (the flip, a refetch, a rollback).
  const [local, setLocal] = useState<{ row: AgendaTask; done: boolean } | null>(null);
  if (local !== null && local.row !== task) setLocal(null);
  const checked = local !== null && local.row === task ? local.done : task.done;
  const time = task.done
    ? task.completedAt
      ? clock(task.completedAt)
      : ''
    : !task.dueDate
      ? ''
      : section === 'overdue'
        ? shortDate(task.dueDate)
        : section === 'today'
          ? 'Today'
          : '';
  const status = task.done && task.completedAt ? `Done by ${doneBy(task.completedBy)}` : null;
  const link = (
    <Link
      to={l.to}
      state={l.state}
      replace={l.replace}
      data-task-link={task.id}
      className={cn(
        'min-w-0 text-[15px] hover:underline',
        TITLE_LINES,
        rowTarget,
        task.done && 'text-muted line-through',
      )}
    >
      {task.title}
    </Link>
  );
  const inProgress = task.status === 'in_progress' && !task.done;
  const extra = (
    <>
      {inProgress && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-on-accent-soft">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-accent-solid" />
          In progress
        </span>
      )}
      {task.isRoutine && repeatIcon}
      {task.home === 'inbox' && (
        <InInboxMarker id={task.id} title={task.title} className={rowControl} />
      )}
    </>
  );
  return (
    <RowShell
      time={time}
      inProgress={inProgress}
      timeNode={
        // one tap reschedules an overdue task (2026-12-30)
        section === 'overdue' && canEdit && !task.done && task.dueDate ? (
          <OverdueButton
            spaceId={spaceId}
            task={{ id: task.id, version: task.version, dueDate: task.dueDate }}
            className={rowControl}
          >
            {time}
          </OverdueButton>
        ) : undefined
      }
      late={section === 'overdue'}
      marker={
        canEdit ? (
          <Checkbox
            className="size-[18px] accent-primary"
            checked={checked}
            aria-label={`Done: ${task.title}`}
            onChange={() => {
              setLocal({ row: task, done: !task.done });
              void onCheck({
                id: task.id,
                title: task.title,
                status: task.status,
                done: task.done,
                version: task.version,
              });
            }}
          />
        ) : (
          <span className="sr-only">{task.done ? 'Done' : 'Not done'}</span>
        )
      }
      title={link}
      extra={extra}
      hasExtra={inProgress || task.isRoutine || task.home === 'inbox'}
      metaText={meta(status, locationOf(task))}
      draggable={canEdit}
      onDragStart={(e) => sendTo?.startDrag([sendable], e)}
      onDragEnd={() => sendTo?.endDrag()}
    />
  );
}

/** The time column of an event: "09:00–09:30", "All day", or the multi-day part of the day. */
export function eventTimeText(e: AgendaEvent): string {
  if (e.allDay) return 'All day';
  const start = clock(e.startsAt);
  const end = clock(e.endsAt);
  if (e.dayCount > 1) {
    if (e.dayIndex === 1) return `From ${start}`;
    if (e.dayIndex === e.dayCount) return `Until ${end}`;
    return 'All day';
  }
  return `${start}–${end}`;
}

/** "Now" while a timed occurrence of one day is in progress. */
const isNow = (e: AgendaEvent, nowMs: number) =>
  !e.allDay &&
  e.dayCount === 1 &&
  !e.ended &&
  Date.parse(e.startsAt) <= nowMs &&
  nowMs < Date.parse(e.endsAt);

function EventRow({ event, canEdit, eventLink, nowMs }: RowProps & { event: AgendaEvent }) {
  const l = eventLink(event.id, event.recurring ? event.key : undefined);
  const sendTo = useOptionalSendTo();
  const sendable: SendableItem = {
    type: 'event',
    id: event.id,
    title: event.title,
    version: 1,
    home: event.home,
    folderId: null,
    date: event.startsAt.slice(0, 10),
  };
  const now = isNow(event, nowMs);
  // no colour is stored for projects and areas yet: the default event colour (the current one
  // in the accent colour, an ended one muted)
  const bar = event.ended ? 'bg-border-strong' : now ? 'bg-accent-solid' : 'bg-on-plum-soft';
  // two lines (2026-12-29): the time and the title (two lines at most) on line 1; the repeat and
  // Inbox markers and the meta under the title
  const extra = (
    <>
      {event.recurring && repeatIcon}
      {event.home === 'inbox' && (
        <InInboxMarker id={event.id} title={event.title} className={rowControl} />
      )}
    </>
  );
  return (
    <RowShell
      data-ended={event.ended ? 'true' : undefined}
      muted={event.ended}
      time={eventTimeText(event)}
      marker={
        <span aria-hidden="true" data-part="bar" className={cn('h-[26px] w-1 rounded-sm', bar)} />
      }
      title={
        <>
          <Link
            to={l.to}
            state={l.state}
            replace={l.replace}
            data-event-link={event.id}
            className={cn('min-w-0 text-[15px] hover:underline', TITLE_LINES, rowTarget)}
          >
            {event.title}
          </Link>
        </>
      }
      extra={extra}
      hasExtra={event.recurring || event.home === 'inbox'}
      draggable={canEdit}
      onDragStart={(e) => sendTo?.startDrag([sendable], e)}
      onDragEnd={() => sendTo?.endDrag()}
      timeFirst
      metaText={meta(
        event.ended ? 'Ended' : now ? 'Now' : null,
        event.dayCount > 1 && `Day ${event.dayIndex} of ${event.dayCount}`,
        locationOf(event),
      )}
    />
  );
}

const completedMark =
  'flex size-[18px] items-center justify-center rounded-[5px] bg-primary text-on-primary';

/**
 * The check mark of a routine completion (editors): a button that undoes it. The task and its latest
 * completion are read on hover or focus (and again on click); once known and not undoable (not the
 * latest, or the task changed since) it is disabled with the reason.
 */
export function UndoCompletionMark({
  title,
  undoable,
  pending = false,
  onPrefetch,
  onUndo,
}: {
  title: string;
  /** null: not known yet. */
  undoable: boolean | null;
  pending?: boolean;
  onPrefetch?: () => void;
  onUndo: () => void;
}) {
  const hintId = useId();
  const blocked = undoable === false;
  const button = (
    <Button
      variant={null}
      size={null}
      aria-label={`Undo completion of ${title}`}
      aria-disabled={blocked || pending ? 'true' : undefined}
      aria-describedby={blocked ? hintId : undefined}
      onPointerEnter={onPrefetch}
      onFocus={onPrefetch}
      onClick={() => {
        if (blocked || pending) return;
        onUndo();
      }}
      className={cn(
        completedMark,
        '[&_svg]:size-3',
        blocked || pending ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:opacity-80',
      )}
    >
      <Check aria-hidden="true" className="size-3" />
      {blocked && (
        <span id={hintId} className="sr-only">
          {CANT_UNDO}
        </span>
      )}
    </Button>
  );
  // always inside the Tooltip (closed unless blocked), so the button is not remounted and keeps focus
  return (
    <Tooltip label={CANT_UNDO} disabled={!blocked}>
      {button}
    </Tooltip>
  );
}

function CompletionMark({
  completion,
  spaceId,
}: {
  completion: AgendaRoutineCompletion;
  spaceId: string;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const undoCompletion = useUndoCompletion(spaceId);
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  const taskQ = useQuery({ ...taskQuery(api, completion.taskId), enabled: armed });
  const lastQ = useQuery({ ...lastCompletionQuery(api, completion.taskId), enabled: armed });
  const known = armed && taskQ.data !== undefined && lastQ.data !== undefined;
  const undoable = known
    ? isUndoable(taskQ.data, lastQ.data.entries[0] ?? null, completion.id)
    : null;
  const undo = async () => {
    setPending(true);
    setArmed(true);
    try {
      const [task, page] = await Promise.all([
        // always read fresh on click: the undo is decided on the server's current state
        qc.fetchQuery({ ...taskQuery(api, completion.taskId), staleTime: 0 }),
        qc.fetchQuery({ ...lastCompletionQuery(api, completion.taskId), staleTime: 0 }),
      ]);
      if (!isUndoable(task, page.entries[0] ?? null, completion.id)) {
        showToast(CANT_UNDO, { tone: 'error' });
        return;
      }
      await undoCompletion(completion.taskId, completion.id, task.version);
    } catch {
      showUpdateFailed();
    } finally {
      setPending(false);
    }
  };
  return (
    <UndoCompletionMark
      title={completion.title}
      undoable={undoable}
      pending={pending}
      onPrefetch={() => setArmed(true)}
      onUndo={() => void undo()}
    />
  );
}

function CompletionRow({
  completion,
  canEdit,
  taskLink,
  doneBy,
}: RowProps & { completion: AgendaRoutineCompletion }) {
  const { spaceId = '' } = useParams();
  const l = taskLink(completion.taskId);
  return (
    <RowShell
      time={clock(completion.completedAt)}
      marker={
        canEdit ? (
          <CompletionMark completion={completion} spaceId={spaceId} />
        ) : (
          <span role="img" aria-label="Completed" className={completedMark}>
            <Check aria-hidden="true" className="size-3" />
          </span>
        )
      }
      title={
        <>
          <Link
            to={l.to}
            state={l.state}
            replace={l.replace}
            className={cn(
              'min-w-0 truncate text-[15px] text-muted line-through hover:underline',
              rowTarget,
            )}
          >
            {completion.title}
          </Link>
          {repeatIcon}
        </>
      }
      metaText={meta(`Done by ${doneBy(completion.completedBy)}`, locationOf(completion))}
    />
  );
}

function DeadlineRow({ deadline, section }: RowProps & { deadline: AgendaDeadline }) {
  const { spaceId = '' } = useParams();
  return (
    <RowShell
      time={section === 'overdue' ? shortDate(deadline.deadline) : ''}
      late={section === 'overdue'}
      marker={<Flag role="img" aria-label="Project deadline" className="size-4 text-accent" />}
      title={
        <Link
          to={`/s/${spaceId}/projects/${deadline.id}`}
          className={cn(
            'min-w-0 truncate text-[15px] hover:underline',
            rowTarget,
            deadline.status === 'completed' && 'text-muted line-through',
          )}
        >
          {deadline.title}
        </Link>
      }
      metaText={meta('Project deadline', deadline.links[0]?.title)}
    />
  );
}

/** How many filter groups differ from the defaults (the Filters button's count). */
export function activeAgendaFilters(f: AgendaFilters): number {
  const d = defaultAgendaFilters;
  return (
    (f.kinds.tasks && f.kinds.events && f.kinds.deadlines ? 0 : 1) +
    (f.assignees ? 1 : 0) +
    (f.links ? 1 : 0) +
    (f.showDone === d.showDone ? 0 : 1) +
    (f.showPast === d.showPast ? 0 : 1) +
    (f.showTomorrow === d.showTomorrow ? 0 : 1)
  );
}

/** The active Agenda filters as chips (the narrow Filters bar), one per group that differs. */
export function agendaFilterChips(
  f: AgendaFilters,
  onChange: (f: Partial<AgendaFilters>) => void,
): ActiveFilter[] {
  const d = defaultAgendaFilters;
  const chips: ActiveFilter[] = [];
  const kinds = KIND_LABELS.filter(([k]) => f.kinds[k]).map(([, l]) => l);
  if (kinds.length < KIND_LABELS.length)
    chips.push({
      key: 'kinds',
      label: `Show: ${kinds.join(', ')}`,
      onRemove: () => onChange({ kinds: d.kinds }),
    });
  if (f.assignees)
    chips.push({
      key: 'assignees',
      label: `Assigned to: ${f.assignees.length} selected`,
      onRemove: () => onChange({ assignees: null }),
    });
  if (f.links)
    chips.push({
      key: 'links',
      label: `Projects & areas: ${f.links.length} selected`,
      onRemove: () => onChange({ links: null }),
    });
  if (f.showDone !== d.showDone)
    chips.push({
      key: 'done',
      label: 'Done tasks hidden',
      onRemove: () => onChange({ showDone: d.showDone }),
    });
  if (f.showPast !== d.showPast)
    chips.push({
      key: 'past',
      label: 'Past events hidden',
      onRemove: () => onChange({ showPast: d.showPast }),
    });
  if (f.showTomorrow !== d.showTomorrow)
    chips.push({
      key: 'tomorrow',
      label: 'Tomorrow hidden',
      onRemove: () => onChange({ showTomorrow: d.showTomorrow }),
    });
  return chips;
}

const KIND_LABELS: [keyof AgendaKinds, string][] = [
  ['tasks', 'Tasks'],
  ['events', 'Events'],
  ['deadlines', 'Project deadlines'],
];

/**
 * The filters panel (WAgenda.dc.html `aside`): Show (Tasks, Events, Project deadlines; at least
 * one), Tasks assigned to (Me, the other members, Unassigned, former members), Projects & areas
 * (All or picked), Show done tasks / past events / tomorrow, Reset; stored per device and space.
 * Persistent on the right from 1280 px, else in an overlay sheet opened by the Filters button.
 */
export function AgendaFiltersPanel({
  spaceId,
  filters,
  onChange,
  bare = false,
}: {
  spaceId: string;
  filters: AgendaFilters;
  onChange: (f: Partial<AgendaFilters>) => void;
  /** Inside the narrow Filters sheet: no heading and Reset of its own (the sheet has them). */
  bare?: boolean;
}) {
  const id = useId();
  const meId = useMe().data?.id;
  const members = useMembers(spaceId, true);
  const former = useFormerMembers(spaceId, true);
  const subhead = 'mb-2 text-xs font-semibold tracking-wider text-muted uppercase';

  // Tasks assigned to: every entry ticked = everyone (null)
  const people: { token: string; label: string; former?: boolean }[] = [
    { token: 'me', label: 'Me' },
    ...(members.data ?? [])
      .filter((m) => m.userId !== meId)
      .map((m) => ({ token: m.userId, label: m.name })),
    { token: 'unassigned', label: 'Unassigned' },
    ...(former.data ?? []).map((m) => ({
      token: m.userId,
      label: `${m.name} · former`,
      former: true,
    })),
  ];
  const allTokens = people.map((p) => p.token);
  const ticked = filters.assignees ?? allTokens;
  const togglePerson = (token: string) => {
    const next = ticked.includes(token) ? ticked.filter((t) => t !== token) : [...ticked, token];
    if (next.length === 0) return;
    onChange({ assignees: allTokens.every((t) => next.includes(t)) ? null : next });
  };

  const kindsOn = KIND_LABELS.filter(([k]) => filters.kinds[k]).length;

  return (
    <div className="flex flex-col gap-[18px]">
      <div className={cn('flex items-center', bare && 'hidden')}>
        <h2 className="flex-1 text-[15px] font-semibold">Filters</h2>
        <Button
          variant="link"
          size="sm"
          className="h-auto px-0"
          disabled={activeAgendaFilters(filters) === 0}
          onClick={() => onChange(defaultAgendaFilters)}
        >
          Reset
        </Button>
      </div>
      <section aria-labelledby={`${id}-show`}>
        <h3 id={`${id}-show`} className={subhead}>
          Show
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {KIND_LABELS.map(([k, label]) => {
            const on = filters.kinds[k];
            return (
              <Button
                variant={null}
                size={null}
                key={k}
                type="button"
                aria-pressed={on}
                disabled={on && kindsOn === 1}
                onClick={() => onChange({ kinds: { ...filters.kinds, [k]: !on } })}
                className={cn(
                  'rounded-full border px-2.5 py-1.5 text-[13px] font-semibold disabled:cursor-not-allowed',
                  on
                    ? 'border-primary bg-primary-soft text-on-primary-soft'
                    : 'border-border text-muted',
                )}
              >
                {on && <span aria-hidden="true">✓ </span>}
                {label}
              </Button>
            );
          })}
        </div>
      </section>
      <fieldset className="flex flex-col gap-1.5 text-sm">
        <legend className={subhead}>Tasks assigned to</legend>
        {people.map((p) => {
          const on = ticked.includes(p.token);
          return (
            <label
              key={`${p.former ? 'former-' : ''}${p.token}`}
              className={cn('flex items-center gap-2', p.former && 'text-muted')}
            >
              <Checkbox
                checked={on}
                disabled={on && ticked.length === 1}
                onChange={() => togglePerson(p.token)}
              />
              {p.label}
            </label>
          );
        })}
      </fieldset>
      <section aria-labelledby={`${id}-links`}>
        <h3 id={`${id}-links`} className={subhead}>
          Projects &amp; areas
        </h3>
        <LinksDropdown spaceId={spaceId} links={filters.links} onChange={onChange} />
      </section>
      <div className="flex flex-col gap-2 text-sm">
        {(
          [
            ['showDone', 'Show done tasks'],
            ['showPast', 'Show past events'],
            ['showTomorrow', 'Show tomorrow'],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2">
            <Checkbox checked={filters[k]} onChange={(e) => onChange({ [k]: e.target.checked })} />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** Projects & areas: a dropdown button ("All", a title or "N selected") over a checkbox list. */
function LinksDropdown({
  spaceId,
  links,
  onChange,
}: {
  spaceId: string;
  links: string[] | null;
  onChange: (f: Partial<AgendaFilters>) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const projects = useProjectsList(
    spaceId,
    { status: 'active', sort: 'title', order: 'asc' },
    true,
  );
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, true);
  const entries = [
    ...itemsOf(projects.data).map((p) => ({ id: p.id, title: p.title, group: 'Projects' })),
    ...itemsOf(areas.data).map((a) => ({ id: a.id, title: a.title, group: 'Areas' })),
  ];
  const picked = links ?? [];
  const label =
    picked.length === 0
      ? 'All'
      : picked.length === 1
        ? (entries.find((e) => e.id === picked[0])?.title ?? '1 selected')
        : `${picked.length} selected`;
  const toggle = (lid: string) => {
    const next = picked.includes(lid) ? picked.filter((x) => x !== lid) : [...picked, lid];
    onChange({ links: next.length > 0 ? next : null });
  };
  return (
    <div>
      <FieldButton
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-label={`Projects and areas: ${label}`}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </FieldButton>
      {open && (
        <div
          id={`${id}-list`}
          className="mt-1.5 flex max-h-72 flex-col gap-1.5 overflow-y-auto rounded-lg border border-border p-2.5 text-sm"
        >
          <label className="flex items-center gap-2">
            <Checkbox
              checked={links === null}
              disabled={links === null}
              onChange={() => onChange({ links: null })}
            />
            All
          </label>
          {projects.isPending || areas.isPending ? (
            <p className="text-muted">Loading…</p>
          ) : (
            (['Projects', 'Areas'] as const).map((group) => {
              const list = entries.filter((e) => e.group === group);
              if (list.length === 0) return null;
              return (
                <div key={group} role="group" aria-label={group} className="flex flex-col gap-1.5">
                  <p className="mt-1 text-xs font-medium text-muted">{group}</p>
                  {list.map((e) => (
                    <label key={e.id} className="flex items-center gap-2">
                      <Checkbox checked={picked.includes(e.id)} onChange={() => toggle(e.id)} />
                      {e.title}
                    </label>
                  ))}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

/** Below 1280 px: the Filters panel in an overlay sheet; Esc, the scrim and Close close it. */
function FiltersSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    ref.current?.focus();
    // Esc closes it also when focus fell to the page (a control inside became disabled)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Sheet
      label="Filters"
      sheetRef={ref}
      onRequestClose={onClose}
      header={
        <>
          <span className="flex-1">Agenda</span>
          <Button variant="ghost" size="sm" aria-label="Close filters" onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </>
      }
    >
      {children}
    </Sheet>
  );
}
