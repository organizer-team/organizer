import type { SearchItem } from '@organizer/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { linkBatch } from '../../api/storage.ts';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../../fixtures.ts';
import { clearRecent, pushRecent, readRecent, RECENT_KEY, RECENT_MAX } from '../../lib/recent.ts';
import { filterResults, placeOf, SearchPage } from '../../pages/SearchPage.tsx';
import { API, server, testApi } from '../../test/msw.ts';
import { switchTarget } from '../Sidebar.tsx';
import { paletteMeta, SearchPalette } from './SearchPalette.tsx';

const S = personalSpace.id;
const FAMILY = sampleSpaces[1]!.id;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const hit = (n: number, over: Partial<SearchItem> = {}): SearchItem => ({
  type: 'task',
  id: id(n),
  spaceId: S,
  spaceName: 'Personal',
  title: `Buy milk ${n}`,
  home: 'inbox',
  folderId: null,
  homePath: [],
  archived: false,
  ...over,
});

function searchServer(items: SearchItem[], textSearched = true) {
  const urls: URL[] = [];
  server.use(
    http.get(`${API}/api/search`, ({ request }) => {
      urls.push(new URL(request.url));
      return HttpResponse.json({ items, nextCursor: null, textSearched });
    }),
  );
  return urls;
}

function renderWith(path: string, element: React.ReactNode, routePath: string) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      { path: routePath, element },
      { path: '*', element: <p>elsewhere</p> },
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

function Palette({ run }: { run: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <SearchPalette
      open={open}
      onOpenChange={setOpen}
      spaceId={S}
      commands={[{ id: 'agenda', label: 'Go to Agenda', run }]}
    />
  );
}

beforeEach(() => localStorage.clear());

describe('recent items', () => {
  it('keeps at most 10, newest first, no duplicates', () => {
    for (let n = 1; n <= 12; n++)
      pushRecent({ type: 'task', id: id(n), title: `T${n}`, spaceId: S });
    pushRecent({ type: 'task', id: id(5), title: 'T5', spaceId: S });
    const r = readRecent();
    expect(r).toHaveLength(RECENT_MAX);
    expect(r[0]!.id).toBe(id(5));
    expect(r.filter((x) => x.id === id(5))).toHaveLength(1);
    clearRecent();
    expect(readRecent()).toEqual([]);
    localStorage.setItem(RECENT_KEY, 'not json');
    expect(readRecent()).toEqual([]);
  });
});

