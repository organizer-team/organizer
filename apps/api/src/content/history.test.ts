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
    expect(apiFields('area', ['parent_id', 'position', 'title'])).toEqual([
      'parentId',
      'position',
      'title',
    ]);
    expect(apiFields('area', ['color', 'labels', 'deleted_at'])).toEqual(['deletedAt']);
    expect(apiFields('document', ['area_id', 'content', 'is_pinned'])).toEqual([
      'areaId',
      'content',
    ]);
    expect(apiFields('task', ['completed_at', 'due_at', 'status', 'assignee_id'])).toEqual([
      'completedAt',
      'dueAt',
      'status',
    ]);
    expect(apiFields('event', ['all_day', 'end_at', 'start_at', 'reminders'])).toEqual([
      'allDay',
      'endsAt',
      'startsAt',
    ]);
    expect(apiFields('task', ['title', 'title'])).toEqual(['title']);
    expect(apiFields('event', [])).toEqual([]);
  });
});
