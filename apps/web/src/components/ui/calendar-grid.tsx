import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';
import { calendarColorClasses } from './calendar-dot.tsx';

export interface EventBlockProps {
  title: string;
  timeLabel?: string;
  color?: string | null;
  onClick?: () => void;
  compact?: boolean;
  className?: string;
}

export function EventBlock({
  title,
  timeLabel,
  color,
  onClick,
  compact = false,
  className,
}: EventBlockProps) {
  const palette = calendarColorClasses(color);
  const content = (
    <>
      <span className="truncate font-medium">{title}</span>
      {timeLabel && <span className="truncate text-[11px]">{timeLabel}</span>}
    </>
  );
  const classes = cn(
    'flex w-full flex-col rounded-md border-l-2 px-2 text-left transition-opacity',
    compact ? 'py-0.5 text-xs' : 'py-1 text-xs',
    palette.bg,
    palette.text,
    palette.border,
    onClick &&
      'cursor-pointer hover:opacity-90 focus-visible:outline-2 focus-visible:outline-focus-ring',
    className,
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={classes}>
        {content}
      </button>
    );
  }
  return <div className={classes}>{content}</div>;
}

export interface CalendarGridDay {
  key: string;
  label: string;
  isToday?: boolean;
}

export interface CalendarGridProps {
  days: CalendarGridDay[];
  startHour?: number;
  endHour?: number;
  renderDayContent?: (dayKey: string) => ReactNode;
  className?: string;
}

export function CalendarGrid({
  days,
  startHour = 8,
  endHour = 18,
  renderDayContent,
  className,
}: CalendarGridProps) {
  const hours: number[] = [];
  for (let h = startHour; h <= endHour; h += 1) hours.push(h);

  return (
    <div
      role="grid"
      aria-label="Calendar time grid"
      className={cn(
        'overflow-hidden rounded-xl border border-border-card bg-surface-raised text-ink',
        className,
      )}
    >
      <div
        role="row"
        className="grid border-b border-border bg-surface/60"
        style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}
      >
        <div role="columnheader" className="border-r border-border p-2 text-xs text-muted">
          <span className="sr-only">Time</span>
        </div>
        {days.map((day) => (
          <div
            key={day.key}
            role="columnheader"
            className={cn(
              'border-r border-border px-2 py-2 text-center text-xs font-medium last:border-r-0',
              day.isToday ? 'bg-primary-soft/50 text-on-primary-soft' : 'text-ink',
            )}
          >
            {day.label}
          </div>
        ))}
      </div>
      <div
        role="row"
        className="grid"
        style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}
      >
        <div role="rowheader" className="border-r border-border">
          {hours.map((hour) => (
            <div
              key={hour}
              className="flex h-12 items-start justify-end border-b border-border/60 pr-2 pt-1 text-[11px] text-muted last:border-b-0"
            >
              {`${String(hour).padStart(2, '0')}:00`}
            </div>
          ))}
        </div>
        {days.map((day) => (
          <div
            key={day.key}
            role="gridcell"
            className="relative border-r border-border last:border-r-0"
          >
            {hours.map((hour) => (
              <div key={hour} className="h-12 border-b border-border/60 last:border-b-0" />
            ))}
            {renderDayContent && (
              <div className="pointer-events-auto absolute inset-0 flex flex-col gap-1 p-1">
                {renderDayContent(day.key)}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface MonthGridCell {
  key: string;
  dayNumber: number;
  isCurrentMonth?: boolean;
  isToday?: boolean;
  events?: ReactNode;
}

export interface MonthGridProps {
  weekdayLabels?: string[];
  cells: MonthGridCell[];
  onSelectDay?: (key: string) => void;
  className?: string;
}

const DEFAULT_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function MonthGrid({
  weekdayLabels = DEFAULT_WEEKDAYS,
  cells,
  onSelectDay,
  className,
}: MonthGridProps) {
  const weeks: MonthGridCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }

  return (
    <div
      role="grid"
      aria-label="Month calendar"
      className={cn(
        'overflow-hidden rounded-xl border border-border-card bg-surface-raised text-ink',
        className,
      )}
    >
      <div role="row" className="grid grid-cols-7 border-b border-border bg-surface/60">
        {weekdayLabels.map((day) => (
          <div
            key={day}
            role="columnheader"
            className="border-r border-border px-2 py-2 text-center text-xs font-medium text-muted last:border-r-0"
          >
            {day}
          </div>
        ))}
      </div>
      {weeks.map((week, weekIdx) => (
        <div key={week[0]?.key ?? weekIdx} role="row" className="grid grid-cols-7">
          {week.map((cell) => (
            <div
              key={cell.key}
              role="gridcell"
              className={cn(
                'min-h-[88px] border-r border-b border-border p-1.5 last:border-r-0',
                cell.isCurrentMonth === false && 'bg-surface/50 text-muted',
              )}
            >
              <div className="mb-1 flex items-center justify-between">
                {onSelectDay ? (
                  <button
                    type="button"
                    onClick={() => onSelectDay(cell.key)}
                    className={cn(
                      'inline-flex size-6 items-center justify-center rounded-full text-xs font-medium focus-visible:outline-2 focus-visible:outline-focus-ring',
                      cell.isToday ? 'bg-primary text-on-primary' : 'hover:bg-plum-soft',
                    )}
                  >
                    {cell.dayNumber}
                  </button>
                ) : (
                  <span
                    className={cn(
                      'inline-flex size-6 items-center justify-center rounded-full text-xs font-medium',
                      cell.isToday && 'bg-primary text-on-primary',
                    )}
                  >
                    {cell.dayNumber}
                  </span>
                )}
              </div>
              {cell.events && <div className="flex flex-col gap-1">{cell.events}</div>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
