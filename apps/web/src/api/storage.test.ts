import type { ApiClient } from '@organizer/shared';
import { describe, expect, it, vi } from 'vitest';
import { canFile, homeChipLabel, homeLabel, moveItem } from './storage.ts';

describe('homes per kind (ADR-037)', () => {
  it('homeLabel names every home', () => {
    expect(homeLabel('inbox')).toBe('Inbox');
    expect(homeLabel('resources')).toBe('Resources');
    expect(homeLabel('tasks')).toBe('Tasks');
    expect(homeLabel('calendar')).toBe('Calendar');
  });

  it('only documents go into folders', () => {
    expect(canFile({ type: 'document' })).toBe(true);
    expect(canFile({ type: 'task' })).toBe(false);
    expect(canFile({ type: 'event' })).toBe(false);
  });

  it('moveItem: a task or an event out of the Inbox goes to its kind home', () => {
    const request = vi.fn().mockResolvedValue({});
    const api = { request } as unknown as ApiClient;
    void moveItem(api, { type: 'task', id: 't' }, { folderId: null });
    void moveItem(api, { type: 'event', id: 'e' }, { folderId: 'f' });
    void moveItem(api, { type: 'document', id: 'd' }, { folderId: 'f' });
    void moveItem(api, { type: 'document', id: 'd' }, { folderId: null });
    void moveItem(api, { type: 'task', id: 't' }, { home: 'inbox' });
    expect(request.mock.calls.map((c) => [c[1], (c[2] as { body: unknown }).body])).toEqual([
      ['/api/tasks/t/move', { home: 'tasks' }],
      ['/api/events/e/move', { home: 'calendar' }],
      ['/api/documents/d/move', { folderId: 'f' }],
      ['/api/documents/d/move', { home: 'resources' }],
      ['/api/tasks/t/move', { home: 'inbox' }],
    ]);
  });
});

describe('homeChipLabel (2026-12-29)', () => {
  it('names the home only when it differs from the list the row is in', () => {
    expect(homeChipLabel('tasks', 'tasks')).toBeNull();
    expect(homeChipLabel('calendar', 'calendar')).toBeNull();
    expect(homeChipLabel('resources', 'resources')).toBeNull();
    expect(homeChipLabel('inbox', 'tasks')).toBe('Inbox');
    expect(homeChipLabel('tasks', 'calendar')).toBe('Tasks');
    expect(homeChipLabel('resources', null)).toBe('Resources');
  });
});
