import { useSyncExternalStore } from 'react';

/**
 * The open modal layers (sheets, the drawer), innermost last (2026-12-29). A Radix modal hides
 * everything outside it from assistive tech (`aria-hidden` on #root) and traps the focus, so the
 * Toaster renders into the innermost open layer: its status and alert regions stay announced and
 * its Undo and Open are in the layer's tab order.
 */
let stack: HTMLElement[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Registers an open layer's content element; returns the removal. */
export function pushLayer(el: HTMLElement): () => void {
  stack = [...stack, el];
  emit();
  return () => {
    stack = stack.filter((e) => e !== el);
    emit();
  };
}

/** The innermost open layer, or null (then the page itself). */
export function useTopLayer(): HTMLElement | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => stack.at(-1) ?? null,
    () => null,
  );
}
