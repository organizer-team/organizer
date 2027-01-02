import { MoreHorizontal } from 'lucide-react';
import { cn } from '../../lib/utils.ts';
import { IconButton } from './button.tsx';
import { CalendarDot } from './calendar-dot.tsx';

export interface CalendarListItem {
  id: string;
  name: string;
  color?: string | null;
  visible: boolean;
}

export interface CalendarListProps {
  calendars: CalendarListItem[];
  onToggleCalendar: (id: string, visible: boolean) => void;
  onMenuClick?: (id: string) => void;
  showTasksLayer?: boolean;
  tasksLayerVisible?: boolean;
  onToggleTasksLayer?: (visible: boolean) => void;
  title?: string;
  surface?: 'default' | 'sidebar';
  className?: string;
}

export function CalendarList({
  calendars,
  onToggleCalendar,
  onMenuClick,
  showTasksLayer = false,
  tasksLayerVisible = true,
  onToggleTasksLayer,
  title = 'Calendars',
  surface = 'default',
  className,
}: CalendarListProps) {
  const isSidebar = surface === 'sidebar';
  const inkClass = isSidebar ? 'text-sidebar-ink' : 'text-ink';
  const mutedClass = isSidebar ? 'text-sidebar-muted' : 'text-muted';
  const borderClass = isSidebar ? 'border-sidebar-border' : 'border-border';
  const hoverBgClass = isSidebar ? 'hover:bg-sidebar-active-bg/60' : 'hover:bg-plum-soft/60';
  const menuHoverInkClass = isSidebar ? 'hover:text-sidebar-ink' : 'hover:text-ink';

  return (
    <section aria-label={title} className={cn('flex flex-col gap-2', className)}>
      <h3 className={cn('px-1 text-xs font-semibold tracking-wide uppercase', mutedClass)}>
        {title}
      </h3>
      <ul className="m-0 flex flex-col gap-0.5 p-0">
        {calendars.map((cal) => (
          <li
            key={cal.id}
            className={cn(
              'flex list-none items-center justify-between gap-2 rounded-lg px-1.5 py-1',
              hoverBgClass,
            )}
          >
            <label
              className={cn(
                'flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm',
                inkClass,
              )}
            >
              <input
                type="checkbox"
                checked={cal.visible}
                onChange={(e) => onToggleCalendar(cal.id, e.target.checked)}
                className="size-4 rounded border-border-strong"
              />
              <CalendarDot color={cal.color} />
              <span className="truncate">{cal.name}</span>
            </label>
            {onMenuClick && (
              <IconButton
                aria-label={`${cal.name} options`}
                onClick={() => onMenuClick(cal.id)}
                className={cn('size-7', mutedClass, menuHoverInkClass)}
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </IconButton>
            )}
          </li>
        ))}
        {showTasksLayer && onToggleTasksLayer && (
          <li
            className={cn(
              'mt-1 flex list-none items-center gap-2 border-t px-1.5 pt-2 pb-1',
              borderClass,
            )}
          >
            <label
              className={cn(
                'flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm',
                inkClass,
              )}
            >
              <input
                type="checkbox"
                checked={tasksLayerVisible}
                onChange={(e) => onToggleTasksLayer(e.target.checked)}
                className="size-4 rounded border-border-strong"
              />
              <CalendarDot color="slate" />
              <span className="truncate">Tasks</span>
            </label>
          </li>
        )}
      </ul>
    </section>
  );
}
