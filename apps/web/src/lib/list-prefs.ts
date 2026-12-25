import { useCallback, useState } from 'react';

/**
 * Per-device list settings (sort, direction, view) kept in localStorage as one JSON value per screen.
 * `parse` validates what was stored (a bad or old value gives the defaults).
 */
export function readListPrefs<T>(key: string, parse: (raw: unknown) => T): T {
  let raw: unknown = null;
  try {
    const text = localStorage.getItem(key);
    raw = text === null ? null : (JSON.parse(text) as unknown);
  } catch {
    raw = null;
  }
  return parse(raw);
}

export function saveListPrefs<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the choice lasts for this page only.
  }
}

/** The stored settings and a setter that merges a change and saves it. */
export function useListPrefs<T extends object>(
  key: string,
  parse: (raw: unknown) => T,
): [T, (change: Partial<T>) => void] {
  const [prefs, setPrefs] = useState(() => readListPrefs(key, parse));
  const update = useCallback(
    (change: Partial<T>) =>
      setPrefs((old) => {
        const next = { ...old, ...change };
        saveListPrefs(key, next);
        return next;
      }),
    [key],
  );
  return [prefs, update];
}

export type ListView = 'detailed' | 'compact';
export type SortOrder = 'asc' | 'desc';

export interface ContainerListPrefs<S extends string> {
  sort: S;
  order: SortOrder;
  view: ListView;
}

/** The parser of a Projects/Areas setting: unknown values fall back to the defaults. */
export function containerPrefsParser<S extends string>(
  sorts: readonly S[],
  defaults: ContainerListPrefs<S>,
): (raw: unknown) => ContainerListPrefs<S> {
  return (raw) => {
    const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    return {
      sort: sorts.includes(r.sort as S) ? (r.sort as S) : defaults.sort,
      order: r.order === 'asc' || r.order === 'desc' ? r.order : defaults.order,
      view: r.view === 'compact' || r.view === 'detailed' ? r.view : defaults.view,
    };
  };
}
