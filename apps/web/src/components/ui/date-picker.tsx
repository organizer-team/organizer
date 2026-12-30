import type { MeResponse } from '@organizer/shared';
import { QueryClientContext } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  forwardRef,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { meKey } from '../../api/hooks.ts';
import { todayLocal } from '../../lib/dates.ts';
import {
  addDays,
  addMonths,
  startOfMonth,
  startOfWeek,
  weekdayIndex,
  type WeekStart,
} from '../../lib/time.ts';
import { cn } from '../../lib/utils.ts';
import { fieldFrame, fieldPad, fieldSize } from './field.tsx';
import { useLayer } from './layer.tsx';

/*
 * The app's one date field (2026-12-30, decision 71): no native `type=date` anywhere. A text field
 * shows the date in the device locale's numeric format ("12/30/2026", "30.12.2026"); typing is
 * allowed and parsed on blur or Enter (the locale order, or `YYYY-MM-DD`); an invalid or
 * out-of-range text keeps the old value and shows an inline error. The calendar button (or
 * Alt+ArrowDown) opens a month grid: inside a sheet INLINE under the field (the sheet grows), elsewhere
 * a popover anchored to the field that flips above it and shifts sideways so it stays inside the
 * viewport. The week starts on the user's `weekStart`; today is marked; arrows, PageUp/PageDown
 * (Shift: a year), Home/End, Enter and Esc work in the grid.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const VIEWPORT_MARGIN = 8;
const GAP = 4;

function localeOrder(): ('day' | 'month' | 'year')[] {
  const parts = new Intl.DateTimeFormat(undefined, {
    numberingSystem: 'latn',
    calendar: 'gregory',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(2030, 0, 16));
  const order = parts
    .map((p) => p.type)
    .filter((t): t is 'day' | 'month' | 'year' => t === 'day' || t === 'month' || t === 'year');
  return order.length === 3 ? order : ['month', 'day', 'year'];
}

/** `YYYY-MM-DD` in the device locale's numeric date format. */
export function formatDateField(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, {
    numberingSystem: 'latn',
    calendar: 'gregory',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(y!, m! - 1, d!));
}

/** The locale's numeric pattern as a hint: "mm/dd/yyyy", "dd.mm.yyyy". */
export function datePattern(): string {
  const names = { day: 'dd', month: 'mm', year: 'yyyy' } as const;
  return new Intl.DateTimeFormat(undefined, {
    numberingSystem: 'latn',
    calendar: 'gregory',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .formatToParts(new Date(2030, 0, 16))
    .map((p) =>
      p.type === 'literal' ? p.value : ((names as Record<string, string>)[p.type] ?? ''),
    )
    .join('');
}

const validIso = (y: number, m: number, d: number): string | null => {
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
};

/**
 * Parses a typed date: `YYYY-MM-DD` (any separator), or three numbers in the locale's order (a
 * two-digit year is 20xx). Null when it is not a real date.
 */
export function parseDateField(text: string): string | null {
  const nums = text
    .trim()
    .split(/[^0-9]+/)
    .filter(Boolean);
  if (nums.length !== 3) return null;
  if (nums[0]!.length === 4) return validIso(Number(nums[0]), Number(nums[1]), Number(nums[2]));
  const order = localeOrder();
  const v: Record<string, string> = {};
  order.forEach((k, i) => (v[k] = nums[i]!));
  let y = Number(v.year);
  if (v.year!.length <= 2) y += 2000;
  else if (v.year!.length !== 4) return null;
  return validIso(y, Number(v.month), Number(v.day));
}

const fullDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, {
    numberingSystem: 'latn',
    calendar: 'gregory',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(y!, m! - 1, d!));
};
const monthTitle = (iso: string) => {
  const [y, m] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, {
    numberingSystem: 'latn',
    calendar: 'gregory',
    month: 'long',
    year: 'numeric',
  })
    .format(new Date(y!, m! - 1, 1))
    .replace(/ /g, '\u00a0');
};
const weekdayName = (iso: string, style: 'short' | 'long') => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, {
    numberingSystem: 'latn',
    calendar: 'gregory',
    weekday: style,
  }).format(new Date(y!, m! - 1, d!));
};

const noSubscribe = () => () => {};

