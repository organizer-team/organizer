import type { TrashItem } from '@organizer/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { uuid } from '../test/para-fixtures.ts';
import { trashEntry } from '../test/storage-fixtures.ts';
import { daysLeftLabel, TrashPage, trashMeta } from './TrashPage.tsx';

const S = personalSpace.id;
const FAMILY = sampleSpaces[1]!.id; // owner
const WORK = sampleSpaces[3]!.id; // editor

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function trashServer(entries: TrashItem[], opts: { parentTrashed?: string } = {}) {
  let items = [...entries];
  const calls: Call[] = [];
  const record = async (request: Request) => {
    const text = await request.text();
    calls.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: text ? (JSON.parse(text) as unknown) : null,
    });
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  };
  server.use(
    http.get(`${API}/api/spaces/:id/trash`, () => HttpResponse.json({ items, nextCursor: null })),
    http.get(`${API}/api/spaces/:id/members`, () =>
      HttpResponse.json({
        members: [
          { userId: uuid(77), name: 'Sam Lee', email: 's@x.test', avatarUrl: null, role: 'editor' },
        ],
      }),
    ),
    http.post(`${API}/api/:kind/:id/restore`, async ({ request, params }) => {
      const body = await record(request);
      if (opts.parentTrashed && !body.toInbox)
        return HttpResponse.json(
          { error: 'parent_trashed', folderId: uuid(1), folderTitle: opts.parentTrashed },
          { status: 409 },
        );
      items = items.filter((i) => i.id !== params.id);
      return HttpResponse.json({ id: params.id });
    }),
    http.delete(`${API}/api/trash/:kind/:id`, async ({ request, params }) => {
      await record(request);
      // the API's paths use the plural kinds
      if (
        !['projects', 'areas', 'folders', 'documents', 'tasks', 'events'].includes(
          String(params.kind),
        )
      )
        return HttpResponse.json({ error: 'not_found' }, { status: 404 });
      items = items.filter((i) => i.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/api/spaces/:id/trash/empty`, async ({ request }) => {
      await record(request);
      const deleted = items.length;
      items = [];
      return HttpResponse.json({ deleted, skipped: [] });
    }),
  );
  return { calls };
}

function renderTrash(spaceId = S) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter([{ path: '/s/:spaceId/trash', element: <TrashPage /> }], {
    initialEntries: [`/s/${spaceId}/trash`],
  });
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

const sample = () => [
  trashEntry('task', 1, { deletedBy: uuid(77) }),
  trashEntry('folder', 2, { itemsInside: 3 }),
];

describe('Trash', () => {
  it('"<Kind> · deleted by · ago", the days left; folders count the items inside', async () => {
    trashServer(sample());
    renderTrash();
    const list = await screen.findByRole('region', { name: 'Trash entries' });
    const rows = await within(list).findAllByRole('listitem');
    await waitFor(() => expect(rows[0]).toHaveTextContent('Task · deleted by Sam Lee'));
    expect(rows[1]).toHaveTextContent('Folder with 3 items · deleted by you');
    const now = Date.parse('2026-12-25T10:00:00.000Z');
    expect(trashMeta(sample()[0]!, 'Sam Lee', now)).toMatch(/^Task · deleted by Sam Lee · .+ ago$/);
    expect(daysLeftLabel(sample()[0]!, now)).toBe('25 days left');
    expect(screen.getByText(/^Viewers can see the trash but cannot restore\./)).toBeVisible();
  });

  it('empty: "Trash is empty."', async () => {
    trashServer([]);
    renderTrash();
    expect(await screen.findByText('Trash is empty.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Empty trash' })).toBeDisabled();
  });

  it('Restore: the entry leaves the trash', async () => {
    const { calls } = trashServer(sample());
    renderTrash();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore Task 1' }));
    expect(await screen.findByText('“Task 1” restored')).toBeVisible();
    expect(calls[0]).toEqual({
      method: 'POST',
      path: `/api/tasks/${uuid(6501)}/restore`,
      body: {},
    });
    await waitFor(() => expect(screen.queryByText('Task 1')).toBeNull());
  });

  it('Restore under a trashed folder offers the Inbox instead', async () => {
    const { calls } = trashServer(sample(), { parentTrashed: 'Recipes' });
    renderTrash();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore Task 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Its folder is in the Trash' });
    expect(dialog).toHaveTextContent(
      'The folder “Recipes” is in the Trash. Restore “Task 1” to the Inbox instead?',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore to Inbox' }));
    expect(await screen.findByText('“Task 1” restored to Inbox')).toBeVisible();
    expect(calls[1]?.body).toEqual({ toInbox: true });
  });

  it('Delete forever (owner): named, "This can’t be undone"; Cancel keeps it', async () => {
    const { calls } = trashServer(sample());
    renderTrash();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete forever Task 1' }));
    let dialog = await screen.findByRole('dialog', { name: 'Delete “Task 1” forever?' });
    expect(within(dialog).getByText('This can’t be undone.')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Delete forever Task 1' }));
    dialog = await screen.findByRole('dialog', { name: 'Delete “Task 1” forever?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete forever' }));
    expect(await screen.findByText('“Task 1” deleted forever')).toBeVisible();
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: `/api/trash/tasks/${uuid(6501)}` });
  });

  it('Empty trash (owner) after the confirmation', async () => {
    const { calls } = trashServer(sample());
    renderTrash(FAMILY);
    await userEvent.click(await screen.findByRole('button', { name: 'Empty trash' }));
    const dialog = await screen.findByRole('dialog', { name: 'Empty the trash?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Empty trash' }));
    expect(await screen.findByText('Trash emptied')).toBeVisible();
    expect(calls[0]?.path).toBe(`/api/spaces/${FAMILY}/trash/empty`);
    expect(await screen.findByText('Trash is empty.')).toBeVisible();
  });

  it('editor: Restore but no Delete forever or Empty trash', async () => {
    trashServer(sample());
    renderTrash(WORK);
    expect(await screen.findByRole('button', { name: 'Restore Task 1' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /forever/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Empty trash' })).toBeNull();
  });
});
