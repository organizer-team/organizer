import { useSpaces } from '../api/hooks.ts';

/** Whether the user may create and edit content in the space (owner or editor; decision 55). */
export function useCanEdit(spaceId: string): boolean {
  const spaces = useSpaces();
  const role = spaces.data?.find((s) => s.id === spaceId)?.role;
  return role === 'owner' || role === 'editor';
}

/** The tooltip of a create control a viewer cannot use. */
export const VIEWER_HINT = 'Viewers can’t make changes in this space';
