import type {
  AgendaDeadline,
  AgendaEvent,
  AgendaItem,
  AgendaRoutineCompletion,
  AgendaTask,
} from '@organizer/shared';
import { CalendarDays, Check, Flag, Plus, Repeat } from 'lucide-react';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  agendaPrefsKey,
  defaultAgendaFilters,
  parseAgendaFilters,
  useAgenda,
  type AgendaFilters,
} from '../api/agenda.ts';
import { itemsOf, useAreasList, useMembers, useProjectsList } from '../api/para.ts';
import { useQuickCheck } from '../api/tasks.ts';
import { AskDateDialog } from '../components/task/AskDateDialog.tsx';
import { eventPanelUrl, PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatDate, todayLocal } from '../lib/dates.ts';
import { useListPrefs } from '../lib/list-prefs.ts';
import { useCanEdit } from '../lib/role.ts';
import { formatTime, msUntilMidnight, toLocal } from '../lib/time.ts';
import { cn } from '../lib/utils.ts';
import { PageTitle } from './PageHeader.tsx';

// The Agenda (plan section 5, step 5; NV-13, NV-14): Now, Overdue, Today, Tomorrow from the agenda
// API in the device zone, the People / Scope / Show Tomorrow filters (per device), task checkboxes
// with Undo, event rows opening the event panel.

export function AgendaPage() {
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

function AgendaContent({ base }: { base: string }) {
  const { spaceId = '' } = useParams();
  const navigate = useNavigate();
  const canEdit = useCanEdit(spaceId);
  const today = useToday();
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
    const nowMs = Date.now();
    const next = ends.filter((e) => e > nowMs).sort((a, b) => a - b)[0];
    if (next === undefined) return;
    const id = window.setTimeout(() => void refetch(), next - nowMs + 1000);
    return () => window.clearTimeout(id);
  }, [ends, refetch]);
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const rowProps = { canEdit, taskLink, eventLink, onCheck: quick.check };
  const data = agenda.data;
  const empty =
    data &&
    data.now.length === 0 &&
    data.overdue.length === 0 &&
    data.today.length === 0 &&
    data.tomorrow.length === 0;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <PageTitle>Agenda</PageTitle>
          <p className="mt-1 text-sm text-muted">{formatDate(today)}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" asChild>
            <Link to={`/s/${spaceId}/calendar`}>
              <CalendarDays aria-hidden="true" />
              Open Calendar
            </Link>
          </Button>
          {canEdit && (
            <Button
              variant="secondary"
              onClick={() => void navigate(eventPanelUrl(base, 'new'), { state: { panel: true } })}
            >
              <Plus aria-hidden="true" />
              New event
            </Button>
          )}
        </div>
      </div>

      {canEdit && (
        <div className="mt-4 max-w-2xl">
          <QuickAddTask
            spaceId={spaceId}
            label="Add task for today"
            defaults={{ dueDate: today }}
            onOpen={(task) => {
              const l = taskLink(task.id);
              void navigate(l.to, { state: l.state, replace: l.replace });
            }}
          />
        </div>
      )}

      <AgendaFilterBar spaceId={spaceId} filters={filters} onChange={setFilters} />

      {agenda.isPending ? (
        <p aria-busy="true" className="py-8 text-center text-muted">
          Loading…
        </p>
      ) : agenda.isError && !data ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <p>Couldn’t load the agenda.</p>
          <Button variant="outline" onClick={() => void agenda.refetch()}>
            Retry
          </Button>
        </div>
      ) : data ? (
        <div className="mt-6 flex max-w-3xl flex-col gap-6">
          {empty && <p className="py-6 text-center text-muted">Nothing planned for today.</p>}
          {data.now.length > 0 && (
            <Section title="Now">
              {data.now.map((e) => (
                <AgendaRow key={`now-${e.id}-${e.key}`} item={e} {...rowProps} />
              ))}
            </Section>
          )}
          {data.overdue.length > 0 && (
            <Section
              title="Overdue"
              count={data.overdueTotal}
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
                <AgendaRow key={`overdue-${i.kind}-${i.id}`} item={i} overdue {...rowProps} />
              ))}
            </Section>
          )}
          {!empty && (
            <Section
              title="Today"
              footer={data.truncated.today ? <Truncated /> : null}
              emptyText="Nothing else today."
            >
              {data.today.map((i) => (
                <AgendaRow key={`today-${rowKey(i)}`} item={i} {...rowProps} />
              ))}
            </Section>
          )}
          {filters.showTomorrow && !empty && (
            <Section
              title="Tomorrow"
              footer={data.truncated.tomorrow ? <Truncated /> : null}
              emptyText="Nothing planned for tomorrow."
            >
              {data.tomorrow.map((i) => (
                <AgendaRow key={`tomorrow-${rowKey(i)}`} item={i} {...rowProps} />
              ))}
            </Section>
          )}
        </div>
      ) : null}

      <AskDateDialog task={quick.asking} onClose={quick.cancel} onConfirm={quick.confirm} />
    </>
  );
}

