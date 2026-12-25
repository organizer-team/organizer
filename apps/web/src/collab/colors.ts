import { collaboratorColors } from '@organizer/tokens';
import type { ResolvedTheme } from '../lib/appearance.ts';

/**
 * A member's caret and selection colour in documents: the same for a user id in every document and
 * on every device (a hash of the id into the tokens' collaborator palette of the theme).
 */
export function memberColor(userId: string, theme: ResolvedTheme): string {
  const palette = collaboratorColors[theme];
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) >>> 0;
  return palette[h % palette.length] ?? palette[0]!;
}
