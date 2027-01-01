import { GripVertical } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type LiHTMLAttributes,
  type ReactNode,
  type RefObject,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useReducedMotion } from '../lib/breakpoint.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

/**
 * Lists and card columns reordered by drag (manual order, decision 1; live drag feedback,
 * 2026-12-29). With `enabled`, every item gets a six-dot drag handle:
 *
 * - Pointer: press the handle and move. A lifted copy follows the pointer and the list reflows live:
 *   the other items slide aside (~180 ms) and the dragged item's own slot stays in the list as a
 *   semi-transparent placeholder (40 % opacity) at its would-be position, also across columns. No
 *   frame on a target item. Release: the copy settles into the placeholder's place and `onMove` is
 *   called; Esc or a release outside the list restores the original order (animated).
 * - Keyboard: focus the handle and press ArrowUp / ArrowDown (Home / End: first / last; in columns
 *   ArrowLeft / ArrowRight move to the other column, and in the one-column layout Up / Down past the
 *   divider change the column). Each press moves at once; the moved item shows the same placeholder
 *   while the others slide. The change is announced and focus stays on the moved item's handle.
 * - `prefers-reduced-motion`: no slide or settle animation; the placeholder still moves.
 */
export interface SortableListProps<T> {
  items: T[];
  getId: (item: T) => string;
  getLabel: (item: T) => string;
  enabled: boolean;
  /** `toIndex` is the index in the list without the moved item. */
  /** Returns false when no move was started: the dropped order is dropped at once. */
  onMove: (id: string, toIndex: number) => boolean | void;
  renderItem: (item: T, handle: ReactNode) => ReactNode;
  getItemProps?: (item: T) => LiHTMLAttributes<HTMLLIElement>;
  className?: string;
  'aria-label'?: string;
}

/** Where an item is or goes: its column and the index in that column without the moved item. */
export interface Placement {
  col: number;
  index: number;
}

const SLIDE_MS = 180;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';
/** Pointer travel before a press on the handle becomes a drag (a click stays a click). */
const DRAG_THRESHOLD = 4;
/** A release further than this outside the list cancels the drag. */
const OUTSIDE_MARGIN = 48;
/** Auto-scroll band at the viewport's top and bottom while dragging. */
const SCROLL_EDGE = 48;
/** How long a pending order (dropped, not yet in the data) is kept at most. */
const PENDING_MS = 2000;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The translation of a running slide animation (computed transform), in px. */
function translateOf(el: Element): { dx: number; dy: number } {
  const t = typeof getComputedStyle === 'function' ? getComputedStyle(el).transform : '';
  if (!t || t === 'none') return { dx: 0, dy: 0 };
  const m = /matrix\(([^)]+)\)/.exec(t);
  if (!m?.[1]) return { dx: 0, dy: 0 };
  const v = m[1].split(',').map(Number);
  return { dx: v[4] || 0, dy: v[5] || 0 };
}

/** An element's place in the layout, without a running slide animation. */
function layoutRect(el: Element): Rect {
  const r = el.getBoundingClientRect();
  const { dx, dy } = translateOf(el);
  return { x: r.left - dx, y: r.top - dy, width: r.width, height: r.height };
}

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

interface DragState {
  id: string;
  origin: Placement;
  /** Null: the pointer is outside the list (a release cancels). */
  target: Placement | null;
  rect: Rect;
}

interface PointerTrack {
  id: string;
  origin: Placement;
  startX: number;
  startY: number;
  x: number;
  y: number;
  rect: Rect;
  started: boolean;
  target: Placement | null;
}

interface CoreOptions<T> {
  columns: T[][];
  getId: (item: T) => string;
  getLabel: (item: T) => string;
  enabled: boolean;
  onMove: (id: string, to: Placement) => boolean | void;
  /** The columns are stacked (one-column layout): Up / Down past a group's end change the column. */
  stacked: boolean;
  columnNames?: string[];
  renderItem: (item: T, handle: ReactNode) => ReactNode;
}

