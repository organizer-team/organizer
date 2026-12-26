import type { LiveStatus, SpaceListEntry } from '@organizer/shared';
import { PanelLeftClose, PanelLeftOpen, Plus, Search } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { ComponentProps, ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { navSections } from '../nav.ts';
import { cn } from '../lib/utils.ts';
import { Avatar, initialsOf } from './Avatar.tsx';
import { Logo, Wordmark } from './Logo.tsx';
import { SpaceSwitcher } from './SpaceSwitcher.tsx';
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
  /** The live-update stream's state (decision 7); undefined: shown as connected. */
  live?: LiveStatus;
  /** New → Task (the global Add, also the `N` shortcut); undefined: not allowed (viewer). */
  onNewTask?: () => void;
  /** New → Event; undefined: not allowed (viewer). */
  onNewEvent?: () => void;
  /** New → Document (also the `D` shortcut); undefined: not allowed (viewer). */
  onNewDocument?: () => void;
  /** Opens the search palette (also Cmd/Ctrl+K). */
  onSearch?: () => void;
}

/** Sections a space switch keeps (the same screen in the other space); others go to its Inbox. */
const keptSections = new Set([
  'inbox',
  'agenda',
  'projects',
  'areas',
  'resources',
  'tasks',
  'calendar',
  'archive',
  'trash',
  'search',
  'settings',
]);

/** The path in space `id` for the current location `pathname` (NV-02: the section is kept). */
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

/** The active entry (mockup: white card, cobalt text, light shadow). */
const activeClass =
  'bg-sidebar-active-bg font-semibold text-sidebar-active-ink shadow-[0_1px_2px_color-mix(in_srgb,var(--ink)_8%,transparent)] hover:bg-sidebar-active-bg';

/**
 * A NavLink whose className is a plain string. The Tooltip trigger (Radix `asChild`) merges
 * className as strings, so NavLink's function form would be stringified into the DOM: every entry
 * then lost its row layout and looked active.
 */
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

