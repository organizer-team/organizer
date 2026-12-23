import { vi } from 'vitest';

/**
 * A controllable `window.matchMedia` for jsdom: `width` answers `(min-width: N px)`, `dark`
 * answers `(prefers-color-scheme: dark)`; `set()` changes them and fires `change` listeners.
 */
export function mockMatchMedia(initial: { width?: number; dark?: boolean } = {}) {
  const state = { width: initial.width ?? 1440, dark: initial.dark ?? false };
  const lists = new Set<{ query: string; listeners: Set<() => void> }>();
  const matches = (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    if (min) return state.width >= Number(min[1]);
    if (query.includes('prefers-color-scheme: dark')) return state.dark;
    return false;
  };
  vi.stubGlobal('matchMedia', (query: string) => {
    const entry = { query, listeners: new Set<() => void>() };
    lists.add(entry);
    return {
      get matches() {
        return matches(query);
      },
      media: query,
      addEventListener: (_: string, l: () => void) => entry.listeners.add(l),
      removeEventListener: (_: string, l: () => void) => entry.listeners.delete(l),
    };
  });
  return {
    set(change: { width?: number; dark?: boolean }) {
      Object.assign(state, change);
      for (const entry of lists) for (const l of entry.listeners) l();
    },
  };
}
