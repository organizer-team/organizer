import { describe, expect, it } from 'vitest';
import { filedItemPath, inboxPanelPath, itemPath, readyOpenPath } from './item-paths.ts';

const S = 'space';

describe('item paths (PR 13)', () => {
  it('an item in its kind home, the Inbox panel and the kind-neutral URL', () => {
    expect(filedItemPath(S, 'task', 't')).toBe('/s/space/tasks/t');
    expect(filedItemPath(S, 'event', 'e')).toBe('/s/space/calendar/events/e');
    expect(filedItemPath(S, 'document', 'd', 'f')).toBe('/s/space/resources/f/f');
    expect(filedItemPath(S, 'document', 'd')).toBe('/s/space/resources');
    expect(inboxPanelPath(S, 'x')).toBe('/s/space/inbox/items/x');
    expect(itemPath(S, 'x')).toBe('/s/space/items/x');
  });

  it('Ready: one item opens itself; several only when they all went to one place (decision 3)', () => {
    expect(readyOpenPath(S, [{ id: 't', type: 'task' }])).toBe('/s/space/tasks/t');
    expect(
      readyOpenPath(S, [
        { id: 't1', type: 'task' },
        { id: 't2', type: 'task' },
      ]),
    ).toBe('/s/space/tasks');
    expect(
      readyOpenPath(
        S,
        [
          { id: 'd1', type: 'document' },
          { id: 'd2', type: 'document' },
        ],
        { d1: 'f', d2: 'f' },
      ),
    ).toBe('/s/space/resources/f/f');
    // two folders, or mixed kinds: no Open
    expect(
      readyOpenPath(
        S,
        [
          { id: 'd1', type: 'document' },
          { id: 'd2', type: 'document' },
        ],
        { d1: 'f' },
      ),
    ).toBeUndefined();
    expect(
      readyOpenPath(S, [
        { id: 't', type: 'task' },
        { id: 'e', type: 'event' },
      ]),
    ).toBeUndefined();
    expect(readyOpenPath(S, [])).toBeUndefined();
  });
});