export function Sidebar({
  spaceId,
  collapsed = false,
  onToggleCollapse,
  inDrawer = false,
  onNavigate,
  spaces = [],
  user,
  onCreateSpace,
  live = 'connected',
  onNewTask,
  onNewEvent,
  onNewDocument,
  onSearch,
}: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const current = spaces.find((s) => s.id === spaceId);
  const go = (to: string) => {
    onNavigate?.();
    void navigate(to);
  };
  const rail = collapsed && !inDrawer;
  /** An entry row: one line, icon and label (mockup `Sidebar`: 36 px, 14 px, radius 8). */
  const row = cn(
    'flex items-center gap-2.5 rounded-md px-2.5 text-sm text-sidebar-ink hover:bg-sidebar-active-bg/60',
    focusRing,
    inDrawer ? 'min-h-11' : 'min-h-9',
    rail && 'size-11 min-h-11 justify-center rounded-[10px] px-0',
  );
  /** A square icon button of the rail and the header. */
  const iconButton = cn(
    'flex shrink-0 items-center justify-center text-sidebar-muted hover:bg-sidebar-active-bg/60',
    focusRing,
    rail ? 'size-11 rounded-[10px]' : 'size-8 rounded-md',
  );

  const item = (label: string, node: ReactNode) => (
    <Tooltip label={label} disabled={!rail}>
      {node}
    </Tooltip>
  );

  const newClass = cn(
    'flex shrink-0 items-center justify-center rounded-[10px] bg-primary text-on-primary hover:opacity-90',
    inDrawer || rail ? 'size-11' : 'size-10',
    focusRing,
  );

  return (
    <nav
      aria-label="Sidebar"
      data-collapsed={rail ? 'true' : 'false'}
      className={cn(
        'flex h-full flex-col gap-1.5 border-r border-sidebar-border bg-sidebar text-sidebar-ink',
        rail ? 'w-16 items-center py-3.5' : 'w-[248px] px-3 py-4',
      )}
    >
      <div className={cn('flex items-center', rail ? 'flex-col' : 'gap-2.5 px-2 pt-1 pb-3')}>
        {!rail && (
          <span className="flex-1">
            <Wordmark />
          </span>
        )}
        {rail && !onToggleCollapse && <Logo />}
        {onToggleCollapse &&
          item(
            rail ? 'Expand sidebar' : 'Collapse sidebar',
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-keyshortcuts="Meta+Backslash Control+Backslash"
              className={iconButton}
            >
              {rail ? (
                <PanelLeftOpen aria-hidden="true" className="size-[18px]" strokeWidth={1.8} />
              ) : (
                <PanelLeftClose aria-hidden="true" className="size-[18px]" strokeWidth={1.8} />
              )}
            </button>,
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
            onSelect={(id) => go(switchTarget(location.pathname, id))}
            onCreate={() => onCreateSpace?.()}
            onSettings={() => go(`/s/${spaceId}/settings`)}
            onDeleted={() => go('/spaces/deleted')}
          />
        </span>,
      )}

      <Menu.Root>
        <div className={cn('flex', rail ? 'flex-col items-center gap-1.5' : 'mt-1.5 mb-2.5 gap-2')}>
          {item(
            'Search (⌘K)',
            <button
              type="button"
              aria-label={rail ? 'Search' : undefined}
              aria-keyshortcuts="Meta+K Control+K"
              className={
                rail
                  ? iconButton
                  : cn(
                      inDrawer ? 'min-h-11' : 'min-h-10',
                      'flex min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-sidebar-border bg-sidebar-field px-2.5 text-[13px] text-sidebar-muted',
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
                  <span className="flex-1 text-left">Search</span>
                  <kbd className="rounded-[5px] border border-sidebar-border px-1.5 py-px font-sans text-[11px]">
                    ⌘K
                  </kbd>
                </>
              )}
            </button>,
          )}
          {item(
            'New',
            <Menu.Trigger asChild>
              <button type="button" aria-label="New" className={cn(newClass, rail && 'mb-1.5')}>
                <Plus aria-hidden="true" className="size-[18px]" strokeWidth={2.2} />
              </button>
            </Menu.Trigger>,
          )}
        </div>
        <Menu.Portal>
          <Menu.Content
            side={rail ? 'right' : 'bottom'}
            align="start"
            className="z-50 min-w-72 rounded-xl border border-border-card bg-surface-raised p-1.5 text-ink shadow-[0_16px_40px_color-mix(in_srgb,var(--ink)_18%,transparent)]"
          >
            <Menu.Item
              disabled={!onNewTask}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-lg px-3 py-2 text-sm font-medium outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-plum-soft"
              onSelect={() => {
                onNavigate?.();
                onNewTask?.();
              }}
            >
              Task
              <kbd className="text-xs text-muted">N</kbd>
            </Menu.Item>
            <Menu.Item
              disabled={!onNewEvent}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-lg px-3 py-2 text-sm font-medium outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-plum-soft"
              onSelect={() => {
                onNavigate?.();
                onNewEvent?.();
              }}
            >
              Event
            </Menu.Item>
            <Menu.Item
              disabled={!onNewDocument}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-lg px-3 py-2 text-sm font-medium outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-plum-soft"
              onSelect={() => {
                onNavigate?.();
                onNewDocument?.();
              }}
            >
              Document
              <kbd className="text-xs text-muted">D</kbd>
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-y-auto',
          rail ? 'items-center gap-1.5' : 'gap-2.5',
        )}
      >
        {navSections.map((section) => (
          <div
            key={section.label}
            className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}
          >
            {!rail && (
              <h2
                id={`nav-${section.label}`}
                className="px-2.5 py-1.5 text-[11px] font-semibold tracking-[0.06em] text-sidebar-muted uppercase"
              >
                {section.label}
              </h2>
            )}
            <ul
              aria-label={rail ? section.label : undefined}
              aria-labelledby={rail ? undefined : `nav-${section.label}`}
              className={cn('flex flex-col', rail ? 'items-center gap-1.5' : 'gap-0.5')}
            >
              {section.entries.map(({ path, title, icon: Icon }) => (
                <li key={path}>
                  {item(
                    title,
                    <SidebarLink
                      to={`/s/${spaceId}/${path}`}
                      onClick={onNavigate}
                      aria-label={rail ? title : undefined}
                      className={row}
                      activeClassName={activeClass}
                    >
                      <Icon
                        aria-hidden="true"
                        className={cn('shrink-0', rail ? 'size-5' : 'size-[18px]')}
                        strokeWidth={1.8}
                      />
                      {!rail && <span className="flex-1">{title}</span>}
                    </SidebarLink>,
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div
        className={cn(
          'mt-auto flex items-center',
          rail ? 'flex-col gap-2 pt-2' : 'gap-2.5 border-t border-sidebar-border pt-2.5 pb-0.5',
        )}
      >
        {item(
          `${user?.name ?? 'Profile'}: profile and settings`,
          <Link
            to="/settings"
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
              <span className="flex min-w-0 flex-col">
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
            <span aria-hidden="true">{live === 'connected' ? 'Live' : liveShort[live]}</span>
          )}
        </span>
      </div>
    </nav>
  );
}
