import { describe, expect, it, vi } from 'vitest';
import { docItem, eventItem, taskItem } from '../test/storage-fixtures.ts';
import { todayLocal } from './dates.ts';
import { resourceMeta } from './resource-meta.ts';

const now = new Date(2026, 11, 22, 12, 0);
const names = new Map([['u-anna', 'Anna']]);

/** Runs `fn` with the device locale forced to en-US (whose default order is "Dec 3"). */
function inEnUS<T>(fn: () => T): T {
  const Real = Intl.DateTimeFormat;
  const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
    l?: string | string[],
    o?: Intl.DateTimeFormatOptions,
  ) {
    return new Real(l ?? 'en-US', o);
  } as unknown as typeof Intl.DateTimeFormat);
  try {
    return fn();
  } finally {
    spy.mockRestore();
  }
}

describe('resourceMeta (WResources.dc.html)', () => {
  it('documents: edited <day>, or who and how long ago when recent', () => {
    const old = docItem(1, {
      updatedAt: new Date(2026, 11, 3, 9).toISOString(),
      updatedBy: 'u-anna',
    });
    expect(inEnUS(() => resourceMeta(old, { names, now }))).toBe('Document · edited 3\u00a0Dec');
    const recent = docItem(2, {
      updatedAt: new Date(2026, 11, 22, 11, 0).toISOString(),
      updatedBy: 'u-anna',
    });
    expect(resourceMeta(recent, { names, now })).toBe('Document · Anna · 1\u00a0h ago');
  });

  it('routines, tasks and events', () => {
    const routine = taskItem(1, {
      repeatRule: 'FREQ=WEEKLY',
      repeatMode: 'by_schedule',
      dueDate: todayLocal(now),
    });
    expect(resourceMeta(routine, { names, now })).toBe('Routine · weekly · next due today');
    expect(resourceMeta(taskItem(2, { dueDate: null }), { names, now })).toBe('Task · no due date');
    expect(
      resourceMeta(
        { ...taskItem(3, { dueDate: null }), links: [{ id: 'a', title: 'Home', kind: 'area' }] },
        { names, now },
      ),
    ).toBe('Task · no due date · linked to Home');
    expect(resourceMeta(taskItem(3, { dueDate: '2026-12-28' }), { names, now })).toMatch(
      /^Task · due .*28/,
    );
    expect(resourceMeta(eventItem(4), { names, now })).toMatch(/^Event · /);
  });
});
