import { describe, expect, it } from 'vitest';
import { entityKinds, isEntityKind } from './index.js';

describe('isEntityKind', () => {
  it.each(['area', 'document', 'task', 'event'])('accepts %s', (kind) => {
    expect(isEntityKind(kind)).toBe(true);
  });

  it('covers exactly the four kinds', () => {
    expect([...entityKinds].sort()).toEqual(['area', 'document', 'event', 'task']);
  });

  it.each(['', 'Area', 'space', 'areas'])('rejects %j', (value) => {
    expect(isEntityKind(value)).toBe(false);
  });
});
