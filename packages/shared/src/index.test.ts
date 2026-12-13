import { describe, expect, it } from 'vitest';
import { entityKinds, isEntityKind } from './index.js';

describe('isEntityKind', () => {
  it.each(['project', 'area', 'folder', 'document', 'task', 'event'])('accepts %s', (kind) => {
    expect(isEntityKind(kind)).toBe(true);
  });

  it('covers exactly the six content kinds', () => {
    expect([...entityKinds].sort()).toEqual([
      'area',
      'document',
      'event',
      'folder',
      'project',
      'task',
    ]);
  });

  it.each(['', 'Area', 'space', 'areas'])('rejects %j', (value) => {
    expect(isEntityKind(value)).toBe(false);
  });
});
