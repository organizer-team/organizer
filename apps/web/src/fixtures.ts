import type { ApiClient, MeResponse, SpaceListEntry, SpaceSummary } from '@organizer/shared';
import type { QueryClient } from '@tanstack/react-query';
import { createQueryClient } from './App.tsx';
import { meKey, spacesKey } from './api/hooks.ts';
import type { Session } from './auth/session.tsx';

/** Sample data for unit tests and Storybook (no API). */
export const personalSpace: SpaceListEntry = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Personal',
  role: 'owner',
  isPersonal: true,
  version: 1,
  memberCount: 1,
};

export const sampleSpaces: SpaceListEntry[] = [
  personalSpace,
  {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Family',
    role: 'owner',
    isPersonal: false,
    version: 3,
    memberCount: 4,
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    name: 'Book club',
    role: 'viewer',
    isPersonal: false,
    version: 1,
    memberCount: 12,
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    name: 'Work',
    role: 'editor',
    isPersonal: false,
    version: 2,
    memberCount: 2,
  },
];

export const sampleMe: MeResponse = {
  id: '00000000-0000-4000-8000-0000000000aa',
  name: 'Alex Morgan',
  displayName: 'Alex Morgan',
  customName: null,
  email: 'alex@example.com',
  emailVerified: true,
  avatarUrl: null,
  preferences: {
    theme: 'system',
    weekStart: 'monday',
    style: 'calm',
    dateFormat: 'dmy',
    timeFormat: '24h',
  },
  personalSpaceId: personalSpace.id,
};

/** An in-memory API client with the sample data; methods can be overridden. */
export function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  let me = sampleMe;
  const spaces = [...sampleSpaces];
  return {
    request: () => Promise.reject(new Error('not implemented')),
    getMe: async () => me,
    updateMe: async (body) => {
      me = { ...me, preferences: { ...me.preferences, ...body.preferences } };
      if (body.displayName !== undefined) {
        const shown = body.displayName ?? 'Alex Morgan';
        me = { ...me, customName: body.displayName, name: shown, displayName: shown };
      }
      return me;
    },
    getSpaces: async () => spaces,
    createSpace: async (name) => {
      const s: SpaceSummary = {
        id: `00000000-0000-4000-8000-${String(spaces.length + 100).padStart(12, '0')}`,
        name,
        role: 'owner',
        isPersonal: false,
        version: 1,
      };
      spaces.push({ ...s, memberCount: 1 });
      return s;
    },
    ...overrides,
  };
}

export function fakeSession(overrides: Partial<Session> = {}): Session {
  return {
    isLoading: false,
    signedIn: true,
    signIn: async () => {},
    signOut: async () => {},
    signOutEverywhere: async () => {},
    completeSignIn: async () => true,
    deleteAccount: async () => {},
    switchAccount: async () => {},
    ...overrides,
  };
}

/** A query client already holding Me and the spaces (no loading state on the first render). */
export function seededQueryClient(): QueryClient {
  const qc = createQueryClient();
  // the app's retry count, without its real-time backoff (1 s, 2 s, 4 s): a test of a load error
  // must not depend on how fast a loaded runner gets through seven seconds of waiting
  const defaults = qc.getDefaultOptions();
  qc.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retryDelay: 0 } });
  qc.setQueryData(meKey, sampleMe);
  qc.setQueryData(spacesKey, sampleSpaces);
  return qc;
}
