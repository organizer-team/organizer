import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { gestureStep, IDLE, LONG_PRESS_MS, type GestureInput } from './gesture.ts';

/**
 * A touch press on the Calendar grid: waits LONG_PRESS_MS, then calls `onLongPress` (haptic tick where
 * available) and hands the pointer over to the caller's drag listeners. A move beyond the slop first
 * (the browser scrolls), a release (a tap: the click does the rest) or pointercancel ends it quietly.
 */
export function useTouchPress() {
  const state = useRef(IDLE);
  const stop = useRef<(() => void) | null>(null);
  const end = () => {
    stop.current?.();
    stop.current = null;
    state.current = IDLE;
  };
  useEffect(() => end, []);

  const press = (e: ReactPointerEvent, onLongPress: () => void) => {
    end();
    const id = e.pointerId;
    state.current = gestureStep(IDLE, {
      type: 'down',
      pointerType: e.pointerType,
      x: e.clientX,
      y: e.clientY,
    })[0];
    const feed = (input: GestureInput) => {
      const [next, out] = gestureStep(state.current, input);
      state.current = next;
      if (!out) return;
      if (out.type === 'longPress') {
        end();
        navigator.vibrate?.(10);
        onLongPress();
      } else if (out.type === 'tap' || out.type === 'scroll' || out.type === 'cancel') end();
    };
    const mine = (ev: PointerEvent) => ev.pointerId === id;
    const onMove = (ev: PointerEvent) => {
      if (mine(ev)) feed({ type: 'move', x: ev.clientX, y: ev.clientY });
    };
    const onUp = (ev: PointerEvent) => {
      if (mine(ev)) feed({ type: 'up' });
    };
    const onCancel = (ev: PointerEvent) => {
      if (mine(ev)) feed({ type: 'cancel' });
    };
    const timer = setTimeout(() => feed({ type: 'timer' }), LONG_PRESS_MS);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    stop.current = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  };

  return { press, pending: () => state.current.phase === 'pressing' };
}

/** Auto-scroll speed (px per frame) for a pointer at `p` inside [lo, hi]: grows into an edge zone. */
export function edgeSpeed(p: number, lo: number, hi: number, zone = 40, max = 16): number {
  if (hi - lo <= 2 * zone) return 0;
  if (p < lo + zone) return -max * Math.min(1, (lo + zone - p) / zone);
  if (p > hi - zone) return max * Math.min(1, (p - (hi - zone)) / zone);
  return 0;
}

/**
 * While `active` (a drag or a draft), scrolls `scrollRef` when the pointer is near its edges (one
 * requestAnimationFrame loop) and calls `onScroll` with the last pointer, so the drag keeps tracking.
 */
export function useEdgeAutoScroll(
  scrollRef: RefObject<HTMLElement | null>,
  active: boolean,
  onScroll: (x: number, y: number) => void,
) {
  const latest = useRef(onScroll);
  useEffect(() => {
    latest.current = onScroll;
  });
  useEffect(() => {
    if (!active) return;
    let last: { x: number; y: number } | null = null;
    const track = (e: PointerEvent) => {
      last = { x: e.clientX, y: e.clientY };
    };
    let raf = 0;
    const tick = () => {
      const el = scrollRef.current;
      if (el && last) {
        const r = el.getBoundingClientRect();
        // the part of the grid on screen (a grid taller than the viewport has its edge zone there)
        const top = Math.max(r.top, 0);
        const bottom = Math.min(r.bottom, window.innerHeight);
        const left = Math.max(r.left, 0);
        const right = Math.min(r.right, window.innerWidth);
        const dy = el.scrollHeight > el.clientHeight ? edgeSpeed(last.y, top, bottom) : 0;
        const dx = el.scrollWidth > el.clientWidth ? edgeSpeed(last.x, left, right) : 0;
        if (dx || dy) {
          const st = el.scrollTop;
          const sl = el.scrollLeft;
          el.scrollTop = st + dy;
          el.scrollLeft = sl + dx;
          if (el.scrollTop !== st || el.scrollLeft !== sl) latest.current(last.x, last.y);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    window.addEventListener('pointermove', track);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', track);
    };
  }, [active, scrollRef]);
}
