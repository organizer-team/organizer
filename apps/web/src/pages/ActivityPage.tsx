import { formatRange } from '../lib/format.ts';
import {
  inboxEntryLabel,
  type ActivityEntry,
  type ActivityTarget,
  type ActivityUndo,
} from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Check,
  Circle,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { activityKey, useActivity } from '../api/activity.ts';
import { useUndoActivityCompletion } from '../api/completions.ts';
import { documentPath } from '../api/documents.ts';
import { useMe, useSpaces } from '../api/hooks.ts';
import { useMembers } from '../api/para.ts';
import { useFormerMembers, usePeopleOfSpaces } from '../api/people.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button, pillClass } from '../components/ui/button.tsx';
import { DatePicker } from '../components/ui/date-picker.tsx';
import { FilterMenu } from '../components/ui/menus.tsx';
import {
  ACTIVITY_KINDS,
  ACTIVITY_PREFS_KEY,
  DEFAULT_ACTIVITY_FILTERS,
  groupByDay,
  isDefaultActivityFilters,
  parseActivityFilters,
  type ActivityFilters,
  type ActivityPeriod,
} from '../lib/activity.ts';
import { formatDate, formatTime24, todayLocal, useDateTimeFormat } from '../lib/dates.ts';
import { formatDuration } from '../lib/time-log-calc.ts';
import { useListPrefs } from '../lib/list-prefs.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { rowControl, rowTap, rowTarget } from '../components/ui/row.tsx';
import { cn } from '../lib/utils.ts';
import { FilterBar } from '../components/ui/filter-sheet.tsx';
import { onLiveMessage } from '../live/live.ts';
import { PageHeader } from './PageHeader.tsx';

// Activity (ADR-028, AC-01 to AC-05; WActivity.dc.html): what happened, newest first, grouped by
// local day, with filters remembered on this device; Undo on completions the server allows.

export function ActivityPage() {
  useDocumentTitle('Activity');
  useDateTimeFormat();
  const { spaceId = '' } = useParams();
  const base = `/s/${spaceId}/activity`;
  return (
    <PanelLayout base={base}>
      <ActivityContent spaceId={spaceId} base={base} />
    </PanelLayout>
  );
}

