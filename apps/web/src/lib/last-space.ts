/** The last-used space of this device (ON-04). */
export const LAST_SPACE_KEY = 'organizer.lastSpaceId';

export function readLastSpaceId(): string | null {
  try {
    return localStorage.getItem(LAST_SPACE_KEY);
  } catch {
    return null;
  }
}

export function saveLastSpaceId(id: string): void {
  try {
    localStorage.setItem(LAST_SPACE_KEY, id);
  } catch {
    // storage unavailable
  }
}

/** The stored space if it is still in the list, else the personal space, else the first one. */
export function pickHomeSpace<T extends { id: string; isPersonal: boolean }>(
  spaces: T[],
  lastId: string | null,
): T | undefined {
  return spaces.find((s) => s.id === lastId) ?? spaces.find((s) => s.isPersonal) ?? spaces[0];
}
