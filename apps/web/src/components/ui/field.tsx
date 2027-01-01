import { ChevronDown, Clock, Search } from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useDateTimeFormat } from '../../lib/dates.ts';
import { formatTime } from '../../lib/time.ts';
import { cn } from '../../lib/utils.ts';

/**
 * The one spec of every form control (Styles.dc.html, the mockups' fields): 40 px high (36 px
 * `compact`, toolbars only), a 1 px `border-strong` border and 11 px padding, so the text starts
 * 12 px inside the outer edge; 14 px text; the mockups' control radius (8 px); `surface-raised`
 * fill; the `focus-ring` outline of the buttons; `muted` placeholder; disabled at half opacity and
 * not-allowed; read only on the `surface` fill. An icon sits 12 px inside the left edge (16 px
 * wide) and the text moves past it (12 + 16 + 8 = 36 px).
 */
export const FIELD_INSET = 12;

export const fieldFrame =
  'rounded-lg border border-border-strong bg-surface-raised text-sm text-ink transition-colors placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger';
export const fieldSize = { md: 'h-10', compact: 'h-9' } as const;
export const fieldPad = 'px-[11px]';
const readOnlyLook = 'read-only:bg-surface';
const withIcon = 'pl-[35px]';
const iconClass = 'pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted';

/**
 * The borderless "inline edit" look (a title in a sheet, a document or a project page): seamless
 * in default, hover, and focused states with no visible border, outline, box-shadow, or background
 * highlight.
 */
export const inlineFrame =
  'w-full rounded-lg border border-transparent bg-transparent px-[11px] py-1 text-ink shadow-none outline-none transition-colors placeholder:text-muted hover:border-transparent hover:bg-transparent focus:border-transparent focus:bg-transparent focus:outline-none focus-visible:outline-none';

/** Inside a compound frame that already has the border and the padding (the Inbox quick add). */
export const bareFrame =
  'min-w-0 flex-1 border-0 bg-transparent p-0 text-ink outline-none placeholder:text-muted';

type FieldOptions = {
  /** 36 px instead of 40 px (toolbars). */
  compact?: boolean;
  /** An icon 12 px inside the left edge; the text moves past it. */
  icon?: ReactNode;
  /** Marks the field invalid (`aria-invalid`, the danger border). */
  invalid?: boolean;
  /**
   * `field` the framed control; `inline` the borderless inline-edit title; `bare` no frame at all
   * (only inside a compound control that draws it).
   */
  variant?: 'field' | 'inline' | 'bare';
};

export type TextInputProps = Omit<ComponentProps<'input'>, 'size'> & FieldOptions;

function inputClass(variant: FieldOptions['variant'], compact?: boolean, icon?: boolean) {
  if (variant === 'inline') return inlineFrame;
  if (variant === 'bare') return bareFrame;
  return cn(
    'w-full min-w-0',
    fieldFrame,
    fieldSize[compact ? 'compact' : 'md'],
    fieldPad,
    readOnlyLook,
    icon && withIcon,
  );
}

/** A single-line text field (also `type="email"`, `"number"`, …). */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { compact, icon, invalid, variant = 'field', className, type = 'text', ...props },
  ref,
) {
  const input = (
    <input
      ref={ref}
      type={type}
      aria-invalid={invalid || props['aria-invalid'] ? true : undefined}
      data-control={variant === 'bare' ? undefined : 'field'}
      className={cn(inputClass(variant, compact, icon !== undefined), !icon && className)}
      {...props}
    />
  );
  if (!icon) return input;
  return (
    <span className={cn('relative flex min-w-0', className)}>
      <span aria-hidden="true" data-field-icon="" className={iconClass}>
        {icon}
      </span>
      {input}
    </span>
  );
});

export type TextAreaProps = ComponentProps<'textarea'> & Omit<FieldOptions, 'icon' | 'compact'>;

