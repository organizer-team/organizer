import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useRef, useState, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';
import { LayerContext } from './layer.tsx';

/** How far (px) the sheet must be dragged down before it closes on release. */
export const SWIPE_CLOSE_PX = 80;

/**
 * A modal sheet at the bottom of the screen (narrow screens, below 600 px: ⋯ menus and the
 * Filters sheet). Radix Dialog: focus trap, Escape and a tap outside close it, focus returns to
 * `trigger`. Dragging the handle or the title down past `SWIPE_CLOSE_PX` closes it too.
 */
export function BottomSheet({
  open,
  onOpenChange,
  trigger,
  title,
  titleClassName,
  footer,
  children,
  ...rest
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it (a single element); focus returns to it. */
  trigger: ReactElement;
  title: ReactNode;
  titleClassName?: string;
  /** Pinned under the scrolling body. */
  footer?: ReactNode;
  children: ReactNode;
  'data-menu-sheet'?: string;
  'data-filter-sheet'?: string;
}) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    start.current = e.clientY;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current === null) return;
    setDrag(Math.max(0, e.clientY - start.current));
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current === null) return;
    const dy = e.clientY - start.current;
    start.current = null;
    setDrag(0);
    if (dy > SWIPE_CLOSE_PX) onOpenChange(false);
  };
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(o) => {
        setDrag(0);
        onOpenChange(o);
      }}
    >
      <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay data-sheet-overlay="" className="fixed inset-0 z-40 bg-ink/40" />
        <DialogPrimitive.Content
          ref={setLayer}
          aria-describedby={undefined}
          {...rest}
          style={drag > 0 ? { transform: `translateY(${drag}px)` } : undefined}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85vh] flex-col rounded-t-2xl border border-border-card bg-surface-raised pb-[max(0.5rem,env(safe-area-inset-bottom))] text-ink shadow-xl focus:outline-none"
        >
          <div
            data-swipe-handle=""
            className="shrink-0 cursor-grab touch-none select-none"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={() => {
              start.current = null;
              setDrag(0);
            }}
          >
            <div
              aria-hidden="true"
              className="mx-auto mt-2 h-1 w-10 rounded-full bg-border-strong"
            />
            <DialogPrimitive.Title
              className={cn(
                'truncate px-4 pt-2 pb-1 text-[13px] font-semibold text-muted',
                titleClassName,
              )}
            >
              {title}
            </DialogPrimitive.Title>
          </div>
          <LayerContext.Provider value={layer}>
            <div className="flex min-h-0 flex-col overflow-y-auto">{children}</div>
            {footer}
          </LayerContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
