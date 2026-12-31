import { describe, expect, it } from 'vitest';
import type { InteractionRecord } from './interaction-history.ts';
import { rankLinkCandidates, type LinkCandidate } from './link-ranking.ts';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const DAY = 86_400_000;

describe('rankLinkCandidates', () => {
  it('excludes already-linked ids and archived items', () => {
    const candidates: LinkCandidate[] = [
      { id: '1', title: 'Alpha' },
      { id: '2', title: 'Beta' },
      { id: '3', title: 'Gamma', archived: true },
    ];
    const result = rankLinkCandidates(candidates, {}, { exclude: ['2'], now: NOW });
    expect(result.map((r) => r.item.id)).toEqual(['1']);
  });

  it('ranks recently opened items highest with "Recently opened" reason', () => {
    const candidates: LinkCandidate[] = [
      { id: 'old', title: 'Old doc', createdAt: '2025-01-01T00:00:00Z' },
      { id: 'opened', title: 'Opened doc', createdAt: '2025-01-01T00:00:00Z' },
    ];
    const history: Record<string, InteractionRecord> = {
      opened: {
        id: 'opened',
        type: 'document',
        spaceId: 's1',
        openedAt: NOW - 60_000,
        openedCount: 1,
        usedCount: 0,
      },
    };
    const result = rankLinkCandidates(candidates, history, { now: NOW });
    expect(result[0]?.item.id).toBe('opened');
    expect(result[0]?.reason).toBe('Recently opened');
  });

  it('ranks recently added items with "Recently added" reason when no interaction history', () => {
    const candidates: LinkCandidate[] = [
      { id: 'older', title: 'Older', createdAt: '2025-01-01T00:00:00Z' },
      { id: 'newer', title: 'Newer', createdAt: new Date(NOW - 3_600_000).toISOString() },
    ];
    const result = rankLinkCandidates(candidates, {}, { now: NOW });
    expect(result[0]?.item.id).toBe('newer');
    expect(result[0]?.reason).toBe('Recently added');
  });

  it('ranks recently used items with "Recently used" reason', () => {
    const candidates: LinkCandidate[] = [
      { id: 'idle', title: 'Idle', createdAt: '2025-01-01T00:00:00Z' },
      { id: 'used', title: 'Used', createdAt: '2025-01-01T00:00:00Z' },
    ];
    const history: Record<string, InteractionRecord> = {
      used: {
        id: 'used',
        type: 'task',
        spaceId: 's1',
        usedAt: NOW - 60_000,
        usedCount: 1,
        openedCount: 0,
      },
    };
    const result = rankLinkCandidates(candidates, history, { now: NOW });
    expect(result[0]?.item.id).toBe('used');
    expect(result[0]?.reason).toBe('Recently used');
  });

  it('ranks frequently used items with "Frequently used" reason when interactions are older', () => {
    const candidates: LinkCandidate[] = [
      { id: 'rare', title: 'Rare', createdAt: '2025-01-01T00:00:00Z' },
      { id: 'freq', title: 'Frequent', createdAt: '2025-01-01T00:00:00Z' },
    ];
    const history: Record<string, InteractionRecord> = {
      freq: {
        id: 'freq',
        type: 'task',
        spaceId: 's1',
        openedAt: NOW - 60 * DAY,
        usedAt: NOW - 60 * DAY,
        openedCount: 10,
        usedCount: 15,
      },
    };
    const result = rankLinkCandidates(candidates, history, { now: NOW });
    expect(result[0]?.item.id).toBe('freq');
    expect(result[0]?.reason).toBe('Frequently used');
  });

  it('breaks ties by updatedAt desc, then title asc, then id asc', () => {
    const candidates: LinkCandidate[] = [
      { id: 'b', title: 'Beta' },
      { id: 'a', title: 'Alpha' },
      { id: 'a2', title: 'Alpha' },
    ];
    const result = rankLinkCandidates(candidates, {}, { now: NOW });
    expect(result.map((r) => r.item.id)).toEqual(['a', 'a2', 'b']);
  });
});
