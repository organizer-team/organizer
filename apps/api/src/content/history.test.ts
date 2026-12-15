import { describe, expect, it } from 'vitest';
import { apiFields, revisionKind } from './history.js';

describe('history mapping', () => {
  it('revisionKind (M2)', () => {
    expect(revisionKind(3, 'user')).toBe('restore');
    expect(revisionKind(3, 'checkpoint')).toBe('restore');
    expect(revisionKind(null, 'checkpoint')).toBe('checkpoint');
    expect(revisionKind(null, 'manual')).toBe('checkpoint');
    expect(revisionKind(null, 'user')).toBe('edit');
    expect(revisionKind(null, 'system')).toBe('edit');
  });

  it('apiFields maps columns to API names per kind (M3)', () => {
    expect(apiFields('document', ['folder_id', 'home', 'position', 'title'])).toEqual([
      'folderId',
      'home',
      'position',
      'title',
    ]);
    expect(apiFields('document', ['labels', 'is_pinned', 'deleted_at'])).toEqual(['deletedAt']);
    expect(apiFields('document', ['home_changed_at', 'content', 'is_pinned'])).toEqual(['content']);
    expect(
      apiFields('task', ['completed_at', 'due_date', 'status', 'assignee_id', 'labels']),
    ).toEqual(['completedAt', 'dueDate', 'status', 'assigneeId']);
    expect(apiFields('event', ['all_day', 'end_at', 'start_at', 'reminders'])).toEqual([
      'allDay',
      'endsAt',
      'startsAt',
    ]);
    expect(apiFields('task', ['title', 'title'])).toEqual(['title']);
    expect(apiFields('event', [])).toEqual([]);
  });
});
