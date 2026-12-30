import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { useReducedMotion } from '../../lib/breakpoint.ts';
import { pushLayer } from '../../lib/layers.ts';
import { pressedOnToast } from '../../lib/toast.ts';
import { cn } from '../../lib/utils.ts';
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
 * (false), so a dirty guard there applies to all of them.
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
  'aria-label'?: string;
  'data-menu-sheet'?: string;
  'data-filter-sheet'?: string;
  'data-sheet'?: string;
  'data-testid'?: string;
}) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const reduced = useReducedMotion();
  const close = () => onOpenChange(false);
  const drag = useDragToClose({
    axis: 'y',
    sign: 1,
    share: DRAG_CLOSE_SHARE,
    minDistance: DRAG_CLOSE_MIN_PX,
    size: () => layer?.getBoundingClientRect().height || window.innerHeight,
    onClose: close,
    open,
    enabled: dismissible,
    captureOnDown: true,
    onTap: close,
  });
  // a tap on a toast (its Undo) is not a tap outside the sheet
  const outside = (e: Event) => {
    if (!dismissible || pressedOnToast(e.target)) e.preventDefault();
  };
  const block = dismissible ? undefined : (e: Event) => e.preventDefault();
  // the Toaster renders in here while it is open (lib/layers.ts)
  useEffect(() => {
    if (!open || !layer) return;
    return pushLayer(layer);
  }, [open, layer]);
  const setRefs = (el: HTMLDivElement | null) => {
    setLayer(el);
    assignRef(contentRef, el);
  };
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}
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
          onPointerDownOutside={outside}
          onInteractOutside={outside}
          onKeyDown={onKeyDown}
          style={dragStyle('y', 1, drag.offset, drag.dragging, reduced)}
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[calc(100dvh-3rem)] w-full flex-col rounded-t-2xl border border-b-0 border-border-card bg-surface-raised pb-[env(safe-area-inset-bottom)] text-ink shadow-xl focus:outline-none',
            // as tall as its content, at most nearly the full height (then the body scrolls)
            'min-[600px]:max-h-[calc(100dvh-1.5rem)] min-[600px]:max-w-[640px]',
            className,
          )}
        >
          <div data-swipe-handle="" className="shrink-0 touch-none select-none" {...drag.handlers}>
            {dismissible ? (
              <button
                type="button"
                aria-label="Close"
                data-sheet-handle=""
                className="flex h-11 w-full cursor-grab justify-center pt-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring active:cursor-grabbing"
                // a pointer tap is the drag's `onTap` (the handle captures the pointer); this
                // is Enter or Space (a click without a pointer, `detail` 0)
                onClick={(e) => {
                  if (e.detail === 0) close();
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
          <LayerContext.Provider value={layer}>
            {header}
            {top}
            <div
              data-sheet-body=""
              className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', bodyClassName)}
            >
              {children}
            </div>
            {footer}
          </LayerContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
