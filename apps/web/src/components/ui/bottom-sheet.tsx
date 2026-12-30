import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { useNarrow, useReducedMotion } from '../../lib/breakpoint.ts';
import { pushLayer } from '../../lib/layers.ts';
import { pressedOnToast } from '../../lib/toast.ts';
import { cn } from '../../lib/utils.ts';
import { scrollIntoScroller, useViewportInset } from '../../lib/visual-viewport.ts';
import { LayerContext } from './layer.tsx';

/** Released past this share of the sheet's height, a drag closes it. */
export const DRAG_CLOSE_SHARE = 0.3;
/** …but at least this far (px), so a tiny drag never closes a short sheet (2026-12-30). */
export const DRAG_CLOSE_MIN_PX = 120;
/** A downward flick (px/ms over the last moves) closes it whatever the distance… */
export const FLICK_VELOCITY = 0.5;
/** …once it moved at least this far (a tap with a jitter is no flick). */
export const FLICK_MIN_PX = 24;
/** Movement (px) after which a press on the handle is a drag, not a tap (no Close on release). */
const TAP_SLOP_PX = 6;

/**
 * Drag-to-close along one axis (the sheets: down; the drawer: left). `sign` +1 follows positive
 * movement (down), -1 negative (left). Returns the offset (≥ 0, px) and pointer handlers; `onClose`
 * runs on a release past `share` of `size()` or after a fast flick. The offset stays while the
 * close animation runs from it, and snaps back when the owner stays open (a dirty guard said no).
 */
