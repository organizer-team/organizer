import type { InteractionRecord } from './interaction-history.ts';

export interface LinkCandidate {
  id: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
  archived?: boolean;
}

export type RankReason =
  'Recently opened' | 'Recently added' | 'Recently used' | 'Frequently used' | null;

export interface RankedCandidate<T extends LinkCandidate> {
  item: T;
  score: number;
  reason: RankReason;
}

const DAY_MS = 86_400_000;

/** Exponential recency decay in [0, 1] for a timestamp `ts` relative to `now`. */
function recencyDecay(ts: number | undefined, now: number, halfLifeDays: number): number {
  if (ts === undefined || !Number.isFinite(ts)) return 0;
  const ageMs = Math.max(0, now - ts);
  return Math.pow(0.5, ageMs / (halfLifeDays * DAY_MS));
}

function parseIso(iso?: string): number | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
}

/**
 * Ranks candidate items for the Link Existing dialog using 4 signals:
 * 1. Recently opened (recency decay from `openedAt`)
 * 2. Recently added (recency decay from entity `createdAt`)
 * 3. Recently used (recency decay from `usedAt` and entity `updatedAt`)
 * 4. Frequently used (logarithmic bounded score from `usedCount + openedCount`)
 *
 * Excludes archived items and any ids in `options.exclude`.
 */
export function rankLinkCandidates<T extends LinkCandidate>(
  candidates: T[],
  history: Record<string, InteractionRecord>,
  options?: { exclude?: Iterable<string>; now?: number },
): RankedCandidate<T>[] {
  const excluded = new Set(options?.exclude ?? []);
  const now = options?.now ?? Date.now();

  const ranked: RankedCandidate<T>[] = [];
  for (const item of candidates) {
    if (item.archived || excluded.has(item.id)) continue;
    const rec = history[item.id];

    const openedScore = 40 * recencyDecay(rec?.openedAt, now, 7);
    const addedScore = 20 * recencyDecay(parseIso(item.createdAt), now, 14);
    const usedTs = Math.max(rec?.usedAt ?? 0, parseIso(item.updatedAt) ?? 0) || undefined;
    const usedScore = 30 * recencyDecay(usedTs, now, 7);
    const totalCount = (rec?.usedCount ?? 0) + (rec?.openedCount ?? 0);
    const freqScore =
      totalCount > 0 ? 25 * Math.min(1, Math.log1p(totalCount) / Math.log1p(20)) : 0;

    const score = openedScore + addedScore + usedScore + freqScore;

    const signals: [number, Exclude<RankReason, null>][] = [
      [openedScore, 'Recently opened'],
      [usedScore, 'Recently used'],
      [freqScore, 'Frequently used'],
      [addedScore, 'Recently added'],
    ];
    signals.sort((a, b) => b[0] - a[0]);
    const reason: RankReason = signals[0] && signals[0][0] >= 0.5 ? signals[0][1] : null;

    ranked.push({ item, score, reason });
  }

  ranked.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    const ua = parseIso(a.item.updatedAt) ?? 0;
    const ub = parseIso(b.item.updatedAt) ?? 0;
    if (ub !== ua) return ub - ua;
    const titleCmp = a.item.title.toLowerCase().localeCompare(b.item.title.toLowerCase());
    if (titleCmp !== 0) return titleCmp;
    return a.item.id.localeCompare(b.item.id);
  });

  return ranked;
}