const rowKey = (i: AgendaItem) =>
  i.kind === 'event' ? `event-${i.id}-${i.key}-${i.dayIndex}` : `${i.kind}-${i.id}`;

function Truncated() {
  return <p className="text-xs text-muted">Only the first 200 entries are shown.</p>;
}

function Section({
  title,
  count,
  footer,
  emptyText,
  children,
}: {
  title: string;
  count?: number;
  footer?: ReactNode;
  emptyText?: string;
  children: ReactNode[];
}) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-heading">
        {title} {count !== undefined && <span className="font-normal text-muted">{count}</span>}
      </h2>
      {children.length === 0 ? (
        <p className="text-sm text-muted">{emptyText}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface-raised">
          {children}
        </ul>
      )}
      {footer && <div className="mt-2">{footer}</div>}
    </section>
  );
}

type PanelLinkFn = ReturnType<typeof usePanelLink>;

interface RowProps {
  canEdit: boolean;
  taskLink: PanelLinkFn;
  eventLink: PanelLinkFn;
  onCheck: ReturnType<typeof useQuickCheck>['check'];
  overdue?: boolean;
}

function AgendaRow(props: RowProps & { item: AgendaItem }) {
  const { item } = props;
  if (item.kind === 'task') return <TaskRow {...props} task={item} />;
  if (item.kind === 'event') return <EventRow {...props} event={item} />;
  if (item.kind === 'routine_completion') return <CompletionRow {...props} completion={item} />;
  return <DeadlineRow {...props} deadline={item} />;
}

function Chips({ links }: { links: AgendaItem['links'] }) {
  if (links.length === 0) return null;
  return (
    <span className="hidden shrink-0 gap-1 sm:flex">
      {links.slice(0, 2).map((l) => (
        <span
          key={l.id}
          className="rounded-full border border-border px-2 py-0.5 text-xs text-muted"
        >
          {l.title}
        </span>
      ))}
    </span>
  );
}

function TaskRow({ task, canEdit, taskLink, onCheck, overdue }: RowProps & { task: AgendaTask }) {
  const l = taskLink(task.id);
  // The query cache notifies a tick later, so without this React restores the controlled checkbox
  // to the old `checked` right after the click (a one-tick untick); it flips in the click's own
  // event and follows the cached row again as soon as that changes (the flip, a refetch, a rollback).
  const [local, setLocal] = useState<{ row: AgendaTask; done: boolean } | null>(null);
  if (local !== null && local.row !== task) setLocal(null);
  const checked = local !== null && local.row === task ? local.done : task.done;
  return (
    <li className="flex min-h-11 items-center gap-3 px-3 py-2">
      {canEdit ? (
        <input
          type="checkbox"
          className="size-4"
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
      )}
      <Link
        to={l.to}
        state={l.state}
        replace={l.replace}
        data-task-link={task.id}
        className={cn(
          'min-w-0 flex-1 truncate text-sm hover:underline',
          task.done && 'text-muted line-through',
        )}
      >
        {task.title}
      </Link>
      {task.isRoutine && (
        <Repeat role="img" aria-label="Repeats" className="size-3.5 shrink-0 text-muted" />
      )}
      <Chips links={task.links} />
      {task.done && task.completedAt ? (
        <span className="shrink-0 text-xs text-muted">{formatTime(toLocal(task.completedAt))}</span>
      ) : overdue && task.dueDate ? (
        <span className="shrink-0 text-xs text-danger">{formatDate(task.dueDate)}</span>
      ) : null}
      {task.assignee && (
        <span className="hidden shrink-0 text-xs text-muted md:inline">{task.assignee.name}</span>
      )}
    </li>
  );
}

