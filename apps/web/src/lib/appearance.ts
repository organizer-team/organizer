import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * Theme and Style preferences (ST-03, ST-11). The source is `GET /api/me` `preferences` (changed with
 * `PATCH /api/me`, `useUpdateMe` in `src/api/hooks.ts`); localStorage here is only the first-paint
 * cache, refreshed from /api/me. The inline script in index.html reads the same keys before React
 * renders: keep both in sync.
 */
export type ThemePreference = 'system' | 'light' | 'dark';
export type StylePreference = 'calm' | 'vivid';
export type ResolvedTheme = 'light' | 'dark';

export interface Preferences {
  theme: ThemePreference;
  style: StylePreference;
}

export const THEME_KEY = 'organizer.theme';
export const STYLE_KEY = 'organizer.style';
const DARK_QUERY = '(prefers-color-scheme: dark)';

const listeners = new Set<() => void>();

/** The cached preferences (defaults: System, Calm). */
export function readPreferences(): Preferences {
  let theme: string | null = null;
  let style: string | null = null;
  try {
    theme = localStorage.getItem(THEME_KEY);
    style = localStorage.getItem(STYLE_KEY);
  } catch {
    // Storage unavailable: defaults.
  }
  return {
    theme: theme === 'light' || theme === 'dark' ? theme : 'system',
    style: style === 'vivid' ? 'vivid' : 'calm',
  };
}

let snapshot: Preferences | undefined;
function getSnapshot(): Preferences {
  const next = readPreferences();
  if (!snapshot || snapshot.theme !== next.theme || snapshot.style !== next.style) snapshot = next;
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY || e.key === STYLE_KEY || e.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Saves preferences (only the given keys) and notifies every subscriber. */
export function savePreferences(change: Partial<Preferences>): void {
  try {
    if (change.theme) localStorage.setItem(THEME_KEY, change.theme);
    if (change.style) localStorage.setItem(STYLE_KEY, change.style);
  } catch {
    // Storage unavailable: nothing is kept.
  }
  for (const listener of listeners) listener();
}

function subscribeDark(listener: () => void): () => void {
  const mql = window.matchMedia(DARK_QUERY);
  mql.addEventListener('change', listener);
  return () => mql.removeEventListener('change', listener);
}
const getDark = () => window.matchMedia(DARK_QUERY).matches;

export function resolveTheme(theme: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (theme === 'system') return systemDark ? 'dark' : 'light';
  return theme;
}

/** Sets `data-theme` and `data-style` on `<html>`. */
export function applyAppearance(theme: ResolvedTheme, style: StylePreference): void {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-style', style);
}

export interface Appearance extends Preferences {
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemePreference) => void;
  setStyle: (style: StylePreference) => void;
}

/** The current preferences; System follows `prefers-color-scheme` live. */
export function useAppearance(): Appearance {
  const prefs = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const systemDark = useSyncExternalStore(subscribeDark, getDark, () => false);
  const setTheme = useCallback((theme: ThemePreference) => savePreferences({ theme }), []);
  const setStyle = useCallback((style: StylePreference) => savePreferences({ style }), []);
  return { ...prefs, resolvedTheme: resolveTheme(prefs.theme, systemDark), setTheme, setStyle };
}

/** Keeps the `<html>` attributes in step with the preferences; mount once at the root. */
export function useApplyAppearance(): void {
  const { resolvedTheme, style } = useAppearance();
  useEffect(() => applyAppearance(resolvedTheme, style), [resolvedTheme, style]);
}
