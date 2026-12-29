import { useCallback, useSyncExternalStore } from 'react';

/**
 * The narrow-list breakpoint (2026-12-29, phones ~390 px): below this width list rows put their
 * buttons on a second line, add-rows drop "Open", and ⋯ menus open as bottom sheets.
 */
export const NARROW_LIST_MAX_PX = 600;

/** Matches at and above the breakpoint (wide); narrow is its negation. */
export const WIDE_LIST_QUERY = `(min-width: ${NARROW_LIST_MAX_PX}px)`;

/** True below `NARROW_LIST_MAX_PX`, live. Without `matchMedia` (jsdom) the screen counts as wide. */
export function useNarrow(): boolean {
  const subscribe = useCallback((listener: () => void) => {
    if (typeof window.matchMedia !== 'function') return () => undefined;
    const mql = window.matchMedia(WIDE_LIST_QUERY);
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === 'function' && !window.matchMedia(WIDE_LIST_QUERY).matches,
    () => false,
  );
}

/** True while the user asks for reduced motion (`prefers-reduced-motion: reduce`), live. */
export function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const subscribe = useCallback((listener: () => void) => {
    if (typeof window.matchMedia !== 'function') return () => undefined;
    const mql = window.matchMedia(query);
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    () => false,
  );
}