/** "9:00 AM – 10:00 AM", "All day", or the multi-day part of the day. */
export function eventTimeText(e: AgendaEvent): string {
  if (e.allDay) return e.dayCount > 1 ? `All day · day ${e.dayIndex} of ${e.dayCount}` : 'All day';
  const start = formatTime(toLocal(e.startsAt));
  const end = formatTime(toLocal(e.endsAt));
  if (e.dayCount > 1) {
    if (e.dayIndex === 1) return `From ${start}`;
    if (e.dayIndex === e.dayCount) return `Until ${end}`;
    return `All day · day ${e.dayIndex} of ${e.dayCount}`;
  }
  return `${start} – ${end}`;
}

function EventRow({ event, eventLink }: RowProps & { event: AgendaEvent }) {
  const l = eventLink(event.id, event.recurring ? event.key : undefined);
  return (
    <li
      className={cn('flex min-h-11 items-center gap-3 px-3 py-2', event.ended && 'text-muted')}
      data-ended={event.ended ? 'true' : undefined}
    >
      <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <span className="w-40 shrink-0 text-xs tabular-nums">{eventTimeText(event)}</span>
      <Link
        to={l.to}
        state={l.state}
        replace={l.replace}
        data-event-link={event.id}
        className="min-w-0 flex-1 truncate text-sm hover:underline"
      >
        {event.title}
      </Link>
      {event.recurring && (
        <Repeat role="img" aria-label="Repeats" className="size-3.5 shrink-0 text-muted" />
      )}
      {event.location && (
        <span className="hidden max-w-40 shrink-0 truncate text-xs text-muted md:inline">
          {event.location}
        </span>
      )}
      <Chips links={event.links} />
    </li>
  );
}

function CompletionRow({
  completion,
  taskLink,
}: RowProps & { completion: AgendaRoutineCompletion }) {
  const l = taskLink(completion.taskId);
  return (
    <li className="flex min-h-11 items-center gap-3 px-3 py-2 text-muted">
      <Check role="img" aria-label="Completed" className="size-4 shrink-0" />
      <Link
        to={l.to}
        state={l.state}
        replace={l.replace}
        className="min-w-0 flex-1 truncate text-sm line-through hover:underline"
      >
        {completion.title}
      </Link>
      <Repeat role="img" aria-label="Repeats" className="size-3.5 shrink-0" />
      <Chips links={completion.links} />
      <span className="shrink-0 text-xs">{formatTime(toLocal(completion.completedAt))}</span>
    </li>
  );
}

function DeadlineRow({ deadline, overdue }: RowProps & { deadline: AgendaDeadline }) {
  const { spaceId = '' } = useParams();
  return (
    <li className="flex min-h-11 items-center gap-3 px-3 py-2">
      <Flag
        aria-hidden="true"
        className={cn('size-4 shrink-0', overdue ? 'text-danger' : 'text-muted')}
      />
      <Link
        to={`/s/${spaceId}/projects/${deadline.id}`}
        className={cn(
          'min-w-0 flex-1 truncate text-sm hover:underline',
          deadline.status === 'completed' && 'text-muted line-through',
        )}
      >
        Deadline: {deadline.title}
      </Link>
      {overdue && (
        <span className="shrink-0 text-xs text-danger">{formatDate(deadline.deadline)}</span>
      )}
    </li>
  );
}

