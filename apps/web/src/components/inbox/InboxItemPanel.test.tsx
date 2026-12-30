import type { InboxItem } from '@organizer/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { fakeApi, personalSpace, seededQueryClient } from '../../fixtures.ts';
import { applyLiveMessage } from '../../live/live.ts';
import { InboxPage } from '../../pages/InboxPage.tsx';
import { API, server, testApi } from '../../test/msw.ts';
import { uuid } from '../../test/para-fixtures.ts';
import { docItem, inboxEntryItem } from '../../test/storage-fixtures.ts';
import { InboxItemPanelRoute, ReadyFooter } from './InboxItemPanel.tsx';

const S = personalSpace.id;
const ID = uuid(8501);

/** The Inbox with one entry; `kind()` changes what the list (and GET by id) answers. */
function setup(initial: InboxItem) {
  let item: InboxItem = initial;
  const posts: { path: string; body: unknown }[] = [];
  server.use(
    // the item is on the second page (the Inbox loads every page)
    http.get(`${API}/api/spaces/:id/inbox`, ({ request }) =>
      new URL(request.url).searchParams.get('cursor')
        ? HttpResponse.json({ items: [item], nextCursor: null })
        : HttpResponse.json({
            items: [docItem(900)].map((d) => ({ ...d, links: [] })),
            nextCursor: 'p2',
          }),
    ),
    http.get(`${API}/api/spaces/:id/counts`, () =>
      HttpResponse.json({ inbox: 1, inboxReady: 0, projects: 0, areas: 0, tasks: 0 }),
    ),
    http.get(`${API}/api/spaces/:id/members`, () => HttpResponse.json({ members: [] })),
    http.get(`${API}/api/inbox-entries/:id`, () => HttpResponse.json(item)),
    http.get(`${API}/api/:kind/:id/links`, () =>
      HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
    ),
    http.patch(`${API}/api/inbox-entries/:id`, async ({ request }) => {
      const body = (await request.json()) as { title?: string; text?: string };
      posts.push({ path: 'PATCH', body });
      item = { ...item, ...body, version: item.version + 1 } as InboxItem;
      return HttpResponse.json(item);
    }),
    http.post(`${API}/api/items/:id/kind`, async ({ request }) => {
      const body = (await request.json()) as { kind: string };
      posts.push({ path: new URL(request.url).pathname, body });
      const previousKind = item.type;
      item = { ...docItem(501, { id: ID, title: 'Gym', version: 2 }), links: [] } as InboxItem;
      return HttpResponse.json({ item, previousKind, carried: ['title'], warnings: [] });
    }),
  );
  const qc = seededQueryClient();
  const api = testApi({ getMe: fakeApi().getMe, getSpaces: fakeApi().getSpaces });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/inbox',
        element: <InboxPage />,
        children: [{ path: 'items/:itemId', element: <InboxItemPanelRoute /> }],
      },
    ],
    { initialEntries: [`/s/${S}/inbox/items/${ID}`] },
  );
  render(
    <AppProviders api={api} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return {
    qc,
    posts,
    router,
    set: (next: InboxItem) => {
      item = next;
    },
  };
}

const tabs = () => screen.findByRole('tablist', { name: 'Type' });
const selectedTab = async () =>
  within(await tabs())
    .getAllByRole('tab')
    .find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