/**
 * The user's Week start from the `/api/me` cache, subscribed (a change in Settings re-renders);
 * Monday without a query client (isolated tests) or before /api/me loaded.
 */
export function useWeekStart(explicit?: WeekStart): WeekStart {
  const qc = useContext(QueryClientContext);
  const stored = useSyncExternalStore(
    qc ? (notify) => qc.getQueryCache().subscribe(notify) : noSubscribe,
    () => qc?.getQueryData<MeResponse>(meKey)?.preferences.weekStart,
  );
  return explicit ?? (stored as WeekStart | undefined) ?? 'monday';
}

const clampDate = (iso: string, min?: string, max?: string) =>
  min && iso < min ? min : max && iso > max ? max : iso;

/** Where a date came from: typed into the field, a day of the calendar, a quick choice. */
export type DateSource = 'typed' | 'calendar' | 'quick';

const weekStartIndex: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };

/**
 * The quick choices of a task date (2026-12-30): Today, Tomorrow and Next week, the next
 * `weekStart` day strictly after today (a Monday week start on a Monday: the Monday after).
 */
export function quickDueDates(
  today: string,
  weekStart: WeekStart,
): { label: 'Today' | 'Tomorrow' | 'Next week'; date: string }[] {
  const ahead = (weekStartIndex[weekStart] - weekdayIndex(today) + 7) % 7 || 7;
  return [
    { label: 'Today', date: today },
    { label: 'Tomorrow', date: addDays(today, 1) },
    { label: 'Next week', date: addDays(today, ahead) },
  ];
}

const choiceClass =
  'flex min-h-9 items-center justify-between gap-3 rounded-md px-2.5 text-left text-sm hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus-ring';

/**
 * A task date picker's content (2026-12-30): the quick choices on top (Today, Tomorrow, Next
 * week, each with its weekday), then the month grid, then "No date" (when `clearable`). `onPick`
 * gets the date (`''` for No date) and where it came from.
 */
export function DateChoices({
  value,
  weekStart,
  clearable,
  onPick,
  onClose,
  label,
  min,
  max,
}: {
  value: string;
  weekStart: WeekStart;
  clearable: boolean;
  onPick: (iso: string, source: DateSource) => void;
  onClose: () => void;
  label: string;
  min?: string;
  max?: string;
}) {
  const today = todayLocal();
  return (
    <div data-date-choices="" className="flex flex-col gap-2">
      <div role="group" aria-label="Quick choices" className="flex flex-col">
        {quickDueDates(today, weekStart).map((q) => (
          <button
            key={q.label}
            type="button"
            data-quick={q.date}
            className={choiceClass}
            onClick={() => onPick(q.date, 'quick')}
          >
            <span>{q.label}</span>
            <span className="text-xs whitespace-nowrap text-muted">{weekdayDayMonth(q.date)}</span>
          </button>
        ))}
      </div>
      <Calendar
        value={value}
        min={min}
        max={max}
        weekStart={weekStart}
        onSelect={(iso) => onPick(iso, 'calendar')}
        onClose={onClose}
        label={label}
      />
      {clearable && (
        <button type="button" className={choiceClass} onClick={() => onPick('', 'quick')}>
          No date
        </button>
      )}
    </div>
  );
}

/** "Mon 4 Jan" (a quick choice's hint; device locale, no year). */
function weekdayDayMonth(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    .format(new Date(y!, m! - 1, d!))
    .replace(/[.,]/g, '')
    .replace(/[ \u202f]/g, '\u00a0');
}