describe('Search palette', () => {
  it('empty: recent items of this space and commands; Enter runs the active one', async () => {
    pushRecent({ type: 'document', id: id(9), title: 'Other space doc', spaceId: FAMILY });
    pushRecent({ type: 'task', id: id(8), title: 'Water plants', spaceId: S });
    const run = vi.fn();
    renderWith('/', <Palette run={run} />, '/');
    const recent = await screen.findByRole('group', { name: 'Recent' });
    expect(within(recent).getByText('Water plants')).toBeInTheDocument();
    expect(screen.queryByText('Other space doc')).toBeNull();
    const input = screen.getByRole('combobox', { name: 'Search' });
    await userEvent.type(input, '{ArrowDown}{Enter}');
    expect(run).toHaveBeenCalled();
  });

  it('typing: results of this space with highlight, arrows + Enter open one', async () => {
    const urls = searchServer([hit(1), hit(2, { spaceId: FAMILY, spaceName: 'Family' })]);
    const router = renderWith('/', <Palette run={() => {}} />, '/');
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'milk');
    const results = await screen.findByRole('group', { name: 'Titles' });
    await within(results).findByText('milk');
    expect(within(results).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'See all results' })).toBeInTheDocument();
    expect(screen.getByText('Items in Trash are not searched.')).toBeInTheDocument();
    expect(urls[0]!.searchParams.get('spaceId')).toBe(S);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${id(1)}`));
    expect(readRecent()[0]!.id).toBe(id(1));
  });

  it('"See all results" opens the results page with the query', async () => {
    searchServer([hit(1)]);
    const router = renderWith('/', <Palette run={() => {}} />, '/');
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'mi');
    await userEvent.click(await screen.findByRole('option', { name: 'See all results' }));
    expect(router.state.location.pathname).toBe(`/s/${S}/search`);
    expect(router.state.location.search).toBe('?q=mi');
  });

  it('short query: text hint; one character: "Type at least 2 characters."', async () => {
    searchServer([], false);
    renderWith('/', <Palette run={() => {}} />, '/');
    const input = await screen.findByRole('combobox', { name: 'Search' });
    await userEvent.type(input, 'a');
    expect(screen.getByText('Type at least 2 characters.')).toBeInTheDocument();
    await userEvent.type(input, 'b');
    expect(
      await screen.findByText('Type 3+ characters to search document text'),
    ).toBeInTheDocument();
  });
});

describe('Search results page', () => {
  const items = [
    hit(1, { title: 'Milk run' }),
    hit(2, {
      type: 'document',
      title: 'Milk notes',
      home: 'resources',
      folderId: id(50),
      homePath: [{ id: id(50), title: 'Food' }],
    }),
    hit(3, {
      type: 'project',
      title: 'Milk project',
      spaceId: FAMILY,
      spaceName: 'Family',
      home: 'project',
    }),
    hit(4, { type: 'event', title: 'Milk day', archived: true }),
  ];

  it('type and place filters, All spaces with the space name', async () => {
    searchServer(items);
    renderWith(`/s/${S}/search?q=milk`, <SearchPage />, '/s/:spaceId/search');
    const list = await screen.findByRole('region', { name: 'Search results' });
    await within(list).findByText('run');
    expect(within(list).queryByText('project')).toBeNull(); // other space hidden
    await userEvent.click(screen.getByRole('button', { name: 'All spaces' }));
    expect(await within(list).findByText('Family')).toBeInTheDocument();
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Types' })).getByRole('button', {
        name: 'Documents',
      }),
    );
    expect(within(list).queryByText('run')).toBeNull();
    expect(within(list).getByText('notes')).toBeInTheDocument();
  });

  it('a page the filters hide completely loads the next pages by itself', async () => {
    let n = 0;
    server.use(
      http.get(`${API}/api/search`, () => {
        n += 1;
        return n === 1
          ? HttpResponse.json({
              items: [hit(1, { spaceId: FAMILY, spaceName: 'Family' })],
              nextCursor: 'c1',
              textSearched: true,
            })
          : HttpResponse.json({
              items: [hit(2, { title: 'Milk here' })],
              nextCursor: null,
              textSearched: true,
            });
      }),
    );
    renderWith(`/s/${S}/search?q=milk`, <SearchPage />, '/s/:spaceId/search');
    const list = await screen.findByRole('region', { name: 'Search results' });
    expect(await within(list).findByText('here')).toBeInTheDocument();
    expect(n).toBe(2);
  });

  it('textSearched=false shows the hint', async () => {
    searchServer([], false);
    renderWith(`/s/${S}/search?q=mi`, <SearchPage />, '/s/:spaceId/search');
    expect(
      await screen.findByText('Type 3+ characters to search document text'),
    ).toBeInTheDocument();
  });

  it('paletteMeta: kind · space › folders · archived, or the snippet', () => {
    expect(paletteMeta(hit(1, { homePath: [{ id: id(5), title: 'Home' }] }))).toMatch(/ › Home$/);
    expect(paletteMeta(hit(2, { archived: true }))).toMatch(/ · archived$/);
    expect(paletteMeta(hit(3, { snippet: { text: 'the old flat', match: [8, 12] } }))).toBe(
      '…the old flat…',
    );
    // an open task due before today: "· overdue" (WSearch.dc.html)
    expect(paletteMeta(hit(4, { dueDate: '2026-12-01', done: false }), '2026-12-22')).toBe(
      'Task · Personal · overdue',
    );
    expect(paletteMeta(hit(5, { dueDate: '2026-12-01', done: true }), '2026-12-22')).toBe(
      'Task · Personal',
    );
  });

  it('palette chips: This space by default, All spaces shows other spaces, kind chips filter', async () => {
    searchServer([
      hit(1),
      hit(2, { spaceId: FAMILY, spaceName: 'Family' }),
      hit(3, { type: 'document', title: 'Buy milk doc' }),
    ]);
    renderWith('/', <Palette run={() => {}} />, '/');
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'milk');
    const titles = await screen.findByRole('group', { name: 'Titles' });
    await waitFor(() => expect(within(titles).getAllByRole('option')).toHaveLength(2));
    const filters = screen.getByRole('group', { name: 'Search filters' });
    expect(within(filters).getByRole('button', { name: 'This space' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(within(filters).getByRole('button', { name: 'All spaces' }));
    expect(within(titles).getAllByRole('option')).toHaveLength(3);
    await userEvent.click(within(filters).getByRole('button', { name: 'Documents' }));
    expect(within(titles).getAllByRole('option')).toHaveLength(1);
  });

  it('placeOf and filterResults', () => {
    expect(placeOf(items[0]!)).toBe('inbox');
    expect(placeOf(items[1]!)).toBe('resources');
    expect(placeOf(items[2]!)).toBeNull();
    expect(placeOf(items[3]!)).toBe('archive');
    const f = filterResults(items, {
      types: new Set(),
      places: new Set(['archive']),
      allSpaces: true,
      spaceId: S,
    });
    expect(f.map((i) => i.id)).toEqual([id(4)]);
    // an item at the Resources root (empty homePath) is Resources, not Inbox (home)
    const rootItem = hit(5, { home: 'resources', folderId: null });
    expect(placeOf(rootItem)).toBe('resources');
    const opts = { types: new Set<never>(), allSpaces: true, spaceId: S };
    expect(
      filterResults([items[0]!, rootItem], { ...opts, places: new Set(['inbox']) }).map(
        (i) => i.id,
      ),
    ).toEqual([id(1)]);
    expect(
      filterResults([items[0]!, rootItem], { ...opts, places: new Set(['resources']) }).map(
        (i) => i.id,
      ),
    ).toEqual([id(5)]);
  });

  it('a failed next page stops auto-loading and offers "Couldn’t load more" with Retry', async () => {
    let n = 0;
    let fail = true;
    server.use(
      http.get(`${API}/api/search`, ({ request }) => {
        n += 1;
        if (!new URL(request.url).searchParams.get('cursor'))
          return HttpResponse.json({
            items: [hit(1, { spaceId: FAMILY, spaceName: 'Family' })],
            nextCursor: 'c1',
            textSearched: true,
          });
        if (fail) return HttpResponse.json({ error: 'invalid_request' }, { status: 400 });
        return HttpResponse.json({
          items: [hit(2, { title: 'Milk here' })],
          nextCursor: null,
          textSearched: true,
        });
      }),
    );
    renderWith(`/s/${S}/search?q=milk`, <SearchPage />, '/s/:spaceId/search');
    expect(
      await screen.findByText('Couldn’t load more', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    const after = n;
    await new Promise((r) => setTimeout(r, 300));
    expect(n).toBe(after);
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const list = screen.getByRole('region', { name: 'Search results' });
    expect(await within(list).findByText('here')).toBeInTheDocument();
  });

  it('the query is NFC-normalised', async () => {
    const urls = searchServer([]);
    renderWith(
      `/s/${S}/search?q=${encodeURIComponent('cafe\u0301')}`,
      <SearchPage />,
      '/s/:spaceId/search',
    );
    await waitFor(() => expect(urls.length).toBeGreaterThan(0));
    expect(urls[0]!.searchParams.get('q')).toBe('caf\u00e9');
  });
});

describe('space switcher target', () => {
  it('keeps the section when it exists in every space, else the Inbox', () => {
    expect(switchTarget(`/s/${S}/calendar`, FAMILY)).toBe(`/s/${FAMILY}/calendar`);
    expect(switchTarget(`/s/${S}/projects/${id(3)}`, FAMILY)).toBe(`/s/${FAMILY}/projects`);
    expect(switchTarget(`/s/${S}/documents/${id(3)}`, FAMILY)).toBe(`/s/${FAMILY}/inbox`);
    expect(switchTarget('/settings', FAMILY)).toBe(`/s/${FAMILY}/inbox`);
  });
});

describe('linkBatch', () => {
  it('sends at most 100 entries per request, results in order', async () => {
    const sizes: number[] = [];
    server.use(
      http.post(`${API}/api/links/batch`, async ({ request }) => {
        const body = (await request.json()) as { remove: string[] };
        sizes.push(body.remove.length);
        return HttpResponse.json({ results: body.remove.map(() => ({ ok: true })) });
      }),
    );
    const r = await linkBatch(
      testApi(),
      'remove',
      Array.from({ length: 150 }, (_v, i) => id(i + 1)),
    );
    expect(sizes).toEqual([100, 50]);
    expect(r).toHaveLength(150);
  });
});
