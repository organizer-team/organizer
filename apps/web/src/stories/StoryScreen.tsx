import type { ApiClient } from '@organizer/shared';
import { useState, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { AppProviders } from '../App.tsx';
import type { CollabConnector } from '../collab/context.tsx';
import { fakeSession, seededQueryClient } from '../fixtures.ts';

/** A screen at a route with its own API and query client; `storage` is written before the render. */
export function StoryScreen({
  path,
  url,
  element,
  api,
  storage = {},
  childRoutes,
  state,
  collab,
  bare = false,
}: {
  path: string;
  url: string;
  element: ReactNode;
  api: ApiClient;
  storage?: Record<string, unknown>;
  /** Nested routes of the screen (the task panel). */
  childRoutes?: RouteObject[];
  /** Router state of the first entry (where a page was opened from). */
  state?: unknown;
  /** Co-editing sessions (a fake connector for document stories). */
  collab?: CollabConnector;
  /** A full-page screen with its own `main` (not wrapped). */
  bare?: boolean;
}) {
  const [router] = useState(() => {
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, JSON.stringify(v));
    return createMemoryRouter(
      [
        {
          path,
          element: bare ? (
            element
          ) : (
            <main className="min-h-dvh bg-surface p-6 text-ink">{element}</main>
          ),
          children: childRoutes,
        },
        { path: '*', element: <main>elsewhere</main> },
      ],
      {
        initialEntries: [
          {
            pathname: url.split('?')[0]!,
            search: url.includes('?') ? `?${url.split('?')[1]}` : '',
            state,
          },
        ],
      },
    );
  });
  const [qc] = useState(seededQueryClient);
  const [session] = useState(() => fakeSession());
  return (
    <AppProviders api={api} queryClient={qc} collab={collab} session={session}>
      <RouterProvider router={router} />
    </AppProviders>
  );
}
