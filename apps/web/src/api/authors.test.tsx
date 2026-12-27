import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, seededQueryClient } from '../fixtures.ts';
import { useAuthors } from './authors.ts';
import { useFormerMembers } from './people.ts';

const SPACE = '00000000-0000-4000-8000-000000000001';
const ME = '00000000-0000-4000-8000-0000000000a1';
const GONE = '00000000-0000-4000-8000-0000000000b2';

const api = fakeApi({
  request: (async (_m: string, url: string) => {
    if (url.endsWith('?former=true'))
      return {
        members: [
          {
            userId: GONE,
            name: 'Old Friend',
            email: null,
            avatarUrl: null,
            leftAt: '2026-12-01T00:00:00Z',
          },
        ],
      };
    if (url.endsWith('/members'))
      return {
        members: [{ userId: ME, name: 'Alex', email: 'a@x', avatarUrl: null, role: 'owner' }],
      };
    throw new Error(url);
  }) as never,
});

function wrap() {
  const qc = seededQueryClient();
  return ({ children }: { children: ReactNode }) => (
    <AppProviders api={api} queryClient={qc}>
      {children}
    </AppProviders>
  );
}

describe('useAuthors shares the former-members cache with useFormerMembers', () => {
  for (const order of ['authors first', 'former first'] as const) {
    it(order, async () => {
      const { result } = renderHook(
        () => {
          if (order === 'authors first') {
            const author = useAuthors(SPACE);
            const former = useFormerMembers(SPACE);
            return { author, former };
          }
          const former = useFormerMembers(SPACE);
          const author = useAuthors(SPACE);
          return { author, former };
        },
        { wrapper: wrap() },
      );
      await waitFor(() => expect(result.current.author(GONE).name).toBe('Old Friend'));
      expect(Array.isArray(result.current.former.data)).toBe(true);
      expect(result.current.former.data?.[0]?.name).toBe('Old Friend');
      expect(result.current.author(ME).name).toBe('Alex');
      expect(result.current.author('x').name).toBe('Deleted user');
    });
  }
});
