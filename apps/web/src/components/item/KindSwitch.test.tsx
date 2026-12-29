import { render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { fakeApi, personalSpace, seededQueryClient } from '../../fixtures.ts';
import { API, server, testApi } from '../../test/msw.ts';
import { uuid } from '../../test/para-fixtures.ts';
import { ItemRoute, StaleKindRedirect } from './KindSwitch.tsx';

const S = personalSpace.id;
const ID = uuid(4242);

function Where() {
  const l = useLocation();
  return <p>at {l.pathname}</p>;
}

function renderAt(path: string) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      { path: '/s/:spaceId/items/:id', element: <ItemRoute /> },
      {
        path: '/s/:spaceId/tasks/:taskId',
        element: <StaleKindRedirect id={ID} own="task" fallback={<p>not available</p>} />,
      },
      { path: '*', element: <Where /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

const resolveAs = (entry: Record<string, unknown>) =>
  server.use(
    http.post(`${API}/api/items/resolve`, () =>
      HttpResponse.json({ items: [{ id: ID, ...entry }] }),
    ),
  );

describe('links resolve the live kind (CC-06)', () => {
  it('/s/:spaceId/items/:id opens any kind where it lives', async () => {
    resolveAs({ status: 'ok', type: 'event', title: 'Dentist', spaceId: S });
    renderAt(`/s/${S}/items/${ID}`);
    expect(await screen.findByText(`at /s/${S}/calendar/events/${ID}`)).toBeInTheDocument();
  });

  it('an inbox entry opens its Inbox panel', async () => {
    resolveAs({ status: 'ok', type: 'inbox', title: 'Idea', spaceId: S });
    renderAt(`/s/${S}/items/${ID}`);
    expect(await screen.findByText(`at /s/${S}/inbox/items/${ID}`)).toBeInTheDocument();
  });

  it('an old task URL of an item that is a document now redirects', async () => {
    resolveAs({ status: 'ok', type: 'document', title: 'Notes', spaceId: S });
    const router = renderAt(`/s/${S}/tasks/${ID}`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/documents/${ID}`));
  });

  it('the same kind, trashed or gone: the notice stays', async () => {
    resolveAs({ status: 'trashed', type: 'task', title: 'T', spaceId: S });
    renderAt(`/s/${S}/tasks/${ID}`);
    expect(await screen.findByText('not available')).toBeInTheDocument();
  });

  it('/items/:id of a trashed task: the notice names a task, not a document', async () => {
    resolveAs({ status: 'trashed', type: 'task', title: 'T', spaceId: S });
    renderAt(`/s/${S}/items/${ID}`);
    expect(await screen.findByText('This task is in the trash')).toBeVisible();
  });

  it('/items/:id without access or gone: the notice of an item', async () => {
    resolveAs({ status: 'no_access' });
    renderAt(`/s/${S}/items/${ID}`);
    expect(await screen.findByText('You don’t have access to this item')).toBeVisible();
  });
});
