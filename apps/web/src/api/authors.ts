import { useMembers } from './para.ts';
import { useFormerMembers } from './people.ts';

export interface Author {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/**
 * Names of revision authors: current and former members; an unknown id is "Deleted user".
 * Built on `useMembers` and `useFormerMembers`, so each query key holds one shape.
 */
export function useAuthors(spaceId: string): (id: string) => Author {
  const members = useMembers(spaceId);
  const former = useFormerMembers(spaceId);
  return (id) => {
    const m =
      members.data?.find((x) => x.userId === id) ?? former.data?.find((x) => x.userId === id);
    return { id, name: m?.name ?? 'Deleted user', avatarUrl: m?.avatarUrl ?? null };
  };
}
