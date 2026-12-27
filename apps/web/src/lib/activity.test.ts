import type { ActivityEntry } from '@organizer/shared';
import { describe, expect, it } from 'vitest';
import {
  activityParams,
  DEFAULT_ACTIVITY_FILTERS,
  groupByDay,
  isDefaultActivityFilters,
  parseActivityFilters,
  periodRange,
} from './activity.ts';

const id = '00000000-0000-4000-8000-000000000001';
const at = (local: string) => new Date(local).toISOString(); // a device-local time

const entry = (n: number, local: string): ActivityEntry => ({
  id: `r:${n}`,
  kind: 'created',
  at: at(local),
  actors: [],
  spaceId: id,
  spaceName: 'Home',
  target: { type: 'task', id, title: `T${n}`, state: 'live' },
  details: {},
  undo: null,
  undoBlockedByLater: false,
});

describe('activity filters', () => {
  it('defaults: this space, me, completions, any time', () => {
    expect(parseActivityFilters(null)).toEqual(DEFAULT_ACTIVITY_FILTERS);
    expect(isDefaultActivityFilters(DEFAULT_ACTIVITY_FILTERS)).toBe(true);
    expect(isDefaultActivityFilters({ ...DEFAULT_ACTIVITY_FILTERS, who: 'everyone' })).toBe(false);
    expect(
      isDefaultActivityFilters({ ...DEFAULT_ACTIVITY_FILTERS, types: ['completion', 'link'] }),
    ).toBe(false);
  });
  it('a stored value is checked; unknown parts fall back', () => {
    expect(
      parseActivityFilters({
        scope: 'all',
        who: [id],
        types: ['link', 'bogus', 'edited'],
        period: 'custom',
        from: '2026-12-01',
        to: '2026-12-05',
      }),
    ).toEqual({
      scope: 'all',
      who: [id],
      types: ['edited', 'link'],
      period: 'custom',
      from: '2026-12-01',
      to: '2026-12-05',
    });
    expect(parseActivityFilters({ who: ['x'], types: [], period: 'custom' })).toEqual(
      DEFAULT_ACTIVITY_FILTERS,
    );
  });
  it('periods and the query string', () => {
    const now = new Date(2026, 11, 27, 15, 0);
    expect(periodRange({ period: 'today', from: null, to: null }, now)).toEqual({
      from: '2026-12-27',
      to: '2026-12-28',
    });
    expect(periodRange({ period: 'week', from: null, to: null }, now)).toEqual({
      from: '2026-12-21',
      to: '2026-12-28',
    });
    expect(periodRange({ period: 'month', from: null, to: null }, now)?.from).toBe('2026-11-28');
    expect(periodRange({ period: 'custom', from: '2026-12-01', to: '2026-12-02' }, now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-03',
    });
    expect(periodRange({ period: 'any', from: null, to: null }, now)).toBeNull();
    expect(activityParams(DEFAULT_ACTIVITY_FILTERS, id, 'UTC', now).toString()).toBe(
      `spaceId=${id}&who=me&types=completion`,
    );
    expect(
      activityParams(
        {
          ...DEFAULT_ACTIVITY_FILTERS,
          scope: 'all',
          who: 'everyone',
          types: ['completion', 'created', 'edited', 'link', 'trash', 'archive'],
          period: 'today',
        },
        id,
        'Europe/Amsterdam',
        now,
      ).toString(),
    ).toBe('allSpaces=true&from=2026-12-27&to=2026-12-28&tz=Europe%2FAmsterdam');
  });
});

describe('groupByDay', () => {
  it('groups by local day; a day continues across pages', () => {
    const now = new Date(2026, 11, 27, 20, 0);
    const page1 = [entry(1, '2026-12-27T19:00'), entry(2, '2026-12-26T10:00')];
    const page2 = [entry(3, '2026-12-26T08:00'), entry(4, '2026-12-24T09:30')];
    const days = groupByDay([...page1, ...page2], now);
    expect(days.map((d) => [d.date, d.entries.map((e) => e.id)])).toEqual([
      ['2026-12-27', ['r:1']],
      ['2026-12-26', ['r:2', 'r:3']],
      ['2026-12-24', ['r:4']],
    ]);
    expect(days[0]!.label).toMatch(/^Today · /);
    expect(days[1]!.label).toMatch(/^Yesterday · /);
    expect(days[2]!.label).not.toMatch(/Today|Yesterday/);
  });
});
