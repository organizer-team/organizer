import { clearInteractionHistory, recordOpened } from './interaction-history.ts';

/** Recently opened items of this device (the search palette's empty state), newest first, ≤ 10. */
export interface RecentItem {
  type: string;
  id: string;
  title: string;
  spaceId: string;
}

export const RECENT_KEY = 'organizer.recent';
export const RECENT_MAX = 10;

export function readRecent(): RecentItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (r): r is RecentItem =>
          typeof r === 'object' &&
          r !== null &&
          typeof (r as RecentItem).id === 'string' &&
          typeof (r as RecentItem).type === 'string' &&
          typeof (r as RecentItem).title === 'string' &&
          typeof (r as RecentItem).spaceId === 'string',
      )
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

export function pushRecent(item: RecentItem): void {
  recordOpened(item);
  const next = [item, ...readRecent().filter((r) => r.id !== item.id)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable: nothing is remembered
  }
}

/** Forgets the recent items (sign-out, account deletion). */
export function clearRecent(): void {
  clearInteractionHistory();
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    // storage unavailable
  }
}
