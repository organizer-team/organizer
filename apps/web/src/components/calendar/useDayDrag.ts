import type { Occurrence } from '@organizer/shared';
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { DayDrag, DayDragKind } from './day-drag.ts';
import { useTouchPress } from './useCalendarGesture.ts';

/**
 * Day gestures of the All day row and Month (2026-12-30): a press on empty days creates (a click
 * one day, a drag a range), a press on a bar or entry moves it, on a bar's edge resizes it. Mouse
 * and pen start at once; touch after the long-press (a tap: the click opens or creates one day).
 * `dayAt` maps a pointer to a day index; `onCreate` gets the range, `onCommit` a finished move or
 * resize that left its day.
 */
export function useDayDrag({
  rootRef,
  dayAt,
  canMouse,
  canTouch,
  canCreate,
  onCreate,
  onCommit,
}: {
  rootRef: RefObject<HTMLElement | null>;
  dayAt: (x: number, y: number) => number | null;
  canMouse: boolean;
  canTouch: boolean;
  canCreate: boolean;
  onCreate: (from: number, to: number) => void;
  onCommit: (d: DayDrag) => void;
}) {
  const [drag, setState] = useState<DayDrag | null>(null);
  const ref = useRef<DayDrag | null>(null);
  const set = (d: DayDrag | null) => {
    ref.current = d;
    setState(d);
  };
  const { press, pending } = useTouchPress();
  /** The click after a drag or a long-press is swallowed until this time. */
  const suppress = useRef(0);
  /** A press on empty days was handled at its release (its click creates nothing more). */
  const handled = useRef(false);
  const latest = useRef({ dayAt, onCreate, onCommit });
  useEffect(() => {
    latest.current = { dayAt, onCreate, onCommit };
  });

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = ref.current;
      if (!d) return;
      const at = latest.current.dayAt(e.clientX, e.clientY);
      set({
        ...d,
        current: at ?? d.current,
        moved: d.moved || Math.abs(e.clientX - d.x) > 3 || Math.abs(e.clientY - d.y) > 3,
      });
    };
    const onUp = () => {
      const d = ref.current;
      set(null);
      if (!d) return;
      if (d.touch || d.moved) suppress.current = Date.now() + 700;
      if (d.kind === 'create') {
        handled.current = true;
        latest.current.onCreate(Math.min(d.origin, d.current), Math.max(d.origin, d.current));
        return;
      }
      if (d.moved && d.current !== d.origin) latest.current.onCommit(d);
    };
    const onCancel = () => set(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [drag?.kind, drag?.id, drag?.origin]); // eslint-disable-line react-hooks/exhaustive-deps

  // touch: after the long-press the finger drags instead of scrolling; no context menu
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onTouchMove = (e: TouchEvent) => {
      if (ref.current?.touch && e.cancelable) e.preventDefault();
    };
    const onMenu = (e: Event) => {
      if (pending() || ref.current?.touch) e.preventDefault();
    };
    root.addEventListener('touchmove', onTouchMove, { passive: false });
    root.addEventListener('contextmenu', onMenu);
    return () => {
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('contextmenu', onMenu);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const begin = (e: ReactPointerEvent, d: Omit<DayDrag, 'x' | 'y' | 'moved'>, touch: boolean) =>
    set({ ...d, x: e.clientX, y: e.clientY, moved: false, ...(touch ? { touch } : {}) });

  /** A press on empty days (not on an entry): a create from the day under it. */
  const pressEmpty = (e: ReactPointerEvent) => {
    handled.current = false;
    if (!canCreate || e.button !== 0) return;
    if ((e.target as Element).closest('button, a')) return;
    const day = dayAt(e.clientX, e.clientY);
    if (day === null) return;
    const d = { kind: 'create' as const, origin: day, current: day };
    if (e.pointerType === 'touch') press(e, () => begin(e, d, true));
    else begin(e, d, false);
  };

  /** A press on an entry: a move, or a resize when on an edge handle (`data-resize`). */
  const pressEntry = (e: ReactPointerEvent, o: Occurrence, id: string) => {
    const touch = e.pointerType === 'touch';
    if (!(touch ? canTouch : canMouse) || e.button !== 0) return;
    e.stopPropagation();
    const edge = (e.target as Element).closest('[data-resize]')?.getAttribute('data-resize');
    const kind: DayDragKind = edge === 'start' || edge === 'end' ? edge : 'move';
    const day = dayAt(e.clientX, e.clientY);
    if (day === null) return;
    const d = { kind, occurrence: o, id, origin: day, current: day };
    if (touch) press(e, () => begin(e, d, true));
    else begin(e, d, false);
  };

  /** Whether a click on an entry is the end of a drag or a long-press (swallow it). */
  const swallow = () => Date.now() < suppress.current;

  /** A click on empty days that no press handled (a tap): creates that one day. */
  const clickEmpty = (e: ReactMouseEvent) => {
    if (handled.current) {
      handled.current = false;
      return;
    }
    if (!canCreate || swallow() || (e.target as Element).closest('button, a')) return;
    const day = dayAt(e.clientX, e.clientY);
    if (day !== null) onCreate(day, day);
  };

  return { drag, pressEmpty, pressEntry, clickEmpty, swallow };
}