/** A multi-line field: the same padding on every side, at least three lines. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { invalid, variant = 'field', className, rows = 3, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid || props['aria-invalid'] ? true : undefined}
      data-control={variant === 'bare' ? undefined : 'field'}
      className={cn(
        variant === 'inline'
          ? cn(inlineFrame, 'resize-none')
          : variant === 'bare'
            ? bareFrame
            : cn(
                'block min-h-[84px] w-full min-w-0 resize-y p-[11px] leading-5',
                fieldFrame,
                readOnlyLook,
              ),
        className,
      )}
      {...props}
    />
  );
});

/** True when the browser sizes a textarea to its content (`field-sizing: content`). */
const fieldSizing = () =>
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    ? CSS.supports('field-sizing', 'content')
    : false;

/** A title's one logical line: line breaks (typed, pasted, dropped) become spaces. */
export const flattenTitle = (text: string) => text.replace(/\r\n|\r|\n/g, ' ');

export type TitleAreaProps = Omit<TextAreaProps, 'rows' | 'onChange'> & {
  /** The new text, line breaks already replaced by spaces. */
  onValue: (text: string) => void;
};

/**
 * An item title (2026-12-29): a one-row textarea that grows with its content (no inner scroll, no
 * clipping; `field-sizing: content`, a measured height where it is not supported), so a long
 * title wraps visually but stays one logical line: Enter leaves the field (blur saves) and line
 * breaks become spaces. `onKeyDown` runs first; prevent its default to handle Enter yourself.
 */
/**
 * How the user last interacted (2026-12-30, decision 5): a key press (Tab, Enter or N that opened a
 * panel) makes the next title focus a keyboard focus with the ring; a pointer press does not.
 */
let lastInput: 'keyboard' | 'pointer' = 'pointer';
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', () => (lastInput = 'keyboard'), true);
  document.addEventListener('pointerdown', () => (lastInput = 'pointer'), true);
  document.addEventListener('mousedown', () => (lastInput = 'pointer'), true);
}

export const TitleArea = forwardRef<HTMLTextAreaElement, TitleAreaProps>(function TitleArea(
  { onValue, onKeyDown, onFocus, onBlur, className, value, ...props },
  forwarded,
) {
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      inner.current = el;
      if (typeof forwarded === 'function') forwarded(el);
      else if (forwarded) forwarded.current = el;
    },
    [forwarded],
  );
  // the fallback: the content height plus the borders (scrollHeight excludes them; the box is
  // border-box), measured again when the value changes and when the width changes (rewrapping)
  const measure = useCallback(() => {
    const el = inner.current;
    if (!el || fieldSizing()) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, []);
  useLayoutEffect(measure, [value, measure]);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || fieldSizing() || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      measure();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  return (
    <TextArea
      ref={setRef}
      rows={1}
      value={value}
      data-title-field=""
      className={cn('field-sizing-content block min-h-0 resize-none overflow-hidden', className)}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onChange={(e) => onValue(flattenTitle(e.target.value))}
      // the panels draw a title's focus ring only for keyboard focus (also an autofocus after a
      // panel opened from the keyboard), never after a click (decision 5; styles.css)
      onFocus={(e) => {
        if (lastInput === 'keyboard') e.currentTarget.setAttribute('data-keyboard-focus', '');
        onFocus?.(e);
      }}
      onBlur={(e) => {
        e.currentTarget.removeAttribute('data-keyboard-focus');
        onBlur?.(e);
      }}
      {...props}
    />
  );
});

type DateProps = Omit<TextInputProps, 'type' | 'icon' | 'variant'> & { showIcon?: boolean };

