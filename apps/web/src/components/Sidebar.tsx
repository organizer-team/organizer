import type { LiveStatus, SpaceListEntry } from '@organizer/shared';
import { PanelLeftClose, PanelLeftOpen, Plus, Search } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';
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
  const row = cn(
    'flex items-center gap-3 rounded-md text-sm text-sidebar-ink hover:bg-sidebar-active-bg/60',
    focusRing,
    inDrawer ? 'min-h-11 px-3' : 'min-h-9 px-3',
    rail && 'size-11 min-h-11 justify-center px-0',
  );

  const item = (label: string, node: ReactNode) => (
    <Tooltip label={label} disabled={!rail}>
      {node}
    </Tooltip>
  );

  return (
    <nav
      aria-label="Sidebar"
      data-collapsed={rail ? 'true' : 'false'}
      className={cn(
        'flex h-full flex-col gap-1 bg-sidebar text-sidebar-ink',
        rail ? 'w-16 items-center px-2 py-3' : 'w-64 px-3 py-3',
      )}
    >
      <div className={cn('flex items-center', rail ? 'flex-col gap-2' : 'justify-between pb-2')}>
        {rail ? <Logo /> : <Wordmark />}
        {onToggleCollapse &&
          item(
            rail ? 'Expand sidebar' : 'Collapse sidebar',
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-keyshortcuts="Meta+Backslash Control+Backslash"
              className={cn(row, 'size-9 min-h-9 justify-center px-0')}
            >
              {rail ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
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
            triggerClassName={cn(row, !rail && 'w-full border border-sidebar-muted py-2')}
            onSelect={(id) => go(switchTarget(location.pathname, id))}
            onCreate={() => onCreateSpace?.()}
            onSettings={() => go(`/s/${spaceId}/settings`)}
            onDeleted={() => go('/spaces/deleted')}
          />
        </span>,
      )}

      {item(
        'Search (⌘K)',
        <button
          type="button"
          aria-label={rail ? 'Search' : undefined}
          aria-keyshortcuts="Meta+K Control+K"
          className={row}
          onClick={() => {
            onNavigate?.();
            onSearch?.();
          }}
        >
          <Search aria-hidden="true" className="size-4" />
          {!rail && (
            <>
              <span className="flex-1 text-left">Search</span>
              <kbd className="text-xs text-sidebar-muted">⌘K</kbd>
            </>
          )}
        </button>,
      )}

      <Menu.Root>
        {item(
          'New',
          <Menu.Trigger asChild>
            <button type="button" aria-label={rail ? 'New' : undefined} className={row}>
              <Plus aria-hidden="true" className="size-4" />
              {!rail && <span>New</span>}
            </button>
          </Menu.Trigger>,
        )}
        <Menu.Portal>
          <Menu.Content
            side={rail ? 'right' : 'bottom'}
            align="start"
            className="z-50 min-w-36 rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg"
          >
            <Menu.Item
              disabled={!onNewTask}
              className="flex cursor-pointer items-center justify-between gap-4 rounded px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-surface"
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
              className="flex cursor-pointer items-center justify-between gap-4 rounded px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-surface"
              onSelect={() => {
                onNavigate?.();
                onNewEvent?.();
              }}
            >
              Event
            </Menu.Item>
            <Menu.Item
              disabled={!onNewDocument}
              className="flex cursor-pointer items-center justify-between gap-4 rounded px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-surface"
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
        className={cn('flex flex-1 flex-col gap-3 overflow-y-auto pt-3', rail && 'items-center')}
      >
        {navSections.map((section) => (
          <div key={section.label} className={cn('flex flex-col gap-0.5', rail && 'items-center')}>
            {rail ? (
              <hr className="my-1 w-8 border-sidebar-muted/40" aria-hidden="true" />
            ) : (
              <h2
                id={`nav-${section.label}`}
                className="px-3 pb-1 text-xs font-medium tracking-wide text-sidebar-muted uppercase"
              >
                {section.label}
              </h2>
            )}
            <ul
              aria-label={rail ? section.label : undefined}
              aria-labelledby={rail ? undefined : `nav-${section.label}`}
              className={cn('flex flex-col gap-0.5', rail && 'items-center')}
            >
              {section.entries.map(({ path, title, icon: Icon }) => (
                <li key={path}>
                  {item(
                    title,
                    <NavLink
                      to={`/s/${spaceId}/${path}`}
                      onClick={onNavigate}
                      aria-label={rail ? title : undefined}
                      className={({ isActive }) =>
                        cn(
                          row,
                          isActive &&
                            'bg-sidebar-active-bg font-semibold text-sidebar-active-ink hover:bg-sidebar-active-bg',
                        )
                      }
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0" />
                      {!rail && <span>{title}</span>}
                    </NavLink>,
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className={cn('flex items-center gap-2 pt-2', rail ? 'flex-col' : 'justify-between')}>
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
            className={cn(row, !rail && 'min-w-0 flex-1')}
          >
            <Avatar name={user?.name ?? ''} url={user?.avatarUrl ?? null} />
            {!rail && (
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{user?.name ?? 'Loading…'}</span>
                {user && <span className="truncate text-xs text-sidebar-muted">{user.email}</span>}
              </span>
            )}
          </Link>,
        )}
        <span
          className="flex items-center gap-1.5 text-xs text-sidebar-muted"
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