/** People, Scope (whole space or picked projects and areas) and Show Tomorrow; stored per device. */
function AgendaFilterBar({
  spaceId,
  filters,
  onChange,
}: {
  spaceId: string;
  filters: AgendaFilters;
  onChange: (f: Partial<AgendaFilters>) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState<'people' | 'scope' | null>(null);
  const members = useMembers(spaceId, open === 'people' || filters.people.kind === 'members');
  const projects = useProjectsList(
    spaceId,
    { status: 'active', sort: 'title', order: 'asc' },
    open === 'scope',
  );
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, open === 'scope');
  const peopleText =
    filters.people.kind === 'everyone'
      ? 'Everyone'
      : filters.people.kind === 'me'
        ? 'Me'
        : `${filters.people.ids.length} picked`;
  const scopeText = filters.links ? `${filters.links.length} picked` : 'Whole space';
  const picked = filters.people.kind === 'members' ? filters.people.ids : [];
  const links = filters.links ?? [];
  const toggleLink = (lid: string) => {
    const next = links.includes(lid) ? links.filter((x) => x !== lid) : [...links, lid];
    onChange({ links: next.length > 0 ? next : null });
  };
  const pickers = (title: string, entries: { id: string; title: string }[], pending: boolean) => {
    const all = entries.length > 0 && entries.every((e) => links.includes(e.id));
    return (
      <fieldset className="flex flex-col gap-1">
        <legend className="flex w-full items-center justify-between text-xs font-medium text-muted uppercase">
          {title}
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0"
            aria-label={all ? `Clear ${title.toLowerCase()}` : `Select all ${title.toLowerCase()}`}
            onClick={() => {
              const ids = entries.map((e) => e.id);
              const next = all
                ? links.filter((x) => !ids.includes(x))
                : [...new Set([...links, ...ids])];
              onChange({ links: next.length > 0 ? next : null });
            }}
          >
            {all ? 'None' : 'All ›'}
          </Button>
        </legend>
        {pending ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-muted">None.</p>
        ) : (
          entries.map((e) => (
            <label key={e.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={links.includes(e.id)}
                onChange={() => toggleLink(e.id)}
              />
              {e.title}
            </label>
          ))
        )}
      </fieldset>
    );
  };
  return (
    <div className="mt-4 flex flex-col gap-2">
      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2 text-sm">
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open === 'people'}
          aria-controls={`${id}-people`}
          onClick={() => setOpen(open === 'people' ? null : 'people')}
        >
          People: {peopleText}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open === 'scope'}
          aria-controls={`${id}-scope`}
          onClick={() => setOpen(open === 'scope' ? null : 'scope')}
        >
          Scope: {scopeText}
        </Button>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={filters.showTomorrow}
            onChange={(e) => onChange({ showTomorrow: e.target.checked })}
          />
          Show Tomorrow
        </label>
        {(filters.people.kind !== 'everyone' || filters.links) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              onChange({ people: defaultAgendaFilters.people, links: defaultAgendaFilters.links })
            }
          >
            Clear filters
          </Button>
        )}
      </div>
      {open === 'people' && (
        <fieldset
          id={`${id}-people`}
          className="flex max-w-md flex-col gap-1 rounded-lg border border-border bg-surface-raised p-3 text-sm"
        >
          <legend className="sr-only">People</legend>
          {(['everyone', 'me'] as const).map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input
                type="radio"
                name={`${id}-people-kind`}
                checked={filters.people.kind === k}
                onChange={() => onChange({ people: { kind: k } })}
              />
              {k === 'everyone' ? 'Everyone' : 'Me'}
            </label>
          ))}
          <p className="mt-2 text-xs font-medium text-muted uppercase">Pick members</p>
          {(members.data ?? []).map((m) => (
            <label key={m.userId} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={picked.includes(m.userId)}
                onChange={() => {
                  const next = picked.includes(m.userId)
                    ? picked.filter((x) => x !== m.userId)
                    : [...picked, m.userId];
                  onChange({
                    people: next.length > 0 ? { kind: 'members', ids: next } : { kind: 'everyone' },
                  });
                }}
              />
              {m.name}
            </label>
          ))}
        </fieldset>
      )}
      {open === 'scope' && (
        <div
          id={`${id}-scope`}
          className="flex max-w-md flex-col gap-3 rounded-lg border border-border bg-surface-raised p-3"
        >
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={`${id}-scope-kind`}
              checked={filters.links === null}
              onChange={() => onChange({ links: null })}
            />
            Whole space
          </label>
          {pickers('Projects', itemsOf(projects.data), projects.isPending)}
          {pickers('Areas', itemsOf(areas.data), areas.isPending)}
        </div>
      )}
    </div>
  );
}
