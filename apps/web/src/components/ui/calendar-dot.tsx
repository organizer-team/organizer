import { cn } from '../../lib/utils.ts';

export type CalendarColorName = 'cobalt' | 'rose' | 'emerald' | 'amber' | 'plum' | 'teal' | 'slate';

const CALENDAR_COLOR_MAP: Record<
  CalendarColorName,
  { dot: string; bg: string; text: string; border: string }
> = {
  cobalt: {
    dot: 'bg-cal-cobalt',
    bg: 'bg-cal-cobalt-bg',
    text: 'text-cal-cobalt',
    border: 'border-cal-cobalt',
  },
  rose: {
    dot: 'bg-cal-rose',
    bg: 'bg-cal-rose-bg',
    text: 'text-cal-rose',
    border: 'border-cal-rose',
  },
  emerald: {
    dot: 'bg-cal-emerald',
    bg: 'bg-cal-emerald-bg',
    text: 'text-cal-emerald',
    border: 'border-cal-emerald',
  },
  amber: {
    dot: 'bg-cal-amber',
    bg: 'bg-cal-amber-bg',
    text: 'text-cal-amber',
    border: 'border-cal-amber',
  },
  plum: {
    dot: 'bg-cal-plum',
    bg: 'bg-cal-plum-bg',
    text: 'text-cal-plum',
    border: 'border-cal-plum',
  },
  teal: {
    dot: 'bg-cal-teal',
    bg: 'bg-cal-teal-bg',
    text: 'text-cal-teal',
    border: 'border-cal-teal',
  },
  slate: {
    dot: 'bg-cal-slate',
    bg: 'bg-cal-slate-bg',
    text: 'text-cal-slate',
    border: 'border-cal-slate',
  },
};

export function resolveCalendarColor(color?: string | null): CalendarColorName {
  if (color && color in CALENDAR_COLOR_MAP) return color as CalendarColorName;
  return 'cobalt';
}

export function calendarColorClasses(color?: string | null) {
  return CALENDAR_COLOR_MAP[resolveCalendarColor(color)];
}

export interface CalendarDotProps {
  color?: string | null;
  size?: 'sm' | 'md';
  label?: string;
  className?: string;
}

export function CalendarDot({ color, size = 'sm', label, className }: CalendarDotProps) {
  const resolved = resolveCalendarColor(color);
  const classes = CALENDAR_COLOR_MAP[resolved];
  return (
    <span
      data-cal-color={resolved}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'inline-block shrink-0 rounded-full',
        size === 'sm' ? 'size-2.5' : 'size-3',
        classes.dot,
        className,
      )}
    />
  );
}
