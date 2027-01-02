import type { LiveStatus, SpaceListEntry } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { PanelLeftClose, PanelLeftOpen, Plus, Search } from 'lucide-react';
import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useCalendars, useUpdateCalendarSettings } from '../api/calendars.ts';
import { ApiContext } from '../api/context.tsx';
import { saveLastSpaceId } from '../lib/last-space.ts';
import { cn } from '../lib/utils.ts';
import { calendarNavEntries, utilityNavEntries, workNavEntries, type NavEntry } from '../nav.ts';
import { Avatar, initialsOf } from './Avatar.tsx';
import { Logo, Wordmark } from './Logo.tsx';
import { SpaceSwitcher } from './SpaceSwitcher.tsx';
import { Button } from './ui/button.tsx';
import { CalendarList, type CalendarListItem } from './ui/calendar-list.tsx';
import { Tooltip } from './ui/tooltip.tsx';

/** The signed-in user as the sidebar shows it (from `GET /api/me`). */
export interface SidebarUser {
  name: string;
  email: string;
  avatarUrl: string | null;
}

export interface SidebarProps {
  spaceId: string;
  /** The 64 px icon rail. */
  collapsed?: boolean;
  /** The target collapsed state (switches the collapse/expand button at the start of the slide). */
  targetCollapsed?: boolean;
  /** Shows the collapse/expand button when given. */
  onToggleCollapse?: () => void;
  /** In the drawer (narrow layouts): larger touch targets. */
  inDrawer?: boolean;
  /** Called after an entry is chosen (the drawer closes). */
  onNavigate?: () => void;
  /** The user's spaces, personal first (switcher). */
  spaces?: SpaceListEntry[];
  /** The signed-in user; undefined while loading. */
  user?: SidebarUser;
  /** Opens the create-space dialog. */
  onCreateSpace?: () => void;
  /** The live-update stream's state; undefined: shown as connected. */
  live?: LiveStatus;
  /** New → Capture (N) */
  onCapture?: () => void;
  /** New → Task */
  onNewTask?: () => void;
  /** New → Event */
  onNewEvent?: () => void;
  /** New → Document */
  onNewDocument?: () => void;
  /** New → Project */
  onNewProject?: () => void;
  /** New → Area */
  onNewArea?: () => void;
  /** New → Resource */
  onNewResource?: () => void;
  /** Opens the command palette (also Cmd/Ctrl+K). */
  onSearch?: () => void;
  /** Right-aligned counts of the entries, keyed by path. */
  counts?: Partial<Record<string, number>>;
  /** Spaces in the trash (the space switcher's "Deleted spaces" count). */
  deletedSpacesCount?: number;
  /** Optional override for calendars list (defaults to `useCalendars(spaceId)`). */
  calendars?: CalendarListItem[];
  /** Optional override for toggling calendar visibility. */
  onToggleCalendar?: (id: string, visible: boolean) => void;
  /** Whether the Tasks layer on the calendar is visible. */
  tasksLayerVisible?: boolean;
  /** Called when the Tasks layer toggle changes. */
  onToggleTasksLayer?: (visible: boolean) => void;
}

interface NewEntry {
  label: string;
  hint: string;
  letter: string;
  run?: () => void;
}

/** Sections a space switch keeps (the same screen in the other space); others go to its Inbox. */
const keptSections = new Set([
  'inbox',
  'projects',
  'areas',
  'resources',
  'tasks',
  'task-logs',
  'agenda',
  'calendar',
  'activity',
  'archive',
  'trash',
  'search',
  'settings',
]);

