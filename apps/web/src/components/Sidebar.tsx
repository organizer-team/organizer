import { ChevronsUpDown, PanelLeftClose, PanelLeftOpen, Plus, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { navSections } from '../nav.ts';
import { placeholderSpace, placeholderUser } from '../placeholder.ts';
import { cn } from '../lib/utils.ts';
import { Logo, Wordmark } from './Logo.tsx';
import { Tooltip } from './ui/tooltip.tsx';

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
}

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sidebar-focus-ring';

export function Sidebar({
  spaceId,
  collapsed = false,
  onToggleCollapse,
  inDrawer = false,
  onNavigate,
}: SidebarProps) {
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
        `${placeholderSpace.name} space`,
        <button
          type="button"
          aria-label={rail ? `Space: ${placeholderSpace.name}` : undefined}
          className={cn(row, !rail && 'border border-sidebar-muted py-2')}
        >
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-active-bg font-semibold text-sidebar-active-ink"
          >
            {placeholderSpace.name.charAt(0)}
          </span>
          {!rail && (
            <>
              <span className="flex min-w-0 flex-1 flex-col text-left">
                <span className="truncate font-medium">{placeholderSpace.name}</span>
                <span className="text-xs text-sidebar-muted">
                  {placeholderSpace.role} · {placeholderSpace.memberCount} members
                </span>
              </span>
              <ChevronsUpDown aria-hidden="true" className="size-4 text-sidebar-muted" />
            </>
          )}
        </button>,
      )}

      {item(
        'Search (⌘K)',
        <button type="button" aria-label={rail ? 'Search' : undefined} className={row}>
          <Search aria-hidden="true" className="size-4" />
          {!rail && (
            <>
              <span className="flex-1 text-left">Search</span>
              <kbd className="text-xs text-sidebar-muted">⌘K</kbd>
            </>
          )}
        </button>,
      )}

      {item(
        'New',
        <button type="button" aria-label={rail ? 'New' : undefined} className={row}>
          <Plus aria-hidden="true" className="size-4" />
          {!rail && <span>New</span>}
        </button>,
      )}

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
          `${placeholderUser.name}: profile and settings`,
          <Link
            to="/settings"
            onClick={onNavigate}
            aria-label={
              rail
                ? `${placeholderUser.initials} ${placeholderUser.name}: profile and settings`
                : undefined
            }
            className={cn(row, !rail && 'flex-1')}
          >
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sidebar-active-bg text-xs font-semibold text-sidebar-active-ink"
            >
              {placeholderUser.initials}
            </span>
            {!rail && <span className="truncate">{placeholderUser.name}</span>}
          </Link>,
        )}
        <span
          className="flex items-center gap-1.5 text-xs text-sidebar-muted"
          role="status"
          aria-label="Live updates: connected"
        >
          <span aria-hidden="true" className="size-2 rounded-full bg-sidebar-success" />
          {!rail && <span aria-hidden="true">Live</span>}
        </span>
      </div>
    </nav>
  );
}
