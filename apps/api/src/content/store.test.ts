import { describe, expect, it } from 'vitest';
import { kindHome, storedHome } from './store.js';

describe('storedHome', () => {
  it('maps the Inbox and Resources homes', () => {
    expect(storedHome({ home: 'inbox', folder_id: null })).toEqual({
      home: 'inbox',
      folderId: null,
    });
    expect(storedHome({ home: 'resources', folder_id: 'f1' })).toEqual({
      home: 'resources',
      folderId: 'f1',
    });
  });

  it('maps Tasks and the Calendar (0008)', () => {
    expect(storedHome({ home: 'tasks', folder_id: null })).toEqual({
      home: 'tasks',
      folderId: null,
    });
    expect(storedHome({ home: 'calendar', folder_id: null })).toEqual({
      home: 'calendar',
      folderId: null,
    });
  });
});

describe('kindHome (ADR-037)', () => {
  it('a document goes to the Resources root, a task to Tasks, an event to the Calendar', () => {
    expect(kindHome('document')).toEqual({ home: 'resources', folderId: null });
    expect(kindHome('task')).toEqual({ home: 'tasks', folderId: null });
    expect(kindHome('event')).toEqual({ home: 'calendar', folderId: null });
  });
});