/** The shared drag core of `SortableList` and `SortableColumns`. */
function useSortable<T>({
  columns,
  getId,
  getLabel,
  enabled,
  onMove,
  stacked,
  columnNames,
  renderItem,
}: CoreOptions<T>) {
  const helpId = useId();
  const reduced = useReducedMotion();
  const rootRef = useRef<HTMLElement | null>(null);
  const columnEls = useRef<(HTMLElement | null)[]>([]);
  const itemEls = useRef(new Map<string, HTMLElement>());
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const focusAfter = useRef<string | null>(null);
  const track = useRef<PointerTrack | null>(null);
  const settle = useRef<{ id: string; x: number; y: number } | null>(null);
  const prevPos = useRef(new Map<string, { x: number; y: number }>());
  const [drag, setDrag] = useState<DragState | null>(null);
  const [pending, setPending] = useState<{ order: string[][]; sig: string } | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const ids = columns.map((c) => c.map(getId));
  const sig = ids.map((c) => c.join(',')).join('|');
  const byId = new Map<string, T>();
  for (const c of columns) for (const item of c) byId.set(getId(item), item);

  // a dropped order is shown until the data has it (the optimistic update is async)
  const base = pending && pending.sig === sig ? pending.order : ids;
  const order = drag ? placeInto(base, drag.id, drag.target ?? drag.origin) : base;

  // the data changed (the optimistic update, a rollback, a refetch): the dropped order is done
  if (pending && pending.sig !== sig) setPending(null);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setPending(null), PENDING_MS);
    return () => clearTimeout(t);
  }, [pending]);
  useEffect(() => {
    if (!flashId) return;
    const t = setTimeout(() => setFlashId(null), SLIDE_MS + 40);
    return () => clearTimeout(t);
  }, [flashId]);

  useEffect(() => {
    const id = focusAfter.current;
    if (id === null) return;
    focusAfter.current = null;
    handles.current.get(id)?.focus();
  });

  // FLIP: every item whose place changed slides from where it was shown to its new place
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) {
      prevPos.current = new Map();
      settle.current = null;
      return;
    }
    const rr = root.getBoundingClientRect();
    const next = new Map<string, { x: number; y: number }>();
    const from = settle.current;
    settle.current = null;
    itemEls.current.forEach((el, id) => {
      const { dx, dy } = translateOf(el);
      const r = el.getBoundingClientRect();
      const pos = { x: r.left - dx - rr.left, y: r.top - dy - rr.top };
      next.set(id, pos);
      if (reduced || typeof el.animate !== 'function') return;
      const prev = from?.id === id ? from : prevPos.current.get(id);
      if (!prev) return;
      // where it is shown now: the old place plus the running slide's offset
      const shownX = from?.id === id ? prev.x : prev.x + dx;
      const shownY = from?.id === id ? prev.y : prev.y + dy;
      const offX = shownX - pos.x;
      const offY = shownY - pos.y;
      if (Math.abs(offX) < 1 && Math.abs(offY) < 1) return;
      el.getAnimations?.().forEach((a) => a.cancel());
      el.animate(
        [{ transform: `translate(${offX}px, ${offY}px)` }, { transform: 'translate(0, 0)' }],
        { duration: SLIDE_MS, easing: EASING },
      );
    });
    prevPos.current = next;
  });

  const latest = useRef({ ids, onMove });
  useLayoutEffect(() => {
    latest.current = { ids, onMove };
  });

  /** The placement under the pointer, or null outside the list. */
  const hitTest = useCallback((x: number, y: number, dragId: string): Placement | null => {
    const root = rootRef.current;
    if (!root) return null;
    const rr = root.getBoundingClientRect();
    if (
      x < rr.left - OUTSIDE_MARGIN ||
      x > rr.right + OUTSIDE_MARGIN ||
      y < rr.top - OUTSIDE_MARGIN ||
      y > rr.bottom + OUTSIDE_MARGIN
    )
      return null;
    const cols = columnEls.current
      .map((el, c) => (el ? { el, c, r: el.getBoundingClientRect() } : null))
      .filter((v): v is { el: HTMLElement; c: number; r: DOMRect } => v !== null);
    if (cols.length === 0) return null;
    // side by side: the column under the pointer's x; stacked (narrow): under its y
    const sideBySide = cols.length > 1 && cols[1]!.r.left >= cols[0]!.r.right - 1;
    let best = cols[0]!;
    let bestD = Infinity;
    for (const col of cols) {
      const d = sideBySide
        ? Math.max(col.r.left - x, 0, x - col.r.right)
        : Math.max(col.r.top - y, 0, y - col.r.bottom);
      if (d < bestD) {
        bestD = d;
        best = col;
      }
    }
    let index = 0;
    for (const el of best.el.querySelectorAll<HTMLElement>(':scope > [data-sort-id]')) {
      if (el.dataset.sortId === dragId) continue;
      const r = layoutRect(el);
      if (y > r.y + r.height / 2) index++;
    }
    return { col: best.c, index };
  }, []);

  const finish = useCallback((drop: boolean) => {
    const t = track.current;
    track.current = null;
    document.body.style.removeProperty('user-select');
    document.body.style.removeProperty('cursor');
    if (!t?.started) return;
    const root = rootRef.current;
    const overlay = overlayRef.current;
    if (root && overlay) {
      const rr = root.getBoundingClientRect();
      const o = overlay.getBoundingClientRect();
      settle.current = { id: t.id, x: o.left - rr.left, y: o.top - rr.top };
    }
    setDrag(null);
    const to = t.target;
    if (drop && to && (to.col !== t.origin.col || to.index !== t.origin.index)) {
      const { ids: now, onMove: move } = latest.current;
      setPending({ order: placeInto(now, t.id, to), sig: now.map((c) => c.join(',')).join('|') });
      if (move(t.id, to) === false) setPending(null);
    }
  }, []);

  // window listeners while a press on a handle is tracked
  const [tracking, setTracking] = useState(false);
  useEffect(() => {
    if (!tracking) return;
    let frame = 0;
    const scroller = scrollParent(rootRef.current);
    const update = () => {
      const t = track.current;
      if (!t?.started) return;
      if (overlayRef.current)
        overlayRef.current.style.transform = `translate(${t.x - t.startX}px, ${t.y - t.startY}px)`;
      const target = hitTest(t.x, t.y, t.id);
      t.target = target;
      setDrag((d) =>
        d &&
        (d.target?.col !== target?.col ||
          d.target?.index !== target?.index ||
          (d.target === null) !== (target === null))
          ? { ...d, target }
          : d,
      );
    };
    const autoScroll = () => {
      frame = 0;
      const t = track.current;
      if (!t?.started || !scroller) return;
      const step = t.y < SCROLL_EDGE ? -12 : t.y > window.innerHeight - SCROLL_EDGE ? 12 : 0;
      if (step === 0) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop !== before) update();
      frame = requestAnimationFrame(autoScroll);
    };
    const onMovePointer = (e: PointerEvent) => {
      const t = track.current;
      if (!t) return;
      t.x = e.clientX;
      t.y = e.clientY;
      if (!t.started) {
        if (Math.hypot(t.x - t.startX, t.y - t.startY) < DRAG_THRESHOLD) return;
        t.started = true;
        document.body.style.setProperty('user-select', 'none');
        document.body.style.setProperty('cursor', 'grabbing');
        setDrag({ id: t.id, origin: t.origin, target: t.origin, rect: t.rect });
      }
      e.preventDefault();
      update();
      if (!frame && typeof requestAnimationFrame === 'function')
        frame = requestAnimationFrame(autoScroll);
    };
    const onUp = (e: PointerEvent) => {
      const t = track.current;
      if (t?.started) {
        t.x = e.clientX;
        t.y = e.clientY;
        t.target = hitTest(t.x, t.y, t.id);
      }
      finish(true);
      setTracking(false);
    };
    const onCancel = () => {
      finish(false);
      setTracking(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !track.current?.started) return;
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('pointermove', onMovePointer);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMovePointer);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [tracking, hitTest, finish]);

  const placementOf = (id: string): Placement | null => {
    for (let c = 0; c < ids.length; c++) {
      const i = ids[c]!.indexOf(id);
      if (i >= 0) return { col: c, index: i };
    }
    return null;
  };

  const onPointerDown = (id: string, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!enabled || e.button !== 0 || track.current) return;
    const origin = placementOf(id);
    const el = itemEls.current.get(id);
    if (!origin || !el) return;
    e.preventDefault();
    e.currentTarget.focus();
    track.current = {
      id,
      origin,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      rect: layoutRect(el),
      started: false,
      target: origin,
    };
    setTracking(true);
  };

  const colName = (c: number) => columnNames?.[c] ?? `column ${c + 1}`;

  const onKeyDown = (id: string, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const at = placementOf(id);
    if (!at) return;
    const len = (c: number) => ids[c]?.length ?? 0;
    const last = ids.length - 1;
    let to: Placement | null | undefined;
    switch (e.key) {
      case 'ArrowUp':
        to =
          at.index > 0
            ? { col: at.col, index: at.index - 1 }
            : stacked && at.col > 0
              ? { col: at.col - 1, index: len(at.col - 1) }
              : null;
        break;
      case 'ArrowDown':
        to =
          at.index < len(at.col) - 1
            ? { col: at.col, index: at.index + 1 }
            : stacked && at.col < last
              ? { col: at.col + 1, index: 0 }
              : null;
        break;
      case 'Home':
        to = { col: at.col, index: 0 };
        break;
      case 'End':
        to = { col: at.col, index: len(at.col) - 1 };
        break;
      case 'ArrowLeft':
        if (ids.length < 2) return;
        to = at.col > 0 ? { col: at.col - 1, index: Math.min(at.index, len(at.col - 1)) } : null;
        break;
      case 'ArrowRight':
        if (ids.length < 2) return;
        to = at.col < last ? { col: at.col + 1, index: Math.min(at.index, len(at.col + 1)) } : null;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (!to || (to.col === at.col && to.index === at.index)) return;
    const item = byId.get(id);
    focusAfter.current = id;
    setPending({ order: placeInto(ids, id, to), sig });
    setFlashId(id);
    if (onMove(id, to) === false) {
      setPending(null);
      setFlashId(null);
      return;
    }
    if (!item) return;
    const label = getLabel(item);
    setAnnouncement(
      to.col === at.col
        ? `Moved ${label} to position ${to.index + 1} of ${len(to.col)}`
        : `Moved ${label} to the ${colName(to.col)} column, position ${to.index + 1} of ${len(to.col) + 1}`,
    );
  };

  const handleFor = (item: T): ReactNode => {
    if (!enabled) return null;
    const id = getId(item);
    return (
      <Button
        variant="ghost"
        size="icon"
        type="button"
        ref={(el) => {
          if (el) handles.current.set(id, el);
          else handles.current.delete(id);
        }}
        aria-label={`Reorder ${getLabel(item)}`}
        aria-roledescription="drag handle"
        aria-describedby={helpId}
        data-drag-handle=""
        // above a row's stretched link (whole-row tap); no browser panning while dragging by touch
        className="relative z-10 cursor-grab touch-none rounded p-1 text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring active:cursor-grabbing"
        onPointerDown={(e) => onPointerDown(id, e)}
        onKeyDown={(e) => onKeyDown(id, e)}
      >
        <GripVertical aria-hidden="true" className="size-4" />
      </Button>
    );
  };

  const itemProps = (id: string) => ({
    'data-sort-id': id,
    'data-placeholder': drag?.id === id || flashId === id ? 'true' : undefined,
    ref: (el: HTMLElement | null) => {
      if (el) itemEls.current.set(id, el);
      else itemEls.current.delete(id);
    },
    className: cn(drag?.id === id || flashId === id ? 'opacity-40' : undefined),
  });

  const columnRef = (c: number) => (el: HTMLElement | null) => {
    columnEls.current[c] = el;
  };

  /** The lifted copy that follows the pointer (aria-hidden, inert, outside the list). */
  const overlay = (wrap: (child: ReactNode) => ReactNode): ReactNode => {
    if (!drag || typeof document === 'undefined') return null;
    const item = byId.get(drag.id);
    if (!item) return null;
    const style: CSSProperties = {
      position: 'fixed',
      left: drag.rect.x,
      top: drag.rect.y,
      width: drag.rect.width,
      pointerEvents: 'none',
      zIndex: 60,
    };
    const lifted = (
      <span aria-hidden="true" className="rounded p-1 text-muted">
        <GripVertical aria-hidden="true" className="size-4" />
      </span>
    );
    return createPortal(
      <div
        ref={(el) => {
          overlayRef.current = el;
          // the pointer's offset since the press (later moves set it directly, no re-render)
          const t = track.current;
          if (el && t) el.style.transform = `translate(${t.x - t.startX}px, ${t.y - t.startY}px)`;
        }}
        aria-hidden="true"
        inert
        data-drag-overlay=""
        style={style}
        className="cursor-grabbing rounded-xl shadow-lg"
      >
        {wrap(renderItem(item, lifted))}
      </div>,
      document.body,
    );
  };

  const live = (
    <>
      {enabled && (
        <span id={helpId} className="sr-only">
          {ids.length > 1
            ? 'Press the arrow keys to move, Left or Right to move to the other column, Home or End to move to the start or end.'
            : 'Press the arrow keys to move, Home or End to move to the start or end.'}
        </span>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );

  const setRoot = (el: HTMLElement | null) => {
    rootRef.current = el;
  };

  return {
    setRoot,
    columnRef,
    order,
    byId,
    dragging: drag !== null,
    handleFor,
    itemProps,
    overlay,
    live,
  };
}

/** `ids` with `id` taken out and put at `to` (the index without it). */
function placeInto(ids: string[][], id: string, to: Placement): string[][] {
  const out = ids.map((c) => c.filter((x) => x !== id));
  const col = out[to.col];
  if (col) col.splice(Math.min(to.index, col.length), 0, id);
  return out;
}

export function SortableList<T>({
  items,
  getId,
  getLabel,
  enabled,
  onMove,
  renderItem,
  getItemProps,
  className,
  'aria-label': ariaLabel,
}: SortableListProps<T>) {
  const s = useSortable({
    columns: [items],
    getId,
    getLabel,
    enabled,
    onMove: (id, to) => onMove(id, to.index),
    stacked: false,
    renderItem,
  });
  return (
    <>
      <ul
        aria-label={ariaLabel}
        className={className}
        ref={(el) => {
          s.setRoot(el);
          s.columnRef(0)(el);
        }}
      >
        {(s.order[0] ?? []).map((id) => {
          const item = s.byId.get(id);
          if (item === undefined) return null;
          const p = s.itemProps(id);
          const extra = getItemProps?.(item);
          return (
            <li
              key={id}
              data-id={id}
              {...extra}
              {...p}
              className={cn('list-none', extra?.className, p.className)}
            >
              {renderItem(item, s.handleFor(item))}
            </li>
          );
        })}
      </ul>
      {s.overlay((child) => (
        // the list's own classes, so the row looks (and its container queries match) as in it
        <ul className={cn(className, 'overflow-hidden')}>
          <li className="list-none">{child}</li>
        </ul>
      ))}
      {s.live}
    </>
  );
}

export interface SortableColumnsProps<T> {
  items: T[];
  getId: (item: T) => string;
  getLabel: (item: T) => string;
  /**
   * Manual order: the item's stored column (0 left, 1 right; `items` in (column, position) order).
   * Absent: the items are laid out in their order into the shorter column (measured heights;
   * alternating when nothing can be measured), and dragging is off.
   */
  columnOf?: (item: T) => number;
  enabled: boolean;
  /** `to.index` is the index in the target column without the moved item. */
  onMove: (id: string, to: Placement) => boolean | void;
  renderItem: (item: T, handle: ReactNode) => ReactNode;
  /** Classes of each column's box (a column without items has none unless dragging). */
  columnClassName?: string;
  'aria-label'?: string;
  /**
   * The layout: `auto` (default) two columns while the list is at least 600 px wide (container
   * query), else one; `one` / `two` force it (tests, stories).
   */
  layout?: 'auto' | 'one' | 'two';
}

/** Below this list width the two columns stack (one column: the left group, then the right). */
export const COLUMNS_MIN_WIDTH = 600;
const GAP = 16;

/** The list's width from a ResizeObserver (0 when it cannot be measured, e.g. jsdom). */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/**
 * Two independent card columns (Projects Active list and Areas, 2026-12-29): each column stacks its
 * cards directly under each other. Below 600 px of list width one column: the left group, a thin
 * divider (manual order only), then the right group. In manual order a card can be dragged within
 * its column or into the other one (an empty column shows a drop zone while dragging; in the one-column
 * layout the divider separates the groups: above it the left column, below it the right).
 */
export function SortableColumns<T>({
  items,
  getId,
  getLabel,
  columnOf,
  enabled: enabledProp,
  onMove,
  renderItem,
  columnClassName,
  'aria-label': ariaLabel,
  layout = 'auto',
}: SortableColumnsProps<T>) {
  const manual = columnOf !== undefined;
  const enabled = enabledProp && manual;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const width = useWidth(rootRef);
  const stacked = layout === 'one' || (layout === 'auto' && width > 0 && width < COLUMNS_MIN_WIDTH);
  const columns = useAutoColumns(items, getId, columnOf, stacked, rootRef, width);
  const s = useSortable({
    columns,
    getId,
    getLabel,
    enabled,
    onMove,
    stacked,
    columnNames: ['left', 'right'],
    renderItem,
  });

  const two =
    layout === 'two'
      ? 'flex-row items-start'
      : layout === 'one'
        ? ''
        : '@min-[600px]/cards:flex-row @min-[600px]/cards:items-start';
  const divider =
    !manual || layout === 'two' ? 'hidden' : layout === 'one' ? '' : '@min-[600px]/cards:hidden';

  return (
    <>
      <div
        role="list"
        aria-label={ariaLabel}
        data-layout={stacked ? 'one' : 'two'}
        className="@container/cards"
        ref={(el) => {
          rootRef.current = el;
          s.setRoot(el);
        }}
      >
        <div className={cn('flex flex-col gap-4', two)}>
          {[0, 1].map((c) => {
            const col = s.order[c] ?? [];
            const empty = col.length === 0;
            return [
              <div
                key={`col-${c}`}
                data-column={c}
                data-drop-zone={empty && s.dragging ? '' : undefined}
                ref={s.columnRef(c)}
                className={cn(
                  'flex min-w-0 flex-1 flex-col',
                  !empty && columnClassName,
                  empty && s.dragging && 'min-h-20 rounded-xl border-2 border-dashed border-border',
                )}
              >
                {col.map((id) => {
                  const item = s.byId.get(id);
                  if (item === undefined) return null;
                  const p = s.itemProps(id);
                  return (
                    <div key={id} role="listitem" {...p}>
                      {renderItem(item, s.handleFor(item))}
                    </div>
                  );
                })}
              </div>,
              c === 0 ? (
                <div
                  key="divider"
                  aria-hidden="true"
                  data-part="column-divider"
                  className={cn('h-px shrink-0 bg-border', divider)}
                />
              ) : null,
            ];
          })}
        </div>
      </div>
      {s.overlay((child) => (
        <div className={cn('flex flex-col', columnClassName)}>{child}</div>
      ))}
      {s.live}
    </>
  );
}

/**
 * The columns: manual (`columnOf`) by the stored column, keeping the order; otherwise each next item
 * into the shorter column by measured height (ties left; all into one while stacked), alternating
 * while nothing can be measured.
 */
function useAutoColumns<T>(
  items: T[],
  getId: (item: T) => string,
  columnOf: ((item: T) => number) | undefined,
  stacked: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  /** The list's width: card heights follow it. */
  width: number,
): T[][] {
  const [heights, setHeights] = useState<Map<string, number>>(new Map());
  useLayoutEffect(() => {
    if (columnOf) return;
    const root = rootRef.current;
    if (!root) return;
    const next = new Map<string, number>();
    root
      .querySelectorAll<HTMLElement>('[data-sort-id]')
      // the content's height: a column's divider border (divide-y) depends on the place and must
      // not feed back into the layout
      .forEach((el) => {
        const content = el.firstElementChild as HTMLElement | null;
        next.set(el.dataset.sortId ?? '', (content ?? el).offsetHeight);
      });
    let same = next.size === heights.size;
    if (same)
      for (const [k, v] of next) if (Math.abs((heights.get(k) ?? -10) - v) > 1) same = false;
    if (!same) setHeights(next);
  }, [columnOf, rootRef, heights, items, stacked, width]);
  if (columnOf) {
    const out: T[][] = [[], []];
    for (const item of items) out[columnOf(item) === 1 ? 1 : 0]!.push(item);
    return out;
  }
  if (stacked) return [items, []];
  const measured = items.length > 0 && items.every((i) => (heights.get(getId(i)) ?? 0) > 0);
  const out: T[][] = [[], []];
  const total = [0, 0];
  items.forEach((item, i) => {
    const c = measured ? (total[1]! < total[0]! ? 1 : 0) : i % 2;
    out[c]!.push(item);
    total[c]! += (heights.get(getId(item)) ?? 0) + GAP;
  });
  return out;
}

/** The cursor list's "load more": loads when scrolled into view (and by click). */
export function LoadMore({
  hasMore,
  loading,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const load = useRef(onLoad);
  useEffect(() => {
    load.current = onLoad;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) load.current();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore]);
  if (!hasMore) return null;
  return (
    <Button
      variant="link"
      size="sm"
      ref={ref}
      type="button"
      disabled={loading}
      onClick={onLoad}
      className="mx-auto mt-4 block text-sm text-primary underline-offset-4 hover:underline disabled:opacity-50"
    >
      {loading ? 'Loading…' : 'Load more'}
    </Button>
  );
}