const periods: { value: ActivityPeriod; label: string }[] = [
  { value: 'any', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom range' },
];

/** Debounce of live refetches: a burst of changes refetches once. */
const LIVE_DEBOUNCE_MS = 500;

export function ActivityContent({ spaceId, base }: { spaceId: string; base: string }) {
  const [filters, setFilters] = useListPrefs<ActivityFilters>(
    ACTIVITY_PREFS_KEY,
    parseActivityFilters,
  );
  const feed = useActivity(filters, spaceId);
  const qc = useQueryClient();
  const me = useMe();
  const spaces = useSpaces();
  const all = filters.scope === 'all';
  const members = useMembers(spaceId, !all);
  const former = useFormerMembers(spaceId, !all);
  const spaceIds = useMemo(() => (spaces.data ?? []).map((s) => s.id), [spaces.data]);
  const allPeople = usePeopleOfSpaces(spaceIds, all);
  // the people the Who menu offers: this space's, or every space's under "All my spaces"
  const shownMembers = all ? (spaces.data ? allPeople.members : undefined) : members.data;
  const shownFormer = all ? (spaces.data ? allPeople.former : undefined) : former.data;
  const peopleLoading = all ? !spaces.data || allPeople.loading : !members.data || !former.data;
  const spaceName = spaces.data?.find((s) => s.id === spaceId)?.name ?? '';
  const entries = useMemo(() => feed.data?.pages.flatMap((p) => p.items) ?? [], [feed.data]);
  const days = groupByDay(entries);

  // live: a change in a space of the filter refetches the loaded pages (ready/resync refetch the
  // visible screens already)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onLiveMessage((m) => {
      if (!('spaceId' in m) || m.type === 'access_revoked') return;
      // a document's text and invites never change the feed
      if (m.type === 'document.content' || m.type.startsWith('invite.')) return;
      if (filters.scope === 'space' && m.spaceId !== spaceId) return;
      clearTimeout(timer);
      timer = setTimeout(
        () => void qc.invalidateQueries({ queryKey: activityKey }),
        LIVE_DEBOUNCE_MS,
      );
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [qc, filters.scope, spaceId]);

  // chosen people the Who menu does not offer (another space was opened) are dropped once every
  // list has loaded; none left: back to "me"
  const knownKey = peopleLoading
    ? null
    : [...(shownMembers ?? []), ...(shownFormer ?? [])].map((m) => m.userId).join(',');
  useEffect(() => {
    if (!Array.isArray(filters.who) || knownKey === null) return;
    const known = new Set(knownKey.split(','));
    const kept = filters.who.filter((id) => known.has(id));
    if (kept.length !== filters.who.length) setFilters({ who: kept.length > 0 ? kept : 'me' });
  }, [filters.who, knownKey, setFilters]);

  const people = [
    ...(shownMembers ?? [])
      .filter((m) => m.userId !== me.data?.id)
      .map((m) => ({ value: m.userId, label: m.name })),
    ...(shownFormer ?? []).map((m) => ({ value: m.userId, label: `${m.name} (former)` })),
  ];
  const whoSelected =
    filters.who === 'me' ? ['me'] : filters.who === 'everyone' ? ['everyone'] : filters.who;
  const whoSummary =
    filters.who === 'me'
      ? 'Me'
      : filters.who === 'everyone'
        ? 'Everyone'
        : filters.who.length === 1
          ? (people.find((p) => p.value === filters.who[0])?.label ?? '1 person')
          : `${filters.who.length} people`;
  const onWho = (values: string[]) => {
    const added = values.find((v) => !whoSelected.includes(v));
    if (added === 'me' || added === 'everyone') return setFilters({ who: added });
    const ids = values.filter((v) => v !== 'me' && v !== 'everyone');
    setFilters({ who: ids.length > 0 ? ids : 'me' });
  };
  const typesSummary =
    filters.types.length === ACTIVITY_KINDS.length
      ? 'All changes'
      : filters.types.length === 1
        ? ACTIVITY_KINDS.find((k) => k.value === filters.types[0])!.label
        : `${filters.types.length} kinds`;
  const periodSummary =
    filters.period === 'custom' && filters.from && filters.to
      ? formatRange(formatDate(filters.from), formatDate(filters.to))
      : periods.find((p) => p.value === filters.period)!.label;
  const where = filters.scope === 'all' ? 'all my spaces' : spaceName;
  const summary = `${whoSummary === 'Me' ? 'My' : whoSummary} · ${typesSummary.toLowerCase()} · ${where}`;

  const onPeriod = (period: ActivityPeriod) => {
    if (period !== 'custom') return setFilters({ period, from: null, to: null });
    const today = todayLocal();
    setFilters({ period, from: filters.from ?? today, to: filters.to ?? today });
  };
  const onWhat = (v: string[]) =>
    setFilters({
      types:
        v.length > 0
          ? ACTIVITY_KINDS.map((k) => k.value).filter((k) => v.includes(k))
          : DEFAULT_ACTIVITY_FILTERS.types,
    });
  const dates = (
    <span className="flex items-center gap-1 text-sm">
      <DatePicker
        compact
        aria-label="From"
        value={filters.from ?? ''}
        max={filters.to ?? undefined}
        clearable={false}
        onValueChange={(v) => v && setFilters({ from: v })}
        className="w-40"
      />
      –
      <DatePicker
        compact
        aria-label="To"
        value={filters.to ?? ''}
        min={filters.from ?? undefined}
        clearable={false}
        onValueChange={(v) => v && setFilters({ to: v })}
        className="w-40"
      />
    </span>
  );
  const narrow = useNarrow();

  return (
    <Page width="wide">
      <PageHeader title="Activity" subtitle={summary} subtitleInline />
      <div className="mt-5 flex max-w-[860px] flex-col gap-5">
        {narrow ? (
          <FilterBar
            resultLabel="Show results"
            onReset={() => setFilters(DEFAULT_ACTIVITY_FILTERS)}
            sections={[
              {
                kind: 'choice',
                id: 'space',
                label: 'Space',
                options: [
                  { value: 'space', label: spaceName || 'This space' },
                  { value: 'all', label: 'All my spaces' },
                ],
                value: filters.scope,
                defaultValue: DEFAULT_ACTIVITY_FILTERS.scope,
                onChange: (v) => setFilters({ scope: v === 'all' ? 'all' : 'space' }),
              },
              {
                kind: 'multi',
                id: 'who',
                label: 'Who',
                options: [
                  { value: 'me', label: 'Me' },
                  { value: 'everyone', label: 'Everyone' },
                  ...people,
                ],
                selected: whoSelected,
                onChange: onWho,
                chips:
                  filters.who === 'me'
                    ? []
                    : [
                        {
                          key: 'who',
                          label: `Who: ${whoSummary}`,
                          onRemove: () => setFilters({ who: 'me' }),
                        },
                      ],
              },
              {
                kind: 'multi',
                id: 'what',
                label: 'What',
                options: ACTIVITY_KINDS,
                selected: filters.types,
                onChange: onWhat,
                chips:
                  filters.types.join() === DEFAULT_ACTIVITY_FILTERS.types.join()
                    ? []
                    : [
                        {
                          key: 'what',
                          label: `What: ${typesSummary}`,
                          onRemove: () => setFilters({ types: DEFAULT_ACTIVITY_FILTERS.types }),
                        },
                      ],
              },
              {
                kind: 'custom',
                id: 'period',
                label: 'Period',
                content: (
                  <div className="flex flex-col gap-2">
                    <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
                      {periods.map((p) => (
                        <Button
                          key={p.value}
                          variant={null}
                          size={null}
                          type="button"
                          aria-pressed={filters.period === p.value}
                          className={pillClass(filters.period === p.value)}
                          onClick={() => onPeriod(p.value as ActivityPeriod)}
                        >
                          {p.label}
                        </Button>
                      ))}
                    </div>
                    {filters.period === 'custom' && dates}
                  </div>
                ),
                chips:
                  filters.period === 'any'
                    ? []
                    : [
                        {
                          key: 'period',
                          label: periodSummary,
                          onRemove: () => onPeriod('any'),
                        },
                      ],
              },
            ]}
          />
        ) : (
          <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
            <FilterMenu
              name="Space"
              options={[
                { value: 'space', label: spaceName || 'This space' },
                { value: 'all', label: 'All my spaces' },
              ]}
              selected={[filters.scope]}
              summary={filters.scope === 'all' ? 'All my spaces' : spaceName || 'This space'}
              onChange={(v) => setFilters({ scope: v[0] === 'all' ? 'all' : 'space' })}
            />
            <FilterMenu
              name="Who"
              multiple
              options={[
                { value: 'me', label: 'Me' },
                { value: 'everyone', label: 'Everyone' },
                ...people,
              ]}
              selected={whoSelected}
              summary={whoSummary}
              onChange={onWho}
            />
            <FilterMenu
              name="What"
              multiple
              options={ACTIVITY_KINDS}
              selected={filters.types}
              summary={typesSummary}
              onChange={onWhat}
            />
            <FilterMenu
              name="Period"
              options={periods}
              selected={[filters.period]}
              summary={periodSummary}
              onChange={(v) => onPeriod((v[0] ?? 'any') as ActivityPeriod)}
            />
            {filters.period === 'custom' && dates}
            {!isDefaultActivityFilters(filters) && (
              <Button variant="link" size="sm" onClick={() => setFilters(DEFAULT_ACTIVITY_FILTERS)}>
                Reset to default
              </Button>
            )}
          </div>
        )}

        {feed.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : feed.isError && !feed.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load Activity.</p>
            <Button variant="secondary" onClick={() => void feed.refetch()}>
              Retry
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
            <p className="text-muted">
              {isDefaultActivityFilters(filters)
                ? 'Nothing completed yet.'
                : 'No activity matches these filters.'}
            </p>
          </div>
        ) : (
          days.map((d) => (
            <section key={d.date} aria-label={d.label}>
              <h2
                className={cn(
                  'mb-2 text-xs font-semibold tracking-wider uppercase',
                  d.today ? 'text-ink' : 'text-muted',
                )}
              >
                {d.label}
              </h2>
              <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border-card bg-surface-raised">
                {d.entries.map((e) => (
                  <ActivityRow
                    key={e.id}
                    entry={e}
                    spaceId={spaceId}
                    base={base}
                    showWho={filters.who !== 'me'}
                    showSpace={filters.scope === 'all'}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        <Footer
          hasMore={feed.hasNextPage}
          loading={feed.isFetchingNextPage}
          failed={feed.isFetchNextPageError}
          empty={entries.length === 0}
          onLoad={() => void feed.fetchNextPage()}
        />
      </div>
    </Page>
  );
}

/** The infinite-scroll sentinel: loads the next page when it comes into view. */
function Footer({
  hasMore,
  loading,
  failed,
  empty,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  /** The last next-page fetch failed: no automatic retry, a Retry button. */
  failed: boolean;
  empty: boolean;
  onLoad: () => void;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const load = useRef(onLoad);
  useEffect(() => {
    load.current = onLoad;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || loading || failed || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((list) => {
      if (list.some((x) => x.isIntersecting)) load.current();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, failed]);
  if (empty && !hasMore) return null;
  if (failed && !loading)
    return (
      <div className="flex items-center justify-center gap-3 text-sm text-muted">
        <p role="status">Couldn’t load earlier activity.</p>
        <Button size="sm" variant="secondary" onClick={onLoad}>
          Retry
        </Button>
      </div>
    );
  return (
    <p ref={ref} role="status" className="m-0 text-center text-sm text-muted">
      {hasMore || loading ? 'Loading earlier activity…' : 'That’s everything'}
    </p>
  );
}

const tiles: Record<string, { icon: LucideIcon; className: string }> = {
  completion: { icon: Check, className: 'bg-primary-soft text-on-primary-soft' },
  // the completion tile without its check mark, muted
  completion_undone: { icon: Circle, className: 'bg-surface text-muted border border-border-card' },
  created: { icon: Plus, className: 'bg-surface text-success border border-border-card' },
  edited: { icon: Pencil, className: 'bg-plum-soft text-on-plum-soft' },
  restored: { icon: RotateCcw, className: 'bg-plum-soft text-on-plum-soft' },
  link: { icon: Link2, className: 'bg-accent-soft text-on-accent-soft' },
  trash: { icon: Trash2, className: 'bg-danger-bg text-danger' },
  archive: { icon: Archive, className: 'bg-plum-soft text-on-plum-soft' },
};

const typeLabels: Record<ActivityTarget['type'], string> = {
  space: 'Space',
  project: 'Project',
  area: 'Area',
  folder: 'Folder',
  document: 'Document',
  task: 'Task',
  event: 'Event',
  inbox: 'Inbox entry',
};

const fieldLabels: Record<string, string> = {
  title: 'title',
  name: 'name',
  text: 'text',
  description: 'description',
  dueDate: 'due date',
  status: 'status',
  assigneeId: 'assignee',
  repeatRule: 'repeat',
  repeatStart: 'repeat start',
  repeatMode: 'repeat mode',
  startLocal: 'time',
  endLocal: 'time',
  startDate: 'date',
  endDate: 'date',
  allDay: 'all day',
  timezone: 'time zone',
  rrule: 'repeat',
  exceptions: 'occurrences',
  location: 'location',
  content: 'text',
  deadline: 'deadline',
  home: 'place',
  folderId: 'place',
  parentId: 'place',
  position: 'order',
};

/** "Title, due date" from changed fields (API names; unknown ones dropped, duplicates merged). */
export function changedText(fields: readonly string[]): string {
  const out = [...new Set(fields.map((f) => fieldLabels[f]).filter(Boolean))];
  if (out.length === 0) return '';
  const text = out.join(', ');
  return text[0]!.toUpperCase() + text.slice(1);
}

/** The shown title; an untitled inbox entry is labelled by its first line (`inboxEntryLabel`). */
export const titleOf = (t: { title: string; type: string; firstLine?: string }) =>
  t.type === 'inbox'
    ? inboxEntryLabel(t)
    : t.title.trim() === ''
      ? t.type === 'document'
        ? 'Untitled'
        : '(untitled)'
      : t.title;

/** Verb, the shown object and the meta line of an entry (WActivity.dc.html). */
export function describe(e: ActivityEntry): {
  verb: string;
  target: ActivityTarget | null;
  meta: string[];
  tile: string;
} {
  switch (e.kind) {
    case 'completion': {
      const d = e.details;
      const meta: string[] = [];
      if (d.isRoutine && d.dueDate) {
        meta.push(
          `Due ${formatDate(d.dueDate)}${d.nextDueDate ? ` → next ${formatDate(d.nextDueDate)}` : ''}`,
        );
      }
      if (d.durationSeconds && d.durationSeconds > 0) {
        meta.push(formatDuration(d.durationSeconds));
      }
      return { verb: 'Completed', target: e.target, meta, tile: 'completion' };
    }
    case 'completion_undone': {
      const d = e.details;
      return {
        verb: 'Undid completion',
        target: e.target,
        meta: d.dueDate ? [`Due ${formatDate(d.dueDate)}`] : [],
        tile: 'completion_undone',
      };
    }
    case 'created':
      return {
        verb: 'Created',
        target: e.target,
        meta: e.target ? [typeLabels[e.target.type]] : [],
        tile: 'created',
      };
    case 'edited': {
      const { restoredFrom, changedFields } = e.details;
      const changed = changedText(changedFields);
      return {
        verb: restoredFrom !== undefined ? `Restored version ${restoredFrom} of` : 'Edited',
        target: e.target,
        meta: [...(e.target ? [typeLabels[e.target.type]] : []), ...(changed ? [changed] : [])],
        tile: restoredFrom !== undefined ? 'restored' : 'edited',
      };
    }
    case 'link': {
      const { op, owner, other } = e.details;
      return {
        verb: op === 'linked' ? 'Linked' : 'Unlinked',
        target: other,
        meta: [
          `${op === 'linked' ? 'to' : 'from'} ${typeLabels[owner.type].toLowerCase()} ${titleOf(owner)}`,
        ],
        tile: 'link',
      };
    }
    case 'trash':
      return {
        verb: e.details.op === 'trashed' ? 'Moved to Trash' : 'Restored from Trash',
        target: e.target,
        meta: e.target ? [typeLabels[e.target.type]] : [],
        tile: 'trash',
      };
    case 'archive':
      return {
        verb: e.details.op === 'archived' ? 'Archived' : 'Unarchived',
        target: e.target,
        meta: e.target ? [typeLabels[e.target.type]] : [],
        tile: 'archive',
      };
  }
}

// whole-row tap (2026-12-29): the title link covers the row; Undo sits above it
const titleClass = cn('font-medium text-ink hover:underline', rowTarget);

/** Whether a row's target opens (live or archived, not a space); other rows open nothing. */
const targetOpens = (t: ActivityTarget | undefined | null) =>
  !!t && (t.state === 'live' || t.state === 'archived') && t.type !== 'space';

/** The object's title: a link to it while it can be opened (live or archived), else plain text. */
function TargetTitle({
  target,
  entrySpace,
  spaceId,
  base,
}: {
  target: ActivityTarget;
  entrySpace: string;
  spaceId: string;
  base: string;
}) {
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const label = titleOf(target);
  const open = target.state === 'live' || target.state === 'archived';
  const here = entrySpace === spaceId;
  const from = { from: { path: base, label: 'Activity' } };
  if (!open || target.type === 'space')
    return <span className="font-medium text-ink">{label}</span>;
  switch (target.type) {
    case 'task':
      return here ? (
        <Link {...taskLink(target.id)} className={titleClass}>
          {label}
        </Link>
      ) : (
        <Link to={`/s/${entrySpace}/tasks/${target.id}`} className={titleClass}>
          {label}
        </Link>
      );
    case 'event':
      return here ? (
        <Link {...eventLink(target.id)} className={titleClass}>
          {label}
        </Link>
      ) : (
        <Link to={`/s/${entrySpace}/calendar/events/${target.id}`} className={titleClass}>
          {label}
        </Link>
      );
    case 'document':
      return (
        <Link to={documentPath(entrySpace, target.id)} state={from} className={titleClass}>
          {label}
        </Link>
      );
    // an inbox entry has no page of its own yet (PR 12): the Inbox, where it lives
    case 'inbox':
      return (
        <Link to={`/s/${entrySpace}/inbox`} className={titleClass}>
          {label}
        </Link>
      );
    case 'folder':
      return (
        <Link to={`/s/${entrySpace}/resources/f/${target.id}`} className={titleClass}>
          {label}
        </Link>
      );
    default:
      return (
        <Link
          to={`/s/${entrySpace}/${target.type}s/${target.id}`}
          state={from}
          className={titleClass}
        >
          {label}
        </Link>
      );
  }
}

function ActivityRow({
  entry,
  spaceId,
  base,
  showWho,
  showSpace,
}: {
  entry: ActivityEntry;
  spaceId: string;
  base: string;
  showWho: boolean;
  showSpace: boolean;
}) {
  const undoCompletion = useUndoActivityCompletion();
  const [busy, setBusy] = useState(false);
  const d = describe(entry);
  const tile = tiles[d.tile]!;
  const Icon = tile.icon;
  const meta = [...d.meta, ...(showSpace ? [entry.spaceName] : [])].join(' · ');
  const label = d.target ? titleOf(d.target) : '';
  const undo = async (u: ActivityUndo) => {
    setBusy(true);
    try {
      await undoCompletion(u, entry.spaceId);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li
      className={cn(
        'flex min-h-14 items-center gap-3.5 px-4 py-2',
        targetOpens(d.target) && rowTap,
      )}
    >
      <span className="w-11 flex-none text-sm font-medium text-muted">
        {formatTime24(entry.at)}
      </span>
      <span
        className={cn(
          'flex size-[26px] flex-none items-center justify-center rounded-md',
          tile.className,
        )}
      >
        <Icon aria-hidden="true" className="size-[15px]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[15px]">
          <span className="text-muted">{d.verb}</span>{' '}
          {d.target && (
            <TargetTitle
              target={d.target}
              entrySpace={entry.spaceId}
              spaceId={spaceId}
              base={base}
            />
          )}
        </span>
        {meta && <span className="truncate text-sm text-muted">{meta}</span>}
      </span>
      {showWho &&
        entry.actors.map((a) => (
          // above the row link, so the name tooltip shows
          <span key={a.id} title={a.name} className={rowControl}>
            <Avatar name={a.name} url={a.avatarUrl} className="size-6 text-[11px]" />
            <span className="sr-only">{a.name}</span>
          </span>
        ))}
      {entry.kind === 'completion' && entry.undo && (
        <Button
          size="sm"
          variant="secondary"
          className={rowControl}
          disabled={busy}
          aria-label={`Undo completion of ${label}`}
          onClick={() => void undo(entry.undo!)}
        >
          Undo
        </Button>
      )}
      {entry.kind === 'completion' && !entry.undo && entry.undoBlockedByLater && (
        <span className="flex-none text-xs text-muted">Undo the later one first</span>
      )}
    </li>
  );
}
