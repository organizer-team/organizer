import { describe, expect, it } from 'vitest';
import { storedHome } from './store.js';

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

  it('treats the capture-classify homes (0005, not written yet) as unreachable', () => {
    expect(() => storedHome({ home: 'tasks', folder_id: null })).toThrow('unexpected item home');
    expect(() => storedHome({ home: 'calendar', folder_id: null })).toThrow('unexpected item home');
  });
});