export function useDragToClose({
  axis,
  sign,
  share,
  minDistance = 0,
  size,
  onClose,
  open,
  enabled = true,
  captureOnDown = false,
  onTap,
}: {
  axis: 'x' | 'y';
  sign: 1 | -1;
  share: number;
  /** The release distance never needs less than this (px). */
  minDistance?: number;
  size: () => number;
  onClose: () => void;
  open: boolean;
  enabled?: boolean;
  /**
   * Capture the pointer at the press (a handle: a fast first move may leave it); then a release
   * without a drag is a tap (`onTap`), as the click goes to the capturing element.
   */
  captureOnDown?: boolean;
  onTap?: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<number | null>(null);
  const samples = useRef<{ t: number; v: number }[]>([]);
  const moved = useRef(false);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // a new opening starts at rest
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setOffset(0);
  }

  const pos = (e: PointerEvent) => (axis === 'y' ? e.clientY : e.clientX);
  const reset = () => {
    start.current = null;
    samples.current = [];
    setDragging(false);
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (!enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    start.current = pos(e);
    moved.current = false;
    samples.current = [{ t: performance.now(), v: 0 }];
    if (captureOnDown) e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    if (start.current === null) return;
    const d = Math.max(0, sign * (pos(e) - start.current));
    if (!moved.current && d > TAP_SLOP_PX) {
      moved.current = true;
      setDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    if (!moved.current) return;
    samples.current = [...samples.current.slice(-4), { t: performance.now(), v: d }];
    setOffset(d);
  };
  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    if (start.current === null) return;
    const d = Math.max(0, sign * (pos(e) - start.current));
    const first = samples.current[0]!;
    const dt = performance.now() - first.t;
    const velocity = dt > 0 ? (d - first.v) / dt : Infinity;
    const wasDrag = moved.current;
    reset();
    // the click that follows the release reads `moved`; nothing later may (a keyboard click)
    setTimeout(() => {
      moved.current = false;
    }, 0);
    if (!wasDrag) {
      setOffset(0);
      onTap?.();
      return;
    }
    const limit = Math.max((size() || 0) * share, minDistance);
    if (d > limit || (d >= FLICK_MIN_PX && velocity > FLICK_VELOCITY)) {
      setOffset(d);
      onClose();
      // a guard kept it open: back to rest
      setTimeout(() => {
        if (openRef.current) setOffset(0);
      }, 0);
    } else setOffset(0);
  };
  const onPointerCancel = () => {
    reset();
    setOffset(0);
  };
  return {
    offset,
    dragging,
    /** Forget a drag (a key press: a keyboard click is never the end of a drag). */
    clearDrag: () => {
      moved.current = false;
    },
    /** True once right after a drag: the click that follows the release is not a tap. */
    wasDragged: () => {
      const m = moved.current;
      moved.current = false;
      return m;
    },
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
  };
}

// The open sheets, the top one last (2026-12-30): a sheet opened from inside another one covers
// it (its top edge at or above the lower sheet's top), the lower one stays mounted behind with its
// handle hidden. Not the drawer and no popover: only BottomSheet registers here.
// In opening order, except that a sheet rendered inside another (React tree, through portals) is
// always above it: nested sheets mounted open in one commit register inner first.
interface SheetToken {
  parent: SheetToken | null;
}
let sheetEntries: { el: HTMLElement; token: SheetToken }[] = [];
let sheetStack: HTMLElement[] = [];
const sheetListeners = new Set<() => void>();
const emitSheets = () => sheetListeners.forEach((l) => l());
const isInside = (t: SheetToken, outer: SheetToken) => {
  for (let p = t.parent; p; p = p.parent) if (p === outer) return true;
  return false;
};
function pushSheet(el: HTMLElement, token: SheetToken): () => void {
  // below the first open sheet rendered inside this one, else on top
  const i = sheetEntries.findIndex((e) => isInside(e.token, token));
  const entry = { el, token };
  sheetEntries =
    i < 0
      ? [...sheetEntries, entry]
      : [...sheetEntries.slice(0, i), entry, ...sheetEntries.slice(i)];
  sheetStack = sheetEntries.map((e) => e.el);
  emitSheets();
  return () => {
    sheetEntries = sheetEntries.filter((e) => e.el !== el);
    sheetStack = sheetEntries.map((e) => e.el);
    emitSheets();
  };
}
/** The sheet this one is rendered inside (React tree, through portals). */
const SheetParentContext = createContext<SheetToken | null>(null);
/** The trigger of each open sheet that has one: the opener to fall back to (see `opener`). */
const sheetTriggers = new WeakMap<HTMLElement, HTMLElement>();
const subscribeSheets = (l: () => void) => {
  sheetListeners.add(l);
  return () => {
    sheetListeners.delete(l);
  };
};
/** The open sheet directly below `el` (null: none, or `el` is not open). */
function useSheetBelow(el: HTMLElement | null): HTMLElement | null {
  return useSyncExternalStore(
    subscribeSheets,
    () => {
      const i = el ? sheetStack.indexOf(el) : -1;
      return i > 0 ? sheetStack[i - 1]! : null;
    },
    () => null,
  );
}
/** True while another sheet is open above `el`. */
function useSheetCovered(el: HTMLElement | null): boolean {
  return useSyncExternalStore(
    subscribeSheets,
    () => {
      const i = el ? sheetStack.indexOf(el) : -1;
      return i >= 0 && i < sheetStack.length - 1;
    },
    () => false,
  );
}

/**
 * The minimum height (px) that puts a sheet's top edge at or above the top edge of `below`
 * (sheets sit on the bottom of the viewport); follows `below`'s size and the window.
 */
function useCoverHeight(below: HTMLElement | null): number | undefined {
  const [cover, setCover] = useState<{ el: HTMLElement; h: number } | null>(null);
  useLayoutEffect(() => {
    if (!below) return;
    const measure = () => {
      const top = below.getBoundingClientRect().top;
      setCover({ el: below, h: Math.max(0, Math.ceil(window.innerHeight - top)) });
    };
    measure();
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(below);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [below]);
  return below && cover?.el === below ? cover.h : undefined;
}

/** Scrolls the focused element inside `body` into view (the body scrolls, never the page). */
function revealFocusedIn(body: HTMLElement) {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== body && body.contains(active))
    scrollIntoScroller(active, body);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

/** The inline style of a dragged overlay: follows the pointer, snaps back with a transition. */
export function dragStyle(
  axis: 'x' | 'y',
  sign: 1 | -1,
  offset: number,
  dragging: boolean,
  reducedMotion: boolean,
): CSSProperties | undefined {
  const transition = dragging || reducedMotion ? undefined : 'transform 200ms ease-out';
  if (offset === 0) return transition && !dragging ? { transition } : undefined;
  const t = axis === 'y' ? `translateY(${offset}px)` : `translateX(${sign * offset}px)`;
  return { transform: t, transition };
}

/**
 * The one modal window of the web (2026-12-29): every dialog, picker, confirm, item panel, the
 * search palette and the narrow ⋯ menus and Filters. Below 600 px a bottom sheet over the full
 * width with a strip of the page visible above it; from 600 px the same sheet centred, at most
 * 640 px wide. At every width as tall as its content, at most nearly the full height (below 600 px
 * 3 rem of the page stay visible, from 600 px 1.5 rem), then its body scrolls. Radix Dialog: focus trap, focus back to the trigger (or the
 * element focused before), Escape and a tap on the scrim close it (`dismissible`). A grab handle
 * at the top (a "Close" button for assistive tech, 44 px tall) drags it down: released past 30 %
 * of its height (at least 120 px) or after a fast flick it closes, else it snaps back. Only the handle drags (inner
 * content scrolls freely). Every close (Escape, scrim, handle, drag) goes through `onOpenChange`
 * (false), so a dirty guard there applies to all of them. A sheet opened from inside another
 * one (2026-12-30) is at least as tall as it (its top edge at or above the lower one's, then its
 * content grows it up to the maximum); the lower one stays mounted behind its own scrim with its
 * handle hidden, and only the top one closes on Escape, scrim or handle (Radix layers).
 */
export function BottomSheet({
  open,
  onOpenChange,
  trigger,
  title,
  hideTitle = false,
  titleClassName,
  description,
  hideDescription = false,
  header,
  top,
  footer,
  children,
  dismissible = true,
  onEscapeKeyDown,
  onOpenAutoFocus,
  onKeyDown,
  contentRef,
  bodyClassName,
  className,
  minHeight,
  ...rest
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it (a single element); focus returns to it. */
  trigger?: ReactElement;
  /** The accessible name; shown under the handle unless `hideTitle`. */
  title: ReactNode;
  hideTitle?: boolean;
  titleClassName?: string;
  description?: ReactNode;
  /** Only for assistive tech (no visible band), e.g. the title again. */
  hideDescription?: boolean;
  /** A bar under the handle (an item panel's close button, breadcrumb, …). */
  header?: ReactNode;
  /** Pinned above the scrolling body, under the header. */
  top?: ReactNode;
  /** Pinned under the scrolling body. */
  footer?: ReactNode;
  children?: ReactNode;
  /** False: Escape, the scrim and the handle do not close it (it needs an explicit action). */
  dismissible?: boolean;
  onEscapeKeyDown?: (e: globalThis.KeyboardEvent) => void;
  onOpenAutoFocus?: (e: Event) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  contentRef?: Ref<HTMLDivElement>;
  bodyClassName?: string;
  className?: string;
  /** A minimum height (px), e.g. a drill-down that must not shrink; the cover rule still applies. */
  minHeight?: number;
  'aria-label'?: string;
  'data-menu-sheet'?: string;
  'data-filter-sheet'?: string;
  'data-sheet'?: string;
  'data-testid'?: string;
}) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  // focus goes back to the opener without scrolling (a covered sheet keeps its scroll, 2026-12-30)
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const reduced = useReducedMotion();
  const close = () => onOpenChange(false);
  // covered by a sheet above: its handle neither drags nor closes
  const covered = useSheetCovered(open ? layer : null);
  const drag = useDragToClose({
    axis: 'y',
    sign: 1,
    share: DRAG_CLOSE_SHARE,
    minDistance: DRAG_CLOSE_MIN_PX,
    size: () => layer?.getBoundingClientRect().height || window.innerHeight,
    onClose: close,
    open,
    enabled: dismissible && !covered,
    captureOnDown: true,
    onTap: close,
  });
  // a tap on a toast (its Undo) is not a tap outside the sheet
  const outside = (e: Event) => {
    // nor is a press on a covered sheet below (only reachable without the scrim, e.g. scripted)
    const onCovered =
      e.target instanceof Element && e.target.closest('[data-sheet-covered]') !== null;
    if (!dismissible || pressedOnToast(e.target) || onCovered) e.preventDefault();
  };
  const block = dismissible ? undefined : (e: Event) => e.preventDefault();
  // the Toaster renders in here while it is open (lib/layers.ts)
  useEffect(() => {
    if (!open || !layer) return;
    return pushLayer(layer);
  }, [open, layer]);
  // the sheet stack: covering the sheet below, hiding the handle while covered
  const parent = useContext(SheetParentContext);
  const token = useMemo<SheetToken>(() => ({ parent }), [parent]);
  useLayoutEffect(() => {
    if (!open || !layer) return;
    if (triggerRef.current) sheetTriggers.set(layer, triggerRef.current);
    return pushSheet(layer, token);
  }, [open, layer, token]);
  // the element focused when it opened, and, when that one sits in another sheet or a flyout menu
  // (a ⋯ entry, closing at the same moment), that sheet's or menu's trigger: focus returns there
  const opener = useRef<{ el: HTMLElement | null; fallback: HTMLElement | null }>({
    el: null,
    fallback: null,
  });
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    // never the body: nothing had the focus
    const el = active instanceof HTMLElement && active !== document.body ? active : null;
    const host = el?.closest<HTMLElement>('[data-sheet-content]');
    // a wide ⋯ flyout's entry: the button that controls that menu
    const menu = el?.closest<HTMLElement>('[role="menu"][id]');
    const menuTrigger = menu
      ? document.querySelector<HTMLElement>(
          `[aria-controls="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(menu.id) : menu.id}"]`,
        )
      : null;
    opener.current = { el, fallback: (host && sheetTriggers.get(host)) ?? menuTrigger };
  }, [open]);
  const lastBelow = useRef<HTMLElement | null>(null);
  const below = useSheetBelow(open ? layer : null);
  useEffect(() => {
    if (below) lastBelow.current = below;
  }, [below]);
  const cover = useCoverHeight(below);
  const floor = Math.max(cover ?? 0, minHeight ?? 0);
  const moved = dragStyle('y', 1, drag.offset, drag.dragging, reduced);
  // the floor never beats the maximum height (the class clamps `--sheet-floor` to it)
  const floorStyle: CSSProperties | undefined =
    floor > 0 ? ({ ...moved, '--sheet-floor': `${floor}px` } as CSSProperties) : moved;
  // the on-screen keyboard (2026-12-30): the sheet sits on top of it and fits the visual viewport
  // minus the top gap, so its handle, header and the focused field stay on screen; no minimum
  // height then (a panel's or the cover floor would push its top out)
  const inset = useViewportInset(open);
  // the top gap follows the width live (3 rem below 600 px, 1.5 rem from 600 px)
  const narrow = useNarrow();
  const gap = narrow ? '3rem' : '1.5rem';
  const style: CSSProperties | undefined = inset
    ? {
        ...floorStyle,
        bottom: `${inset.bottom}px`,
        maxHeight: `calc(${inset.height}px - ${gap})`,
        minHeight: 0,
      }
    : floorStyle;
  // the focused field is scrolled into view inside the body (never the page), also when the
  // keyboard shrinks the sheet after the focus moved
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (inset && bodyRef.current) revealFocusedIn(bodyRef.current);
  }, [inset]);
  const setRefs = (el: HTMLDivElement | null) => {
    setLayer(el);
    assignRef(contentRef, el);
  };
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && (
        <DialogPrimitive.Trigger ref={triggerRef} asChild>
          {trigger}
        </DialogPrimitive.Trigger>
      )}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-overlay-scrim=""
          data-sheet-overlay=""
          data-testid="sheet-scrim"
          className="fixed inset-0 z-40 bg-scrim"
        />
        <DialogPrimitive.Content
          ref={setRefs}
          data-sheet-content=""
          aria-modal="true"
          {...(description ? {} : { 'aria-describedby': undefined })}
          {...rest}
          onEscapeKeyDown={(e) => {
            onEscapeKeyDown?.(e);
            block?.(e);
          }}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={(e) => {
            const t = triggerRef.current;
            if (t?.isConnected) {
              e.preventDefault();
              t.focus({ preventScroll: true });
              return;
            }
            // no trigger (a Modal): the element focused when it opened, else the sheet below
            const { el, fallback } = opener.current;
            const back = [el, fallback, lastBelow.current].find(
              (x) =>
                x !== document.body &&
                x?.isConnected &&
                !x.closest('[data-sheet-content][data-state="closed"]'),
            );
            e.preventDefault();
            back?.focus({ preventScroll: true });
          }}
          onPointerDownOutside={outside}
          onInteractOutside={outside}
          onKeyDown={onKeyDown}
          data-sheet-covered={covered ? '' : undefined}
          data-keyboard={inset ? '' : undefined}
          style={style}
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[calc(100dvh-3rem)] w-full flex-col rounded-t-2xl border border-b-0 border-border-card bg-surface-raised pb-[env(safe-area-inset-bottom)] text-ink shadow-xl focus:outline-none',
            // as tall as its content, at most nearly the full height (then the body scrolls)
            'min-[600px]:max-h-[calc(100dvh-1.5rem)] min-[600px]:max-w-[640px]',
            className,
            // covering the sheet below / not shrinking while drilling, never above the maximum;
            // after `className`, so a caller's min-h-* (an item panel's) never drops it
            floor > 0 &&
              'min-h-[min(var(--sheet-floor),calc(100dvh-3rem))] min-[600px]:min-h-[min(var(--sheet-floor),calc(100dvh-1.5rem))]',
          )}
        >
          <div
            data-swipe-handle=""
            // covered by a sheet above: no handle (visibility keeps the layout and the scroll)
            className={cn('shrink-0 touch-none select-none', covered && 'invisible')}
            aria-hidden={covered || undefined}
            {...drag.handlers}
          >
            {dismissible ? (
              <button
                type="button"
                aria-label="Close"
                data-sheet-handle=""
                className="flex h-11 w-full cursor-grab justify-center pt-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring active:cursor-grabbing"
                // a pointer tap is the drag's `onTap` (the handle captures the pointer); this
                // is Enter or Space (a click without a pointer, `detail` 0)
                onClick={(e) => {
                  if (e.detail === 0 && !covered) close();
                }}
              >
                <span aria-hidden="true" className="h-1 w-10 rounded-full bg-border-strong" />
              </button>
            ) : (
              <div aria-hidden="true" className="flex h-11 justify-center pt-2">
                <span className="h-1 w-10 rounded-full bg-border-strong" />
              </div>
            )}
          </div>
          <DialogPrimitive.Title
            className={cn(
              hideTitle
                ? 'sr-only'
                : 'truncate px-4 pb-1 text-[13px] font-semibold text-muted max-[600px]:px-edge',
              titleClassName,
            )}
          >
            {title}
          </DialogPrimitive.Title>
          {description && (
            <DialogPrimitive.Description
              className={
                hideDescription ? 'sr-only' : 'px-6 pb-2 text-sm text-muted max-[600px]:px-edge'
              }
            >
              {description}
            </DialogPrimitive.Description>
          )}
          <SheetParentContext.Provider value={token}>
            <LayerContext.Provider value={layer}>
              {header}
              {top}
              <div
                ref={bodyRef}
                onFocus={() => {
                  if (inset && bodyRef.current) revealFocusedIn(bodyRef.current);
                }}
                data-sheet-body=""
                className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', bodyClassName)}
              >
                {children}
              </div>
              {footer}
            </LayerContext.Provider>
          </SheetParentContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
