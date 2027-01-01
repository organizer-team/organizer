import { useEffect, useId } from 'react';

export const APP_TITLE = 'Organizer';

export type TitleLevel = 'page' | 'panel';

interface TitleEntry {
  id: string;
  title: string | null;
  level: TitleLevel;
}

const stack: TitleEntry[] = [];

export function formatDocumentTitle(title?: string | null): string {
  const trimmed = title?.trim();
  return trimmed ? `${trimmed} — ${APP_TITLE}` : APP_TITLE;
}

function syncDocumentTitle(): void {
  if (typeof document === 'undefined') return;
  let active: TitleEntry | undefined;
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i]!;
    if (entry.level === 'panel' && entry.title !== null) {
      active = entry;
      break;
    }
  }
  if (!active) {
    for (let i = stack.length - 1; i >= 0; i--) {
      const entry = stack[i]!;
      if (entry.title !== null) {
        active = entry;
        break;
      }
    }
  }
  document.title = formatDocumentTitle(active?.title);
}

/**
 * Sets `document.title` to `<title> — Organizer` (or `Organizer` when empty).
 * Entries with `level: 'panel'` (e.g. open TaskPanel / EventPanel) override the underlying page
 * title while mounted and restore the page title on unmount or when `title` becomes `undefined`.
 */
export function useDocumentTitle(
  title: string | null | undefined,
  opts?: { level?: TitleLevel },
): void {
  const level: TitleLevel = opts?.level ?? 'page';
  const id = useId();

  useEffect(() => {
    const normalized = title === undefined ? null : title;
    const existing = stack.find((e) => e.id === id);
    if (existing) {
      existing.title = normalized;
      existing.level = level;
    } else {
      stack.push({ id, title: normalized, level });
    }
    syncDocumentTitle();
  }, [id, title, level]);

  useEffect(() => {
    return () => {
      const idx = stack.findIndex((e) => e.id === id);
      if (idx !== -1) stack.splice(idx, 1);
      syncDocumentTitle();
    };
  }, [id]);
}
