import type { LinkedItem } from '@organizer/shared';
import { describe, expect, it } from 'vitest';
import { linkedDocumentMeta, linkedEventMeta, linkedTaskMeta } from './container-meta.ts';

const now = new Date(2026, 11, 22, 12, 0); // Tue 22 Dec 2026
const base: LinkedItem = {
  linkId: '00000000-0000-4000-8000-000000000001',
  position: 'a0',
  id: '00000000-0000-4000-8000-000000000002',
  title: 'X',
  type: 'task',
  status: 'todo',
};

describe('project and area page row parts', () => {
  it('tasks: Overdue · date, Today, weekday date, Done; the area adds the rule and "No due date"', () => {
    const t = (o: Partial<LinkedItem>) => ({ ...base, ...o });
    expect(linkedTaskMeta(t({ dueDate: '2026-12-18' }), { now })).toEqual({
      text: 'Overdue · 18\u00a0Dec',
      overdue: true,
    });
    expect(linkedTaskMeta(t({ dueDate: '2026-12-22' }), { now }).text).toBe('Today');
    expect(linkedTaskMeta(t({ dueDate: '2026-12-23' }), { now }).text).toBe('Wed\u00a023\u00a0Dec');
    expect(linkedTaskMeta(t({ dueDate: null }), { now }).text).toBe('');
    expect(linkedTaskMeta(t({ status: 'done', dueDate: '2026-12-01' }), { now }).text).toBe('Done');
    expect(
      linkedTaskMeta(t({ dueDate: '2026-12-22', repeatRule: 'FREQ=WEEKLY' }), {
        withRule: true,
        now,
      }).text,
    ).toBe('Today · weekly');
    expect(linkedTaskMeta(t({ dueDate: null }), { withRule: true, now }).text).toBe('No due date');
    // an older server without the field: nothing
    expect(linkedTaskMeta(t({}), { withRule: true, now }).text).toBe('');
  });

  it('documents: Edited 1\u00a0h ago, the weekday this week, else the date', () => {
    const d = (at: Date) => ({ ...base, type: 'document' as const, updatedAt: at.toISOString() });
    expect(linkedDocumentMeta(d(new Date(2026, 11, 22, 11, 0)), now)).toBe('Edited 1\u00a0h ago');
    expect(linkedDocumentMeta(d(new Date(2026, 11, 21, 9, 0)), now)).toBe('Edited Mon');
    expect(linkedDocumentMeta(d(new Date(2026, 11, 3, 9, 0)), now)).toBe('Edited 3\u00a0Dec');
    expect(linkedDocumentMeta({ ...base, type: 'document' }, now)).toBe('');
  });

  it('events: the date column and the time range or All day', () => {
    expect(
      linkedEventMeta({
        ...base,
        type: 'event',
        allDay: true,
        startDate: '2027-02-07',
        startsAt: '2027-02-07T00:00:00.000Z',
        endsAt: '2027-02-08T00:00:00.000Z',
      }),
    ).toEqual({ date: 'Sun\u00a07\u00a0Feb', time: 'All day' });
    const start = new Date(2027, 0, 7, 9, 0);
    const end = new Date(2027, 0, 7, 10, 0);
    expect(
      linkedEventMeta({
        ...base,
        type: 'event',
        allDay: false,
        startDate: null,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
      }),
    ).toEqual({ date: 'Thu\u00a07\u00a0Jan', time: '09:00–10:00' });
    expect(linkedEventMeta({ ...base, type: 'event' })).toBeNull();
  });
});
