import { Check, ChevronDown } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/utils.ts';
import { useLayer } from './layer.tsx';
import { fieldFrame, fieldPad, fieldSize } from './field.tsx';

const GAP = 4;

/** The nearest scrolling ancestor of `el`, or null. */
function scrollAreaOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

export type SelectOption<V extends string> = { value: V; label: ReactNode; text?: string };

/**
 * A styled single-choice field (the ARIA "select-only combobox" pattern): a button with role
 * `combobox` that looks like every other field and opens a `listbox` under it. The focus stays on
 * the button (`aria-activedescendant`), so it also works inside a modal sheet. Keys: ↓ / ↑ / Enter /
 * Space open it; ↓ ↑ Home End move; Enter, Space or Tab choose; Esc closes without a change; a
 * letter jumps to the next option starting with it.
 */
export function Select<V extends string>({
  value,
  onValueChange,
  options,
  id,
  disabled,
  compact,
  className,
  placeholder,
  invalid,
  labelId,
  ...aria
}: {
  value: V;
  onValueChange: (v: V) => void;
  options: readonly SelectOption<V>[];
  id?: string;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  /** Shown when `value` matches no option. */
  placeholder?: string;
  invalid?: boolean;
  /** The id of the visible label (`<label htmlFor>`): it also names the list. */
  labelId?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}) {
  const auto = useId();
  const buttonId = id ?? `${auto}-button`;
  const listId = `${auto}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const layer = useLayer();
  // the list is named like the field: its visible label (`labelId`, else a <label for>)
  /** The list's name taken from the field's <label for> (its id when it has one, else its text). */
  const [foundName, setFoundName] = useState<{ id?: string; text?: string }>({});
  const named = Boolean(labelId || aria['aria-labelledby'] || aria['aria-label']);
  const findLabel = () => {
    if (named) return;
    const l = document.querySelector(`label[for="${CSS.escape(buttonId)}"]`);
    if (l?.id) setFoundName({ id: l.id });
    else if (l?.textContent?.trim()) setFoundName({ text: l.textContent.trim() });
    else if (import.meta.env.DEV) console.warn('Select without an accessible name', buttonId);
  };
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];

  // Esc closes only the list: a window capture listener runs before Radix's document listener
  // (DismissableLayer), so an open list inside a Modal or Sheet never closes the dialog
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // only the Escape meant for this list: the focus is on its button or inside it
      const at = document.activeElement;
      if (at !== button.current && !(at && list.current?.contains(at))) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (t instanceof Node && (root.current?.contains(t) || list.current?.contains(t))) return;
      // the field's own label: its click toggles the button, which closes the list
      if (t instanceof Element && t.closest(`label[for="${CSS.escape(buttonId)}"]`)) return;
      setOpen(false);
    };
    // a press on that label keeps the focus on the button (no blur that would close it first)
    const onMouse = (e: MouseEvent) => {
      const t = e.target;
      if (t instanceof Element && t.closest(`label[for="${CSS.escape(buttonId)}"]`))
        e.preventDefault();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('mousedown', onMouse);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('mousedown', onMouse);
    };
  }, [open, buttonId]);

  // the list floats over the dialog (portalled into its layer): placed from the button's rect,
  // under it, or above it when there is no room below; follows scrolling and resizing
  useLayoutEffect(() => {
    if (!open) return;
    const placeList = () => {
      const el = list.current;
      const btn = button.current;
      if (!el || !btn) return;
      // out of the flow first (so the dialog around does not resize), then measure
      el.style.position = 'fixed';
      el.style.left = '0px';
      el.style.top = '0px';
      const b = btn.getBoundingClientRect();
      // the button scrolled out of its scroll area (the sheet's body): the list closes
      const area = scrollAreaOf(btn);
      if (area) {
        const a = area.getBoundingClientRect();
        if (b.bottom <= a.top || b.top >= a.bottom) {
          setOpen(false);
          return;
        }
      }
      // where (0, 0) of a fixed child lands: the viewport, or the layer when it is the containing
      // block (a translated or transformed Modal); measured, not read from CSS
      const origin = el.getBoundingClientRect();
      const height = el.offsetHeight; // borders included, capped by max-height
      const below = window.innerHeight - b.bottom;
      const up = below < height + GAP && b.top > below;
      // placed imperatively (React keeps only position: fixed), so every placement is written
      el.style.left = `${b.left - origin.left}px`;
      el.style.width = `${b.width}px`;
      el.style.top = `${(up ? b.top - GAP - height : b.bottom + GAP) - origin.top}px`;
    };
    placeList();
    const onScroll = (e: Event) => {
      // the list's own scrolling moves nothing
      if (e.target instanceof Node && list.current?.contains(e.target)) return;
      placeList();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', placeList);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', placeList);
    };
  }, [open, layer, options.length]);

  useEffect(() => {
    if (!open) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    findLabel();
    setActive(Math.max(selectedIndex, 0));
    setOpen(true);
  };
  const choose = (i: number) => {
    const o = options[i];
    setOpen(false);
    if (o && o.value !== value) onValueChange(o.value);
  };
  const textOf = (o: SelectOption<V>) =>
    (o.text ?? (typeof o.label === 'string' ? o.label : o.value)).toLowerCase();

  /** The next option after `from` whose text starts with the letter, or -1. */
  const matchFrom = (from: number, key: string) => {
    const k = key.toLowerCase();
    const n = options.length;
    for (let step = 1; step <= n; step++) {
      const i = (from + step) % n;
      const o = options[i];
      if (o && textOf(o).startsWith(k)) return i;
    }
    return -1;
  };
  const isLetter = (e: KeyboardEvent) =>
    e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey;

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      } else if (isLetter(e)) {
        // closed: a letter chooses the next matching option (select-only combobox)
        e.preventDefault();
        const i = matchFrom(Math.max(selectedIndex, 0), e.key);
        const o = options[i];
        if (o && o.value !== value) onValueChange(o.value);
      }
      return;
    }
    const last = options.length - 1;
    if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, last));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else if (e.key === 'Enter' || e.key === ' ') choose(active);
    else if (e.key === 'Tab') {
      choose(active);
      return;
    } else if (isLetter(e)) {
      const i = matchFrom(active, e.key);
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={root} className={cn('relative w-full min-w-0', className)}>
      <button
        ref={button}
        id={buttonId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-invalid={invalid ? true : undefined}
        disabled={disabled}
        data-control="field"
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
        className={cn(
          'relative flex w-full min-w-0 items-center pr-9 text-left',
          fieldFrame,
          fieldSize[compact ? 'compact' : 'md'],
          fieldPad,
          'enabled:hover:border-ink',
          !selected && 'text-muted',
        )}
        {...aria}
      >
        <span data-field-text="" className="min-w-0 flex-1 truncate">
          {selected ? selected.label : (placeholder ?? '')}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted"
        />
      </button>
      {createPortal(
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-labelledby={
            aria['aria-labelledby'] ??
            labelId ??
            foundName.id ??
            (aria['aria-label'] || foundName.text ? undefined : buttonId)
          }
          aria-label={aria['aria-label'] ?? foundName.text}
          // a press on the list (its scrollbar too) keeps the focus on the button
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          hidden={!open}
          style={{ position: 'fixed' }}
          className="z-50 max-h-64 min-w-40 overflow-y-auto rounded-lg border border-border bg-surface-raised p-1 text-sm text-ink shadow-lg"
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${i}`}
              data-index={i}
              role="option"
              aria-selected={o.value === value}
              // keep the focus on the button: a press does not blur it
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onPointerMove={() => setActive(i)}
              onClick={(e) => {
                // inside a <label> the click would bubble and re-open the list
                e.preventDefault();
                e.stopPropagation();
                choose(i);
              }}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5',
                i === active && 'bg-surface',
              )}
            >
              <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
                {o.value === value && <Check className="size-4" />}
              </span>
              {o.label}
            </li>
          ))}
        </ul>,
        layer ?? document.body,
      )}
    </div>
  );
}