describe('Inbox panel (CCEntryPanel)', () => {
  it('an inbox entry: type tabs, Title, Description with the counter, Linked to, Ready disabled', async () => {
    setup(inboxEntryItem(1, { title: 'Gym', description: 'Ask about February' }));
    const sheet = await screen.findByRole('dialog', { name: 'Inbox entry' });
    expect(
      within(await tabs())
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['Inbox entry', 'Task', 'Event', 'Document']);
    expect(await selectedTab()).toBe('Inbox entry');
    expect(await within(sheet).findByLabelText('Title')).toHaveValue('Gym');
    expect(within(sheet).getByLabelText('Description')).toHaveValue('Ask about February');
    expect(within(sheet).getByText('Plain text · 18 / 10 000')).toBeVisible();
    expect(within(sheet).getByRole('button', { name: '＋ Link' })).toBeVisible();
    expect(within(sheet).getByText('In the Inbox · saved')).toBeVisible();
    expect(within(sheet).getByText('Choose a type first')).toBeVisible();
    expect(within(sheet).getByRole('button', { name: 'Ready ▾' })).toBeDisabled();
    // no "create a project or area" link (escalate is PR 13)
    expect(within(sheet).queryByText(/project or area/i)).toBeNull();
  });

  it('editing the title saves it with the base version', async () => {
    const { posts } = setup(inboxEntryItem(1, { title: 'Gym' }));
    const title = await screen.findByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Gym call{Enter}');
    await waitFor(() =>
      expect(posts[0]).toEqual({ path: 'PATCH', body: { baseVersion: 1, title: 'Gym call' } }),
    );
  });

  it('choosing a tab is the type change (with today); the panel switches in place', async () => {
    const { posts } = setup(inboxEntryItem(1, { title: 'Gym' }));
    await tabs();
    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));
    await waitFor(() =>
      expect(posts[0]).toMatchObject({
        path: `/api/items/${ID}/kind`,
        body: {
          kind: 'document',
          baseVersion: 1,
          today: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        },
      }),
    );
    await waitFor(async () => expect(await selectedTab()).toBe('Document'));
    expect(await screen.findByRole('link', { name: 'Open the editor' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ready ▾' })).toBeEnabled();
  });

  it('a type change made elsewhere (entity.kind_changed) switches the tab in place', async () => {
    const { qc, set } = setup(inboxEntryItem(1, { title: 'Gym' }));
    expect(await selectedTab()).toBe('Inbox entry');
    set({ ...docItem(501, { id: ID, title: 'Gym', version: 2 }), links: [] } as InboxItem);
    act(() =>
      applyLiveMessage(
        qc,
        { type: 'entity.kind_changed', id: ID, spaceId: S, kind: 'document', version: 2 },
        { meId: undefined },
      ),
    );
    await waitFor(async () => expect(await selectedTab()).toBe('Document'));
    expect(screen.getByRole('dialog', { name: 'Document' })).toBeVisible();
  });
});

describe('the inbox entry panel’s ⋯ menu (PR 13)', () => {
  it('Version history across kinds and Create project / area from this…', async () => {
    setup({ ...inboxEntryItem(501, { id: ID, title: 'Gym', version: 3 }), links: [] } as InboxItem);
    server.use(
      http.get(`${API}/api/items/:id/revisions`, () =>
        HttpResponse.json({
          items: [
            {
              version: 3,
              authorIds: [],
              changedFields: ['kind'],
              createdAt: '2026-12-27T10:00:00Z',
              kind: 'edit',
              entityKind: 'inbox',
            },
            {
              version: 2,
              authorIds: [],
              changedFields: ['kind'],
              createdAt: '2026-12-26T10:00:00Z',
              kind: 'edit',
              entityKind: 'task',
            },
            {
              version: 1,
              authorIds: [],
              changedFields: [],
              createdAt: '2026-12-26T09:00:00Z',
              kind: 'edit',
              entityKind: 'inbox',
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    const sheet = await screen.findByRole('dialog', { name: 'Inbox entry' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Actions for Gym' }));
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
      'Create project from this…',
      'Create area from this…',
      'Version history',
    ]);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Version history' }));
    const history = await within(sheet).findByRole('region', { name: 'Version history' });
    expect(await within(history).findByText('Version 3 · Inbox entry')).toBeVisible();
    expect(within(history).getByText(/^Type: Task → Inbox entry/)).toBeVisible();
    expect(within(history).getByText(/^Type: Inbox entry → Task/)).toBeVisible();
    expect(
      within(history).getByRole('button', { name: 'Restore as task, version 2' }),
    ).toHaveTextContent('Restore as task');
  });
});

describe('ReadyFooter (2026-12-29)', () => {
  it('an entry without a type: Ready looks disabled and is described by the hint', () => {
    render(
      <ReadyFooter
        item={{ type: 'inbox' }}
        canEdit
        onReady={() => undefined}
        onChoosePlace={() => undefined}
      />,
    );
    const ready = screen.getByRole('button', { name: /Ready/ });
    expect(ready).toBeDisabled();
    expect(ready).toHaveClass('bg-surface', 'text-muted');
    expect(ready).not.toHaveClass('bg-primary');
    expect(ready).toHaveAccessibleDescription('Choose a type first');
  });

  it('a typed item: the filled primary Ready, no hint', () => {
    render(
      <ReadyFooter
        item={{ type: 'task' }}
        canEdit
        onReady={() => undefined}
        onChoosePlace={() => undefined}
      />,
    );
    const ready = screen.getByRole('button', { name: 'Ready' });
    expect(ready).toHaveClass('bg-primary');
    expect(ready).not.toHaveAttribute('aria-describedby');
  });
});