/** The month grid (role grid, roving focus). */
export function Calendar({
  value,
  min,
  max,
  weekStart,
  onSelect,
  onClose,
  label,
}: {
  value: string;
  min?: string;
  max?: string;
  weekStart: WeekStart;
  onSelect: (iso: string) => void;
  onClose: () => void;
  label: string;
}) {
  const today = todayLocal();
  const [focused, setFocused] = useState(() => clampDate(value || today, min, max));
  const grid = useRef<HTMLTableElement>(null);
  const moved = useRef(false);
  const titleId = useId();
  const month = startOfMonth(focused);
  const first = startOfWeek(month, weekStart);
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const weeks = Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const out = (d: string) => (min !== undefined && d < min) || (max !== undefined && d > max);

  // the focused day takes the focus at open and after every keyboard move
  useEffect(() => {
    grid.current?.querySelector<HTMLElement>(`[data-day="${focused}"]`)?.focus();
  }, [focused]);

  const move = (to: string) => {
    moved.current = true;
    setFocused(clampDate(to, min, max));
  };
  const onKey = (e: KeyboardEvent<HTMLTableElement>) => {
    const keys: Record<string, () => string> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      PageUp: () => addMonths(focused, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focused, e.shiftKey ? 12 : 1),
      Home: () => startOfWeek(focused, weekStart),
      End: () => addDays(startOfWeek(focused, weekStart), 6),
    };
    const k = keys[e.key];
    if (k) {
      e.preventDefault();
      move(k());
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!out(focused)) onSelect(focused);
    }
  };
  // Esc closes the calendar only, not the sheet around it: a window capture listener runs before
  // Radix's document listener
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, []);

  const navButton =
    'flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring';
  return (
    <div
      data-calendar=""
      role="group"
      aria-label={label}
      className="flex w-[17.5rem] flex-col gap-2"
    >
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          className={navButton}
          onClick={() => move(addMonths(focused, -1))}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
        </button>
        <span id={titleId} aria-live="polite" className="text-sm font-semibold">
          {monthTitle(month)}
        </span>
        <button
          type="button"
          aria-label="Next month"
          className={navButton}
          onClick={() => move(addMonths(focused, 1))}
        >
          <ChevronRight aria-hidden="true" className="size-4" />
        </button>
      </div>
      <table
        ref={grid}
        role="grid"
        aria-labelledby={titleId}
        className="w-full border-collapse text-center text-sm"
        onKeyDown={onKey}
      >
        <thead>
          <tr>
            {weeks[0]!.map((d) => (
              <th
                key={d}
                scope="col"
                abbr={weekdayName(d, 'long')}
                className="h-8 text-xs font-medium text-muted"
              >
                {weekdayName(d, 'short').slice(0, 2)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w[0]}>
              {w.map((d) => {
                const selected = d === value;
                const isToday = d === today;
                const other = d.slice(0, 7) !== month.slice(0, 7);
                const disabled = out(d);
                return (
                  <td key={d} role="gridcell" aria-selected={selected} className="p-0">
                    <button
                      type="button"
                      data-day={d}
                      data-weekday={weekdayIndex(d)}
                      tabIndex={d === focused ? 0 : -1}
                      aria-label={`${fullDate(d)}${isToday ? ', today' : ''}`}
                      aria-current={isToday ? 'date' : undefined}
                      disabled={disabled}
                      onClick={() => onSelect(d)}
                      className={cn(
                        'mx-auto flex size-9 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-40',
                        other ? 'text-muted' : 'text-ink',
                        isToday && 'font-semibold ring-1 ring-primary ring-inset',
                        selected ? 'bg-primary text-on-primary' : 'hover:bg-surface',
                      )}
                    >
                      {Number(d.slice(8))}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Where a popover of `size` goes next to `anchor` inside a `vw` × `vh` viewport: under it when it
 * fits, else above it when that fits, else the side with more room, clamped; shifted sideways to
 * stay inside.
 */
export function placePopover(
  anchor: { top: number; bottom: number; left: number },
  size: { width: number; height: number },
  vw: number,
  vh: number,
): { top: number; left: number; side: 'bottom' | 'top' } {
  const m = VIEWPORT_MARGIN;
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - size.height;
  let side: 'bottom' | 'top' = 'bottom';
  let top = below;
  if (below + size.height > vh - m) {
    if (above >= m) {
      side = 'top';
      top = above;
    } else {
      side = vh - anchor.bottom > anchor.top ? 'bottom' : 'top';
      top = Math.max(m, Math.min(side === 'bottom' ? below : above, vh - m - size.height));
      // taller than the window: from the top margin (it scrolls inside, max-height)
      if (size.height > vh - 2 * m) top = m;
    }
  }
  const left = Math.max(m, Math.min(anchor.left, vw - m - size.width));
  return { top, left, side };
}

export function Popover({
  anchor,
  label,
  onLeave,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  label: string;
  /** Focus left it: `refocus` true for Tab (focus goes back to the field). */
  onLeave: (refocus: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', top: 0, left: 0 });
  const [side, setSide] = useState<'bottom' | 'top'>('bottom');
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      const a = anchor.current;
      if (!el || !a) return;
      const r = el.getBoundingClientRect();
      const p = placePopover(
        a.getBoundingClientRect(),
        { width: r.width, height: r.height },
        window.innerWidth,
        window.innerHeight,
      );
      setSide(p.side);
      // a window shorter than the calendar: it scrolls inside, never past the viewport
      setStyle({
        position: 'fixed',
        top: p.top,
        left: p.left,
        maxHeight: window.innerHeight - 2 * VIEWPORT_MARGIN,
        overflowY: 'auto',
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor]);
  return createPortal(
    <div
      ref={ref}
      data-date-popover=""
      role="dialog"
      aria-label={label}
      data-side={side}
      // it is portalled to the end of the page: Tab out of it goes back to the field
      onKeyDown={(e) => {
        if (e.key !== 'Tab') return;
        // Tab moves between its controls; past the last (Shift: before the first) it closes and
        // focus goes back to the field
        const stops = [
          ...e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'),
        ].filter((el) => el.tabIndex >= 0);
        const i = stops.indexOf(document.activeElement as HTMLElement);
        const leaving = e.shiftKey ? i <= 0 : i === stops.length - 1;
        if (!leaving) return;
        e.preventDefault();
        onLeave(true);
      }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && (e.currentTarget.contains(to) || anchor.current?.contains(to))) return;
        if (to) onLeave(false);
      }}
      style={style}
      className="z-[60] rounded-[14px] border border-border bg-surface-raised p-3 text-ink shadow-[0_16px_40px_color-mix(in_srgb,var(--ink)_18%,transparent)]"
    >
      {children}
    </div>,
    document.body,
  );
}

export type DatePickerProps = {
  /** `YYYY-MM-DD`, or '' for no date. */
  value: string;
  /** A committed new value (`YYYY-MM-DD`, or '' when cleared) and where it came from. */
  onValueChange: (value: string, source: DateSource) => void;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  /** False: an empty text is invalid (else it clears the date). */
  clearable?: boolean;
  compact?: boolean;
  showIcon?: boolean;
  /** The outer element (width). */
  className?: string;
  /** The text field. */
  inputClassName?: string;
  placeholder?: string;
  /** Overrides the user's preference (tests, stories). */
  weekStart?: WeekStart;
  /** Overrides where the calendar opens (default: inline inside a sheet, else a popover). */
  mode?: 'inline' | 'popover';
  /** Shown over the field while it does not have the focus (the task sheet's "Thu 18 Dec"). */
  overlay?: ReactNode;
  /** A task date (2026-12-30): Today, Tomorrow, Next week above the calendar and No date under it. */
  quick?: boolean;
  /** Each new value (a counter) opens the calendar (the task panel's "overdue" button). */
  openRequest?: number;
};

/** The date field with its calendar (see the top of this file). */
export const DatePicker = forwardRef<HTMLInputElement, DatePickerProps>(function DatePicker(
  {
    value,
    onValueChange,
    id,
    min,
    max,
    disabled,
    clearable = true,
    compact,
    showIcon = false,
    className,
    inputClassName,
    placeholder,
    weekStart: explicitWeekStart,
    mode,
    overlay,
    quick = false,
    openRequest,
    ...aria
  },
  ref,
) {
  const weekStart = useWeekStart(explicitWeekStart);
  const layer = useLayer();
  const inline = (mode ?? (layer ? 'inline' : 'popover')) === 'inline';
  const [text, setText] = useState(() => formatDateField(value));
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const errorId = useId();
  const calendarId = useId();
  const box = useRef<HTMLSpanElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const setInput = (el: HTMLInputElement | null) => {
    input.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };

  // a new value from outside shows at once (and clears an old error), except over text being
  // typed: a focused field with edited text keeps it (its blur or Enter commits it)
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    const dirty = text.trim() !== formatDateField(shown);
    if (!(focused && dirty)) {
      setText(formatDateField(value));
      setError(null);
    }
  }

  const example = formatDateField('2030-01-16');
  const commit = () => {
    const t = text.trim();
    if (t === formatDateField(value)) return setError(null);
    if (t === '') {
      if (value === '') return setError(null);
      if (!clearable) return setError('Enter a date');
      setError(null);
      return onValueChange('', 'typed');
    }
    const iso = parseDateField(t);
    if (!iso) return setError(`Not a date: type it like ${example}`);
    if (min && iso < min) return setError(`Choose ${formatDateField(min)} or later`);
    if (max && iso > max) return setError(`Choose ${formatDateField(max)} or earlier`);
    setError(null);
    setText(formatDateField(iso));
    if (iso !== value) onValueChange(iso, 'typed');
  };
  const pick = (iso: string, source: DateSource = 'calendar') => {
    setError(null);
    setText(formatDateField(iso));
    setOpen(false);
    input.current?.focus();
    if (iso !== value) onValueChange(iso, source);
  };
  // the calendar opens on request (a new `openRequest`)
  const [request, setRequest] = useState(openRequest);
  if (request !== openRequest) {
    setRequest(openRequest);
    if (openRequest !== undefined && !disabled) setOpen(true);
  }
  const closeCalendar = () => {
    setOpen(false);
    input.current?.focus();
  };

  // a press outside the field and its calendar closes the calendar
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (root.current?.contains(t)) return;
      if ((t as Element).closest?.('[data-date-popover]')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const calendar =
    open &&
    (quick ? (
      <DateChoices
        value={value}
        min={min}
        max={max}
        weekStart={weekStart}
        clearable={clearable}
        onPick={pick}
        onClose={closeCalendar}
        label={`Choose ${aria['aria-label'] ?? 'a date'}`}
      />
    ) : (
      <Calendar
        value={value}
        min={min}
        max={max}
        weekStart={weekStart}
        onSelect={(iso) => pick(iso)}
        onClose={closeCalendar}
        label={`Choose ${aria['aria-label'] ?? 'a date'}`}
      />
    ));
  const describedBy = [aria['aria-describedby'], error ? errorId : undefined]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={root} data-date-picker="" className={cn('flex min-w-0 flex-col', className)}>
      <span ref={box} className="relative flex min-w-0">
        {showIcon && (
          <span
            aria-hidden="true"
            data-field-icon=""
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted [&_svg]:size-4"
          >
            <CalendarDays />
          </span>
        )}
        <input
          ref={setInput}
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          data-control="field"
          data-value={value}
          aria-label={aria['aria-label']}
          aria-labelledby={aria['aria-labelledby']}
          aria-describedby={describedBy || undefined}
          aria-invalid={error ? true : undefined}
          disabled={disabled}
          // an `overlay` shows while the field is not focused: its own placeholder would be drawn
          // under it ("No date" over "mm/dd/yyyy", 2026-12-30), so it has none then
          placeholder={overlay && !focused ? undefined : (placeholder ?? datePattern())}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'ArrowDown' && e.altKey) {
              e.preventDefault();
              setOpen(true);
            }
          }}
          className={cn(
            'peer w-full min-w-0 pr-10',
            fieldFrame,
            fieldSize[compact ? 'compact' : 'md'],
            fieldPad,
            showIcon && 'pl-[35px]',
            inputClassName,
          )}
        />
        {overlay}
        <button
          type="button"
          aria-label={open ? 'Close calendar' : 'Open calendar'}
          aria-expanded={open}
          aria-controls={open ? calendarId : undefined}
          disabled={disabled}
          onClick={() => (open ? closeCalendar() : setOpen(true))}
          className="absolute top-1/2 right-1 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <CalendarDays aria-hidden="true" className="size-4" />
        </button>
      </span>
      {error && (
        <span id={errorId} role="alert" className="pt-1 text-xs text-danger">
          {error}
        </span>
      )}
      {calendar &&
        (inline ? (
          <div
            id={calendarId}
            data-date-inline=""
            className="mt-2 self-start rounded-[14px] border border-border bg-surface-raised p-3"
          >
            {calendar}
          </div>
        ) : (
          <Popover
            anchor={box}
            label={`Choose ${aria['aria-label'] ?? 'a date'}`}
            onLeave={(refocus) => (refocus ? closeCalendar() : setOpen(false))}
          >
            <div id={calendarId}>{calendar}</div>
          </Popover>
        ))}
    </div>
  );
});
