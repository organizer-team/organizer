import { useSyncExternalStore } from 'react';

/**
 * The part of the layout viewport the visual viewport leaves free (2026-12-30, the on-screen
 * keyboard): `bottom` px hidden under it at the bottom (the keyboard) and its `height`. Null while
 * the visual viewport fills the window (no keyboard), it is zoomed in (pinch), or there is no
 * `visualViewport` (jsdom). Works the same in Android Chrome (default `resizes-visual`) and iOS
 * Safari, which both shrink the visual viewport and keep `innerHeight`.
 */
export interface ViewportInset {
  bottom: number;
  height: number;
}

let current: ViewportInset | null = null;
const listeners = new Set<() => void>();

function read(): ViewportInset | null {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv || vv.scale > 1.01) return null;
  const bottom = Math.max(0, Math.round(window.innerHeight - vv.offsetTop - vv.height));
  const height = Math.round(vv.height);
  if (bottom < 1 && height >= window.innerHeight - 1) return null;
  return { bottom, height };
}

function update() {
  const next = read();
  if (next?.bottom === current?.bottom && next?.height === current?.height) return;
  current = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    // computed at once: never a stale inset from a sheet opened earlier
    current = read();
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
  }
  update();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      current = null;
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    }
  };
}

/** The keyboard inset, live (null: none). Only while `enabled` (an open sheet) it listens. */
export function useViewportInset(enabled: boolean): ViewportInset | null {
  return useSyncExternalStore(
    enabled ? subscribe : noop,
    // before the first subscription (the first render of an open sheet) read it now
    () => (enabled ? (listeners.size > 0 ? current : snapshotNow()) : null),
    () => null,
  );
}

const noop = () => () => undefined;

/**
 * Scrolls `el` into view inside `scroller` only (never the page): the nearest edge, with a small
 * margin. No-op when it is already fully visible.
 */
export function scrollIntoScroller(el: HTMLElement, scroller: HTMLElement, margin = 8) {
  const s = scroller.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (r.top < s.top + margin) scroller.scrollTop -= s.top + margin - r.top;
  else if (r.bottom > s.bottom - margin)
    scroller.scrollTop += Math.min(r.bottom - (s.bottom - margin), r.top - (s.top + margin));
}

/** The inset now, kept as `current` (a stable snapshot until it changes). */
function snapshotNow(): ViewportInset | null {
  const next = read();
  if (next?.bottom !== current?.bottom || next?.height !== current?.height) current = next;
  return current;
}
