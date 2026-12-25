import { collaboratorColors } from '@organizer/tokens';
import { describe, expect, it } from 'vitest';
import { memberColor } from './colors.ts';

describe('memberColor', () => {
  it('is deterministic per user id and from the theme palette', () => {
    const id = '00000000-0000-4000-8000-0000000000aa';
    expect(memberColor(id, 'light')).toBe(memberColor(id, 'light'));
    expect(collaboratorColors.light).toContain(memberColor(id, 'light'));
    expect(collaboratorColors.dark).toContain(memberColor(id, 'dark'));
    expect(collaboratorColors.light.indexOf(memberColor(id, 'light'))).toBe(
      collaboratorColors.dark.indexOf(memberColor(id, 'dark')),
    );
  });

  it('spreads users over the palette', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `user-${i}`);
    expect(new Set(ids.map((id) => memberColor(id, 'light'))).size).toBeGreaterThan(3);
  });
});
