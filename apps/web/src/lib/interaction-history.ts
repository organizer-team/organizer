/**
 * Per-device interaction history (localStorage) used to rank link suggestions.
 * Tracks when items were opened and used, and how frequently.
 */
export interface InteractionRecord {
  id: string;
  type: string;
  spaceId: string;
  openedAt?: number;
  openedCount: number;
  usedAt?: number;
  usedCount: number;
}

export const INTERACTION_HISTORY_KEY = 'organizer.interactions';
const MAX_RECORDS = 200;

export function readInteractionHistory(): Record<string, InteractionRecord> {
  try {
    const raw = JSON.parse(localStorage.getItem(INTERACTION_HISTORY_KEY) ?? '{}') as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
    const out: Record<string, InteractionRecord> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v !== 'object' || v === null) continue;
      const r = v as Partial<InteractionRecord>;
      if (typeof r.id !== 'string' || typeof r.type !== 'string' || typeof r.spaceId !== 'string')
        continue;
      out[k] = {
        id: r.id,
        type: r.type,
        spaceId: r.spaceId,
        openedAt: typeof r.openedAt === 'number' ? r.openedAt : undefined,
        openedCount: typeof r.openedCount === 'number' && r.openedCount >= 0 ? r.openedCount : 0,
        usedAt: typeof r.usedAt === 'number' ? r.usedAt : undefined,
        usedCount: typeof r.usedCount === 'number' && r.usedCount >= 0 ? r.usedCount : 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeInteractionHistory(map: Record<string, InteractionRecord>): void {
  const entries = Object.entries(map);
  let trimmed = map;
  if (entries.length > MAX_RECORDS) {
    entries.sort((a, b) => {
      const ta = Math.max(a[1].openedAt ?? 0, a[1].usedAt ?? 0);
      const tb = Math.max(b[1].openedAt ?? 0, b[1].usedAt ?? 0);
      return tb - ta;
    });
    trimmed = Object.fromEntries(entries.slice(0, MAX_RECORDS));
  }
  try {
    localStorage.setItem(INTERACTION_HISTORY_KEY, JSON.stringify(trimmed));
  } catch {
    // storage unavailable
  }
}

export function recordOpened(
  item: { id: string; type: string; spaceId: string },
  now = Date.now(),
): void {
  const map = readInteractionHistory();
  const prev = map[item.id];
  map[item.id] = {
    id: item.id,
    type: item.type,
    spaceId: item.spaceId,
    openedAt: now,
    openedCount: (prev?.openedCount ?? 0) + 1,
    usedAt: prev?.usedAt,
    usedCount: prev?.usedCount ?? 0,
  };
  writeInteractionHistory(map);
}

export function recordUsed(
  item: { id: string; type: string; spaceId: string },
  now = Date.now(),
): void {
  const map = readInteractionHistory();
  const prev = map[item.id];
  map[item.id] = {
    id: item.id,
    type: item.type,
    spaceId: item.spaceId,
    openedAt: prev?.openedAt,
    openedCount: prev?.openedCount ?? 0,
    usedAt: now,
    usedCount: (prev?.usedCount ?? 0) + 1,
  };
  writeInteractionHistory(map);
}

/** Forgets interaction history (sign-out, account deletion). */
export function clearInteractionHistory(): void {
  try {
    localStorage.removeItem(INTERACTION_HISTORY_KEY);
  } catch {
    // storage unavailable
  }
}