function parseTimeText(raw: string): string | null {
  const s = raw.trim().replace(/\u00a0/g, ' ');
  const m12 = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(s);
  if (m12) {
    let h = Number(m12[1]);
    const min = m12[2] !== undefined ? Number(m12[2]) : 0;
    if (h < 1 || h > 12 || min < 0 || min > 59) return null;
    const ampm = m12[3]!.toLowerCase();
    if (ampm === 'am') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }
  const m24 = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m24) {
    const h = Number(m24[1]);
    const min = Number(m24[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }
  return null;
}

function formatTimeValue(val: string, timeFormat: '24h' | '12h'): string {
  if (!/^\d{2}:\d{2}$/.test(val)) return val;
  return formatTime(`2000-01-01T${val}`, timeFormat).replace(/\u00a0/g, ' ');
}

/** A time field (`HH:mm`), formatted according to the user's `timeFormat` (`24h` or `12h`). */
export const TimeInput = forwardRef<HTMLInputElement, DateProps>(function TimeInput(
  { showIcon = false, value, onChange, onBlur, onFocus, ...props },
  ref,
) {
  const { timeFormat } = useDateTimeFormat();
  const strVal = typeof value === 'string' ? value : '';
  const formatted = formatTimeValue(strVal, timeFormat);
  const [text, setText] = useState(formatted);
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(formatted);

  if (shown !== formatted) {
    setShown(formatted);
    if (!focused) setText(formatted);
  }

  return (
    <TextInput
      ref={ref}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      icon={showIcon ? <Clock /> : undefined}
      placeholder={timeFormat === '12h' ? '2:00 PM' : '14:00'}
      value={text}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        const parsed = parseTimeText(text);
        if (parsed) {
          setText(formatTimeValue(parsed, timeFormat));
        } else {
          setText(formatted);
        }
        onBlur?.(e);
      }}
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const parsed = parseTimeText(next);
        if (parsed && onChange) {
          const synthetic = Object.create(e, {
            target: { value: Object.assign({}, e.target, { value: parsed }) },
            currentTarget: { value: Object.assign({}, e.currentTarget, { value: parsed }) },
          }) as ChangeEvent<HTMLInputElement>;
          onChange(synthetic);
        }
      }}
      {...props}
    />
  );
});

/** A search field: the magnifier 12 px inside the left edge. */
export const SearchInput = forwardRef<HTMLInputElement, Omit<TextInputProps, 'icon'>>(
  function SearchInput({ type = 'search', ...props }, ref) {
    return <TextInput ref={ref} type={type} icon={<Search />} {...props} />;
  },
);

export type FieldButtonProps = ComponentProps<'button'> & {
  compact?: boolean;
  icon?: ReactNode;
  /** The chevron at the right end (a field that opens a menu or a popover). */
  chevron?: boolean;
  /** Shown in the placeholder colour (nothing chosen yet). */
  placeholder?: boolean;
};

/**
 * A picker-style field (Repeat, Projects & Areas): a button that looks exactly like a text field,
 * its value at the same 12 px inset.
 */
export const FieldButton = forwardRef<HTMLButtonElement, FieldButtonProps>(function FieldButton(
  {
    compact,
    icon,
    chevron = true,
    placeholder = false,
    className,
    children,
    type = 'button',
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-control="field"
      className={cn(
        'relative flex w-full min-w-0 items-center gap-2 text-left',
        fieldFrame,
        fieldSize[compact ? 'compact' : 'md'],
        fieldPad,
        'hover:border-ink',
        icon !== undefined && withIcon,
        chevron && 'pr-9',
        placeholder && 'text-muted',
        className,
      )}
      {...props}
    >
      {icon !== undefined && (
        <span aria-hidden="true" data-field-icon="" className={cn(iconClass, '[&_svg]:size-4')}>
          {icon}
        </span>
      )}
      <span data-field-text="" className="min-w-0 flex-1 truncate">
        {children}
      </span>
      {chevron && (
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted"
        />
      )}
    </button>
  );
});

const choiceClass =
  'size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50';

/** A checkbox (native, the primary accent, the shared focus ring). */
export const Checkbox = forwardRef<HTMLInputElement, Omit<ComponentProps<'input'>, 'type'>>(
  function Checkbox({ className, ...props }, ref) {
    return <input ref={ref} type="checkbox" className={cn(choiceClass, className)} {...props} />;
  },
);

/** A radio button (native, the primary accent, the shared focus ring). */
export const Radio = forwardRef<HTMLInputElement, Omit<ComponentProps<'input'>, 'type'>>(
  function Radio({ className, ...props }, ref) {
    return <input ref={ref} type="radio" className={cn(choiceClass, className)} {...props} />;
  },
);
