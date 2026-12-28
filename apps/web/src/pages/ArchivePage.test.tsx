import type { ArchiveEntry } from '@organizer/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { uuid } from '../test/para-fixtures.ts';
import { archiveEntry } from '../test/storage-fixtures.ts';
import { archiveMeta, ArchivePage } from './ArchivePage.tsx';

const S = personalSpace.id;

function archiveServer(entries: ArchiveEntry[], answer: Record<string, unknown> = {}) {
  const calls: string[] = [];
  server.use(
    http.get(`${API}/api/spaces/:id/archive`, () =>
      HttpResponse.json({ items: entries, nextCursor: null }),
    ),
    http.post(`${API}/api/:kind/:id/unarchive`, ({ request, params }) => {
      calls.push(new URL(request.url).pathname);
      return HttpResponse.json({ id: params.id, ...answer });
    }),
  );
  return { calls };
}

function renderArchive(spaceId = S) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/archive',
        element: <ArchivePage />,
        children: [{ path: 'tasks/:taskId', element: <p>task panel</p> }],
      },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [`/s/${spaceId}/archive`] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router };
}

const sample = () => [
  archiveEntry('task', 5),
  archiveEntry('project', 4),
  archiveEntry('document', 3),
  archiveEntry('folder', 2),
  archiveEntry('project', 1),
  archiveEntry('event', 7),
];

describe('Archive: inbox entries', () => {
  it('an "Inbox" group lists archived inbox entries by their label, without a link', async () => {
    archiveServer([
      archiveEntry('inbox', 1, { title: '', firstLine: 'Call back' }),
      archiveEntry('inbox', 2, { title: '' }),
      archiveEntry('document', 3),
    ]);
    renderArchive();
    const group = await screen.findByRole('region', { name: 'Inbox' });
    expect(within(group).getByText('Call back')).toBeVisible();
    expect(within(group).getByText('Untitled')).toBeVisible();
    expect(within(group).queryByRole('link')).toBeNull();
  });
});

describe('archiveMeta (WArchive.dc.html)', () => {
  const at = '2026-11-02T10:00:00.000Z';
  const year = new Date().getFullYear() === 2026 ? '' : ' 2026';
  const name = (id: string) => (id === uuid(1) ? 'you' : undefined);
  const e = (type: ArchiveEntry['type'], over: Partial<ArchiveEntry> = {}): ArchiveEntry => ({
    type,
    id: uuid(9),
    title: 'X',
    archivedAt: at,
    archivedBy: null,
    ...over,
  });
  it('per kind: status, linked items, done, event date', () => {
    expect(archiveMeta(e('project', { status: 'completed', archivedBy: uuid(1) }), name)).toBe(
      `Completed · archived 2 Nov${year} by you`,
    );
    expect(archiveMeta(e('area', { linkCount: 14 }), name)).toBe(
      `Archived 2 Nov${year} · 14 linked items`,
    );
    expect(archiveMeta(e('task', { done: true }), name)).toBe(
      `Task · done · archived 2 Nov${year}`,
    );
    expect(
      archiveMeta(e('event', { allDay: true, startDate: '2026-10-12', startsAt: at }), name),
    ).toBe(`Event · 12 Oct${year} · archived 2 Nov${year}`);
    expect(archiveMeta(e('document'), name)).toBe(`Document · archived 2 Nov${year}`);
    // an older server without the fields
    expect(archiveMeta(e('project'), name)).toBe(`Project · archived 2 Nov${year}`);
  });
});

describe('Archive', () => {
  it('the filter asks once after typing pauses (debounced)', async () => {
    archiveServer(sample());
    const queries: string[] = [];
    server.use(
      http.get(`${API}/api/spaces/:id/archive`, ({ request }) => {
        queries.push(new URL(request.url).searchParams.get('q') ?? '');
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
    );
    renderArchive();
    await waitFor(() => expect(queries).toEqual(['']));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter archive' }), 'proj');
    await waitFor(() => expect(queries).toContain('proj'));
    expect(queries).toEqual(['', 'proj']);
  });

  it('grouped (Projects, Areas, Folders, Documents, Tasks, Calendar), newest first, with the archived meta line', async () => {
    archiveServer(sample());
    renderArchive();
    const projects = await screen.findByRole('region', { name: 'Projects' });
    expect(
      within(projects)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([expect.stringContaining('Project 4'), expect.stringContaining('Project 1')]);
    const names = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent?.replace(/ · \d+$/, '').trim());
    expect(names).toEqual(['Projects', 'Folders', 'Documents', 'Tasks', 'Calendar']);
    // tasks and events are not Resources: each kind has its own group
    expect(within(screen.getByRole('region', { name: 'Tasks' })).getByText('Task 5')).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'Calendar' })).getByText('Event 7'),
    ).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: 'Documents' })).getByText('Document 3'),
    ).toBeVisible();
    expect(within(projects).getAllByText(/^Project · archived /)).toHaveLength(2);
    expect(screen.getByRole('searchbox', { name: 'Filter archive' })).toBeInTheDocument();
    expect(within(projects).getByRole('link', { name: 'Project 4' })).toHaveAttribute(
      'href',
      `/s/${S}/projects/${uuid(6004)}`,
    );
    // a folder has no page of its own
    const folders = screen.getByRole('region', { name: 'Folders' });
    expect(within(folders).queryByRole('link')).toBeNull();
  });

  it('empty: "Nothing archived."', async () => {
    archiveServer([]);
    renderArchive();
    expect(await screen.findByText('Nothing archived.')).toBeVisible();
  });

  it.each([
    [{}, '“Task 5” unarchived'],
    [{ movedToInbox: true }, '“Task 5” restored to Inbox'],
  ])('Unarchive an item (%o): %s', async (answer, toast) => {
    const { calls } = archiveServer(sample(), answer);
    renderArchive();
    await userEvent.click(await screen.findByRole('button', { name: 'Unarchive Task 5' }));
    expect(await screen.findByText(toast)).toBeVisible();
    expect(calls).toEqual([`/api/tasks/${uuid(6005)}/unarchive`]);
  });

  it('Unarchive a folder whose parent is still archived: restored to Resources', async () => {
    const { calls } = archiveServer(sample(), { movedToRoot: true });
    renderArchive();
    await userEvent.click(await screen.findByRole('button', { name: 'Unarchive Folder 2' }));
    expect(await screen.findByText('“Folder 2” restored to Resources')).toBeVisible();
    expect(calls).toEqual([`/api/folders/${uuid(6002)}/unarchive`]);
  });

  it('an archived task opens in its panel (read only there)', async () => {
    archiveServer(sample());
    const { router } = renderArchive();
    await userEvent.click(await screen.findByRole('link', { name: 'Task 5' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/archive/tasks/${uuid(6005)}`),
    );
  });

  it('viewer: no Unarchive', async () => {
    archiveServer(sample());
    renderArchive(sampleSpaces[2]!.id);
    await screen.findByRole('region', { name: 'Projects' });
    expect(screen.queryByRole('button', { name: /Unarchive/ })).toBeNull();
  });
});
