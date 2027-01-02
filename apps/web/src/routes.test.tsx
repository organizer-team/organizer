import type { MeResponse, RegistryEntity, SpaceListEntry } from '@organizer/shared';
import { render, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppProviders } from './App.tsx';
import type { Session } from './auth/session.tsx';
import { routes } from './routes.tsx';
import { mockMatchMedia } from './test-media.ts';
import { API, server, testApi } from './test/msw.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const ENTITY_ID = '00000000-0000-4000-8000-000000000010';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

const me: MeResponse = {
  id: USER_ID,
  name: 'Ada Lovelace',
  displayName: 'Ada Lovelace',
  customName: null,
  email: 'ada@example.com',
  emailVerified: true,
  avatarUrl: null,
  personalSpaceId: SPACE_ID,
  preferences: {
    theme: 'system',
    weekStart: 'monday',
    style: 'calm',
    dateFormat: 'iso',
    timeFormat: '24h',
  },
};

const spaces: SpaceListEntry[] = [
  {
    id: SPACE_ID,
    name: 'Personal',
    isPersonal: true,
    role: 'owner',
    version: 1,
    memberCount: 1,
  },
];

const entity: RegistryEntity = {
  id: ENTITY_ID,
  spaceId: SPACE_ID,
  parentId: null,
  paraRole: 'project',
  title: 'Website redesign',
  description: '',
  position: 'a0',
  column: 0,
  homeChangedAt: '2027-01-01T00:00:00.000Z',
  activityAt: '2027-01-01T00:00:00.000Z',
  hasDoc: false,
  contentText: null,
  contentUpdatedAt: null,
  isTask: false,
  task: null,
  event: null,
  project: { projectStatus: 'active', deadline: null },
  version: 1,
  createdAt: '2027-01-01T00:00:00.000Z',
  createdBy: USER_ID,
  updatedAt: '2027-01-01T00:00:00.000Z',
  updatedBy: USER_ID,
  archivedAt: null,
  archivedBy: null,
  deletedAt: null,
  deletedBy: null,
};

const signedInSession: Session = {
  signedIn: true,
  isLoading: false,
  signIn: async () => undefined,
  signOut: async () => undefined,
  signOutEverywhere: async () => undefined,
  completeSignIn: async () => true,
  deleteAccount: async () => undefined,
  switchAccount: async () => undefined,
};

function renderRoute(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <AppProviders api={testApi()} session={signedInSession}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

describe('routes', () => {
  beforeEach(() => {
    localStorage.clear();
    mockMatchMedia();
    server.use(
      http.get(`${API}/api/me`, () => HttpResponse.json(me)),
      http.get(`${API}/api/spaces`, () => HttpResponse.json({ spaces })),
      http.get(`${API}/api/spaces/${SPACE_ID}/calendars`, () =>
        HttpResponse.json({ calendars: [] }),
      ),
      http.get(`${API}/api/entities/${ENTITY_ID}`, () => HttpResponse.json(entity)),
      http.get(`${API}/api/entities/${ENTITY_ID}/links`, () => HttpResponse.json({ links: [] })),
      http.get(`${API}/api/spaces/${SPACE_ID}/entities`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
    );
  });

  it('renders EntityPage at /s/:spaceId/e/:entityId', async () => {
    renderRoute(`/s/${SPACE_ID}/e/${ENTITY_ID}`);
    expect(await screen.findByRole('button', { name: 'Website redesign' })).toBeInTheDocument();
  });

  it('renders PARA & Calendar placeholder routes under /s/:spaceId/', async () => {
    for (const [segment, heading] of [
      ['inbox', 'Inbox'],
      ['projects', 'Projects'],
      ['areas', 'Areas'],
      ['resources', 'Resources'],
      ['tasks', 'Tasks'],
      ['task-logs', 'Task Logs'],
      ['agenda', 'Agenda'],
      ['calendar', 'Calendar'],
      ['activity', 'Activity'],
      ['archive', 'Archive'],
      ['trash', 'Trash'],
      ['settings', 'Space Settings'],
    ] as const) {
      const { unmount } = renderRoute(`/s/${SPACE_ID}/${segment}`);
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      unmount();
    }
  });
});
