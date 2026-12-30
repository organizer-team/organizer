import type { InboxItem, TypedItem } from '@organizer/shared';
import { describe, expect, it } from 'vitest';
import { docItem, eventItem, taskItem } from '../test/storage-fixtures.ts';
import { addedAgo, inboxMeta, shortDate } from './inbox-meta.ts';

/** A fixture item as an Inbox row (no links). */
const row = (i: TypedItem) => ({ ...i, links: [] }) as InboxItem;

const now = new Date(2026, 11, 22, 15, 30);
const minus = (ms: number) => new Date(now.getTime() - ms).toISOString();

describe('addedAgo', () => {
  it('minutes, hours, yesterday, days', () => {
    expect(addedAgo(minus(20_000), now)).toBe('just now');
    expect(addedAgo(minus(10 * 60_000), now)).toBe('10\u00a0min ago');
    expect(addedAgo(minus(60 * 60_000), now)).toBe('1\u00a0h ago');
    expect(addedAgo(new Date(2026, 11, 21, 9, 0).toISOString(), now)).toBe('yesterday');
    expect(addedAgo(new Date(2026, 11, 20, 18, 0).toISOString(), now)).toBe('2\u00a0days ago');
  });
});

describe('inboxMeta', () => {
  const names = new Map([['u-anna', 'Anna']]);
  it('task with a due date, older than a day: no "by"', () => {
    const t = taskItem(1, {
      dueDate: '2026-12-22',
      createdAt: new Date(2026, 11, 20, 12, 0).toISOString(),
    });
    expect(inboxMeta(row(t), { meId: 'me', names, now })).toBe(
      `Task · due ${shortDate('2026-12-22')} · added 2\u00a0days ago`,
    );
  });
  it('recent items name the creator: you, a member, nobody unknown', () => {
    const mine = taskItem(1, { createdAt: minus(10 * 60_000), createdBy: 'me' });
    expect(inboxMeta(row(mine), { meId: 'me', names, now })).toBe(
      'Task · added 10\u00a0min ago by you',
    );
    const anna = docItem(2, { createdAt: minus(60 * 60_000), createdBy: 'u-anna' });
    expect(inboxMeta(row(anna), { meId: 'me', names, now })).toBe(
      'Document · added 1\u00a0h ago by Anna',
    );
    const gone = docItem(3, { createdAt: minus(60 * 60_000), createdBy: 'u-x' });
    expect(inboxMeta(row(gone), { meId: 'me', names, now })).toBe('Document · added 1\u00a0h ago');
  });
  it('an event shows its start (all-day: the date)', () => {
    const e = eventItem(1, {
      allDay: true,
      startDate: '2027-01-08',
      createdAt: new Date(2026, 11, 21, 9, 0).toISOString(),
    });
    expect(inboxMeta(row(e), { names, now })).toBe(
      `Event · ${shortDate('2027-01-08')} · added yesterday`,
    );
  });
  it('shortDate: weekday, day, month without dots', () => {
    expect(shortDate('2026-12-22')).toMatch(/^\S+\u00a022\u00a0\S+$/);
  });
});
