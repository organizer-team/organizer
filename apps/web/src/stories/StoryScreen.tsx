import type { ApiClient } from '@organizer/shared';
import { useState, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppProviders } from '../App.tsx';
import { seededQueryClient } from '../fixtures.ts';

/** A screen at a route with its own API and query client; `storage` is written before the render. */
export function StoryScreen({
  path,
  url,
  element,
  api,
  storage = {},
}: {
  path: string;
  url: string;
  element: ReactNode;
  api: ApiClient;
  storage?: Record<string, unknown>;
}) {
  const [router] = useState(() => {
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, JSON.stringify(v));
    return createMemoryRouter(
      [
        { path, element: <main className="min-h-dvh bg-surface p-6 text-ink">{element}</main> },
        { path: '*', element: <main>elsewhere</main> },
      ],
      { initialEntries: [url] },
    );
  });
  const [qc] = useState(seededQueryClient);
  return (
    <AppProviders api={api} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>
  );
}