/** The path in space `id` for the current location `pathname`. */
export function switchTarget(pathname: string, id: string): string {
  const section = /^\/s\/[^/]+\/([^/?#]+)/.exec(pathname)?.[1];
  return `/s/${id}/${section && keptSections.has(section) ? section : 'inbox'}`;
}

const liveText: Record<LiveStatus, string> = {
  connected: 'connected',
  connecting: 'connecting',
  reconnecting: 'reconnecting',
  offline: 'offline',
};

const liveShort: Record<LiveStatus, string> = {
  connected: 'Live',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  offline: 'Offline',
};

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sidebar-focus-ring';

const activeClass =
  'bg-sidebar-active-bg font-semibold text-sidebar-active-ink shadow-[0_1px_2px_color-mix(in_srgb,var(--ink)_8%,transparent)] hover:bg-sidebar-active-bg';

const countUnits: Record<string, [string, string]> = {
  inbox: ['item', 'items'],
  projects: ['active project', 'active projects'],
  areas: ['active area', 'active areas'],
  tasks: ['open task', 'open tasks'],
};

function countText(path: string, n: number): string {
  const [one, many] = countUnits[path] ?? ['', ''];
  return `${n} ${n === 1 ? one : many}`.trim();
}

function SidebarLink({
  className,
  activeClassName,
  ...props
}: Omit<ComponentProps<typeof NavLink>, 'className'> & {
  className: string;
  activeClassName: string;
}) {
  return (
    <NavLink {...props} className={({ isActive }) => cn(className, isActive && activeClassName)} />
  );
}

/** Connected CalendarList using `useCalendars` and `useUpdateCalendarSettings`. */
function ConnectedCalendarList({
  spaceId,
  tasksLayerVisible,
  onToggleTasksLayer,
}: {
  spaceId: string;
  tasksLayerVisible: boolean;
  onToggleTasksLayer: (visible: boolean) => void;
}) {
  const calendarsQuery = useCalendars(spaceId, { enabled: Boolean(spaceId) });
  const updateSettings = useUpdateCalendarSettings(spaceId);
  const items: CalendarListItem[] = (calendarsQuery.data?.calendars ?? []).map((cal) => ({
    id: cal.id,
    name: cal.name,
    color: cal.colorOverride ?? cal.color,
    visible: cal.isVisible ?? true,
  }));

  if (items.length === 0 && !calendarsQuery.isSuccess) return null;

  return (
    <CalendarList
      calendars={items}
      onToggleCalendar={(id, visible) => {
        updateSettings.mutate({ id, body: { isVisible: visible } });
      }}
      showTasksLayer
      tasksLayerVisible={tasksLayerVisible}
      onToggleTasksLayer={onToggleTasksLayer}
      surface="sidebar"
      className="mt-2 px-1"
    />
  );
}

export function Sidebar({
  spaceId,
  collapsed = false,
  targetCollapsed,
  onToggleCollapse,
  inDrawer = false,
  onNavigate,
  spaces = [],
  user,
  onCreateSpace,
  live = 'connected',
  onCapture,
  onNewTask,
  onNewEvent,
  onNewDocument,
  onNewProject,
  onNewArea,
  onNewResource,
  onSearch,
  counts,
  deletedSpacesCount,
  calendars,
  onToggleCalendar,
  tasksLayerVisible: controlledTasksLayer,
  onToggleTasksLayer,
}: SidebarProps) {
  const [newOpen, setNewOpen] = useState(false);
  const [internalTasksLayer, setInternalTasksLayer] = useState(true);
  const tasksLayerVisible = controlledTasksLayer ?? internalTasksLayer;
  const handleToggleTasksLayer = (visible: boolean) => {
    if (controlledTasksLayer === undefined) setInternalTasksLayer(visible);
    onToggleTasksLayer?.(visible);
  };

  const api = useContext(ApiContext);
  const navigate = useNavigate();
  const location = useLocation();

  const newEntries: NewEntry[] = [
    { label: 'Capture', hint: 'To the Inbox', letter: 'N', run: onCapture },
    { label: 'Task', hint: 'Actionable item', letter: 'T', run: onNewTask },
    { label: 'Document', hint: 'Rich text note', letter: 'D', run: onNewDocument },
    { label: 'Event', hint: 'Date, time, repeat', letter: 'E', run: onNewEvent },
    { label: 'Project', hint: 'With an optional deadline', letter: 'P', run: onNewProject },
    { label: 'Area', hint: 'An ongoing responsibility', letter: 'A', run: onNewArea },
    { label: 'Resource', hint: 'Reference material', letter: 'R', run: onNewResource },
  ];

  const choose = (entry: NewEntry) => {
    onNavigate?.();
    entry.run?.();
  };

  const onMenuKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const entry = newEntries.find((n) => n.letter === e.key.toUpperCase());
    if (!entry) return;
    e.preventDefault();
    if (!entry.run) return;
    setNewOpen(false);
    choose(entry);
  };

  const current = spaces.find((s) => s.id === spaceId);
  const go = (to: string) => {
    onNavigate?.();
    void navigate(to);
  };
  const rail = collapsed && !inDrawer;
  const toggleRail = (targetCollapsed ?? collapsed) && !inDrawer;

  const listRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const measure = useCallback(() => {
    const el = listRef.current;
    if (el) setMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }, []);
  useEffect(() => {
    measure();
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [measure, rail]);

  const row = cn(
    'flex items-center gap-2.5 rounded-md px-2.5 text-sm text-sidebar-ink hover:bg-sidebar-active-bg/60',
    focusRing,
    inDrawer ? 'min-h-11' : 'min-h-9',
    rail && 'size-11 min-h-11 justify-center rounded-[10px] px-0',
  );

  const iconButton = cn(
    'flex shrink-0 items-center justify-center text-sidebar-muted hover:bg-sidebar-active-bg/60 [&_svg]:size-[18px]',
    focusRing,
    rail ? 'size-11 rounded-[10px]' : 'size-8 rounded-md',
  );

  const item = (label: string, node: ReactNode) => (
    <Tooltip label={label} disabled={!rail}>
      {node}
    </Tooltip>
  );

  const newClass = cn(
    'flex shrink-0 items-center justify-center rounded-[10px] bg-primary text-on-primary hover:opacity-90 [&_svg]:size-[18px]',
    inDrawer || rail ? 'size-11' : 'size-10',
    focusRing,
  );

  const renderEntry = ({ path, title, icon: Icon }: NavEntry) => {
    const count = counts?.[path] === 0 ? undefined : counts?.[path];
    return (
      <li key={path} className="relative">
        {item(
          title,
          <SidebarLink
            to={`/s/${spaceId}/${path}`}
            onClick={onNavigate}
            aria-label={rail ? title : undefined}
            aria-describedby={!rail && count !== undefined ? `count-desc-${path}` : undefined}
            className={row}
            activeClassName={activeClass}
          >
            <Icon aria-hidden="true" className="size-[18px] shrink-0" strokeWidth={1.8} />
            {!rail && (
              <span data-sidebar-label="" className="flex-1 truncate">
                {title}
              </span>
            )}
            {!rail && count !== undefined && (
              <span
                data-testid={`count-${path}`}
                data-sidebar-label=""
                aria-hidden="true"
                className="text-xs font-normal text-sidebar-muted tabular-nums [a[aria-current=page]_&]:font-semibold [a[aria-current=page]_&]:text-sidebar-active-ink"
              >
                {count}
              </span>
            )}
          </SidebarLink>,
        )}
        {!rail && count !== undefined && (
          <span id={`count-desc-${path}`} hidden>
            {countText(path, count)}
          </span>
        )}
      </li>
    );
  };

  return (
    <nav
      aria-label="Sidebar"
      data-collapsed={rail ? 'true' : 'false'}
      className={cn(
        'flex h-full flex-col gap-1.5 border-r border-sidebar-border bg-sidebar text-sidebar-ink',
        rail
          ? 'w-16 items-center py-3.5 pr-px'
          : inDrawer
            ? 'w-full px-edge py-4'
            : 'w-[248px] px-3 py-4',
      )}
    >
      <div className={cn('flex items-center', rail ? 'flex-col' : 'gap-2.5 px-2 pt-1 pb-2')}>
        {!rail && (
          <span data-sidebar-label="" className="flex-1">
            <Wordmark />
          </span>
        )}
        {rail && !onToggleCollapse && <Logo />}
        {onToggleCollapse &&
          item(
            toggleRail ? 'Expand sidebar' : 'Collapse sidebar',
            <Button
              variant="ghost"
              size={null}
              type="button"
              onClick={onToggleCollapse}
              aria-label={toggleRail ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-keyshortcuts="Meta+Backslash Control+Backslash"
              className={iconButton}
            >
              {toggleRail ? (
                <PanelLeftOpen aria-hidden="true" className="size-[18px]" strokeWidth={1.8} />
              ) : (
                <PanelLeftClose aria-hidden="true" className="size-[18px]" strokeWidth={1.8} />
              )}
            </Button>,
          )}
      </div>

      {item(
        current ? `${current.name} space` : 'Space',
        <span className={cn('flex', !rail && 'w-full')}>
          <SpaceSwitcher
            spaces={spaces}
            current={current}
            rail={rail}
            triggerClassName={cn(
              'flex items-center text-sidebar-ink',
              focusRing,
              rail
                ? 'size-11 justify-center rounded-[10px]'
                : 'min-h-11 w-full gap-2.5 rounded-[10px] border border-sidebar-border bg-sidebar-card px-2.5 py-1.5',
            )}
            onSelect={(id) => {
              saveLastSpaceId(id);
              go(switchTarget(location.pathname, id));
            }}
            onCreate={() => onCreateSpace?.()}
            onSettings={() => go(`/s/${spaceId}/settings`)}
            onDeleted={() => go('/spaces/deleted')}
            deletedCount={deletedSpacesCount}
          />
        </span>,
      )}

      <Menu.Root open={newOpen} onOpenChange={setNewOpen}>
        <div className={cn('flex', rail ? 'flex-col items-center gap-1.5' : 'mt-1.5 mb-2 gap-2')}>
          {item(
            'Search (⌘K)',
            <Button
              variant="ghost"
              size={null}
              type="button"
              aria-label={rail ? 'Search' : undefined}
              aria-keyshortcuts="Meta+K Control+K"
              className={
                rail
                  ? iconButton
                  : cn(
                      inDrawer ? 'min-h-11' : 'min-h-10',
                      'flex min-w-0 flex-1 items-center justify-start gap-2 rounded-[10px] border border-sidebar-border bg-sidebar-field px-2.5 text-[13px] font-normal text-sidebar-muted hover:bg-sidebar-field',
                      focusRing,
                    )
              }
              onClick={() => {
                onNavigate?.();
                onSearch?.();
              }}
            >
              <Search aria-hidden="true" className={rail ? 'size-[18px]' : 'size-4'} />
              {!rail && (
                <>
                  <span data-sidebar-label="" className="flex-1 text-left">
                    Search
                  </span>
                  <kbd
                    data-sidebar-label=""
                    className="rounded-[5px] border border-sidebar-border px-1.5 py-px font-sans text-[11px]"
                  >
                    ⌘K
                  </kbd>
                </>
              )}
            </Button>,
          )}
          {item(
            'New',
            <Menu.Trigger asChild>
              <Button
                variant="primary"
                size={null}
                type="button"
                aria-label="New"
                className={cn(newClass, rail && 'mb-1.5')}
              >
                <Plus aria-hidden="true" className="size-[18px]" strokeWidth={2.2} />
              </Button>
            </Menu.Trigger>,
          )}
        </div>
        <Menu.Portal>
          <Menu.Content
            side={rail ? 'right' : 'bottom'}
            align="start"
            onKeyDown={onMenuKey}
            aria-label="New"
            className="z-50 w-[280px] rounded-[14px] border border-border-strong bg-surface-raised p-1.5 text-ink shadow-[0_16px_40px_color-mix(in_srgb,var(--ink)_18%,transparent)]"
          >
            {newEntries.map((entry) => (
              <Menu.Item
                key={entry.label}
                disabled={!entry.run}
                aria-keyshortcuts={entry.letter}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-plum-soft"
                onSelect={() => choose(entry)}
              >
                <span className="flex flex-1 flex-col">
                  <span className="text-sm font-medium">{entry.label}</span>
                  <span className="text-xs text-muted">{entry.hint}</span>
                </span>
                <kbd className="font-sans text-[11px] text-muted">{entry.letter}</kbd>
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <div className={cn('relative flex min-h-0 flex-1 flex-col', rail && 'self-stretch')}>
        <div
          ref={listRef}
          data-testid="sidebar-scroll"
          onScroll={measure}
          className={cn(
            'scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto',
            rail ? 'items-center gap-1.5' : 'gap-3',
          )}
        >
          {/* Section 1: Work / PARA */}
          <div className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}>
            {!rail && (
              <h2
                data-sidebar-label=""
                id="nav-Work"
                className="px-2.5 py-1 text-[11px] font-semibold tracking-[0.06em] text-sidebar-muted uppercase"
              >
                Work
              </h2>
            )}
            <ul
              aria-label={rail ? 'Work' : undefined}
              aria-labelledby={rail ? undefined : 'nav-Work'}
              className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}
            >
              {workNavEntries.map(renderEntry)}
            </ul>
          </div>

          {/* Section 2: Calendar + CalendarList */}
          <div className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}>
            {!rail && (
              <h2
                data-sidebar-label=""
                id="nav-Calendar"
                className="px-2.5 py-1 text-[11px] font-semibold tracking-[0.06em] text-sidebar-muted uppercase"
              >
                Calendar
              </h2>
            )}
            <ul
              aria-label={rail ? 'Calendar' : undefined}
              aria-labelledby={rail ? undefined : 'nav-Calendar'}
              className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}
            >
              {calendarNavEntries.map(renderEntry)}
            </ul>
            {!rail &&
              (calendars !== undefined ? (
                <CalendarList
                  calendars={calendars}
                  onToggleCalendar={(id, visible) => onToggleCalendar?.(id, visible)}
                  showTasksLayer
                  tasksLayerVisible={tasksLayerVisible}
                  onToggleTasksLayer={handleToggleTasksLayer}
                  surface="sidebar"
                  className="mt-2 px-1"
                />
              ) : api && spaceId ? (
                <ConnectedCalendarList
                  spaceId={spaceId}
                  tasksLayerVisible={tasksLayerVisible}
                  onToggleTasksLayer={handleToggleTasksLayer}
                />
              ) : null)}
          </div>

          {/* Footer / Utilities */}
          <div
            className={cn(
              'mt-auto flex flex-col border-t border-sidebar-border pt-2',
              rail ? 'items-center gap-1.5' : 'gap-0.5',
            )}
          >
            <ul
              aria-label="Utilities"
              className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}
            >
              {utilityNavEntries.map(renderEntry)}
            </ul>
          </div>
        </div>
        {moreBelow && (
          <div
            data-testid="sidebar-fade"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-sidebar to-transparent"
          />
        )}
      </div>

      {/* User settings & live status */}
      <div
        className={cn(
          'mt-auto flex items-center',
          rail ? 'flex-col gap-2 pt-2' : 'gap-2.5 border-t border-sidebar-border pt-2.5 pb-0.5',
        )}
      >
        {item(
          `${user?.name ?? 'Profile'}: profile and settings`,
          <Link
            to="/settings/profile"
            onClick={onNavigate}
            aria-label={
              rail
                ? `${user?.avatarUrl ? '' : `${initialsOf(user?.name ?? '')} `}${user?.name ?? 'Profile'}: profile and settings`
                : undefined
            }
            className={cn(
              'flex items-center rounded-md text-sidebar-ink hover:bg-sidebar-active-bg/60',
              focusRing,
              rail
                ? 'size-11 justify-center rounded-full'
                : cn('min-w-0 flex-1 gap-2.5 px-2.5', inDrawer ? 'min-h-11' : 'min-h-10'),
            )}
          >
            <Avatar
              name={user?.name ?? ''}
              url={user?.avatarUrl ?? null}
              className={cn(
                'bg-accent-solid text-on-accent',
                rail ? 'size-8 text-xs' : 'size-[30px] text-[13px]',
              )}
            />
            {!rail && (
              <span data-sidebar-label="" className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{user?.name ?? 'Loading…'}</span>
                {user && <span className="truncate text-xs text-sidebar-muted">{user.email}</span>}
              </span>
            )}
          </Link>,
        )}
        <span
          className={cn(
            'flex items-center gap-1.5 text-xs',
            live === 'connected' ? 'text-sidebar-success' : 'text-sidebar-muted',
            !rail && 'pr-2.5',
          )}
          role="status"
          aria-label={`Live updates: ${liveText[live]}`}
          data-live={live}
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2 rounded-full',
              live === 'connected'
                ? 'bg-sidebar-success'
                : live === 'offline'
                  ? 'bg-danger'
                  : 'animate-pulse bg-sidebar-muted',
            )}
          />
          {!rail && (
            <span data-sidebar-label="" aria-hidden="true">
              {live === 'connected' ? 'Live' : liveShort[live]}
            </span>
          )}
        </span>
      </div>
    </nav>
  );
}
