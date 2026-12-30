import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

/** How long moved items stay highlighted after pressing "Open" in a batch toast (ms). */
export const HIGHLIGHT_MS = 4000;

let highlighted = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function setHighlightedItems(ids: string[], ms = HIGHLIGHT_MS): void {
  if (timer !== null) clearTimeout(timer);
  highlighted = new Set(ids);
  emit();
  if (ids.length > 0 && ms > 0) {
    timer = setTimeout(() => {
      highlighted = new Set();
      timer = null;
      emit();
    }, ms);
  }
}

export function clearHighlightedItems(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (highlighted.size === 0) return;
  highlighted = new Set();
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

const get = () => highlighted;

export function useHighlightedItems(): Set<string> {
  return useSyncExternalStore(subscribe, get, get);
}

/**
 * Returns whether `id` is currently highlighted and a ref callback that scrolls the first
 * highlighted item into view once.
 */
export function useHighlightItem(id: string) {
  const set = useHighlightedItems();
  const active = set.has(id);
  const scrolled = useRef(false);
  const elRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (!active) {
      scrolled.current = false;
      return;
    }
    if (scrolled.current) return;
    const first = set.values().next().value;
    if (first === id && elRef.current && typeof elRef.current.scrollIntoView === 'function') {
      elRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      scrolled.current = true;
    }
  }, [active, id, set]);
  const setRef = useCallback((el: HTMLLIElement | null) => {
    elRef.current = el;
  }, []);
  return { active, bindRef: setRef };
}
