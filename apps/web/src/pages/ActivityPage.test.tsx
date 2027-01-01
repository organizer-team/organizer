import type { ActivityEntry } from '@organizer/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, seededQueryClient } from '../fixtures.ts';
import { ACTIVITY_PREFS_KEY, DEFAULT_ACTIVITY_FILTERS as DEFAULTS } from '../lib/activity.ts';
import { API, server, testApi } from '../test/msw.ts';
import { fullTask, taskEntry, uuid } from '../test/para-fixtures.ts';
import { ActivityPage, changedText, titleOf } from './ActivityPage.tsx';

const S = personalSpace.id;
const T1 = uuid(3001);
const T2 = uuid(3002);

const base = (n: number, at: string) => ({
  at: new Date(at).toISOString(),
  actors: [{ id: uuid(1), name: 'Ann', avatarUrl: null }],
  spaceId: S,
  spaceName: 'Personal',
  undo: null,
  undoBlockedByLater: false as const,
  id: `r:${n}`,
});

const routineDone = (n: number, at: string, over: Partial<ActivityEntry> = {}): ActivityEntry =>
  ({
    ...base(n, at),
    id: `c:${uuid(6000 + n)}`,
    kind: 'completion',
    target: { type: 'task', id: T1, title: `Water ${n}`, state: 'live' },
    details: {
      isRoutine: true,
      dueDate: '2026-12-27',
      nextDueDate: '2026-12-28',
      completionId: uuid(6000 + n),
    },
    ...over,
  }) as ActivityEntry;

const onceDone = (n: number, at: string, over: Partial<ActivityEntry> = {}): ActivityEntry =>
  ({
    ...base(n, at),
    kind: 'completion',
    target: { type: 'task', id: T2, title: `Call ${n}`, state: 'live' },
    details: { isRoutine: false, dueDate: null, nextDueDate: null },
    ...over,
  }) as ActivityEntry;

const edited = (n: number, at: string): ActivityEntry => ({
  ...base(n, at),
  kind: 'edited',
  target: { type: 'document', id: uuid(4000 + n), title: `Doc ${n}`, state: 'live' },
  details: { changedFields: ['title', 'content'] },
});

function activityServer(pages: ActivityEntry[][]) {
  const requests: URL[] = [];
  server.use(
    http.get(`${API}/api/activity`, ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      const i = Number(url.searchParams.get('cursor') ?? '0');
      return HttpResponse.json({
        items: pages[i] ?? [],
        nextCursor: i + 1 < pages.length ? String(i + 1) : null,
      });
    }),
    http.get(`${API}/api/spaces/:id/members`, () => HttpResponse.json({ members: [] })),
  );
  return { requests };
}

function renderActivity() {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/activity',
        element: <ActivityPage />,
        children: [{ path: 'tasks/:taskId', element: <p>task panel</p> }],
      },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [`/s/${S}/activity`] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router };
}

/** IntersectionObserver that reports every observed element as visible (jsdom has none). */
class VisibleObserver {
  constructor(private cb: IntersectionObserverCallback) {}
  observe(el: Element) {
    queueMicrotask(() =>
      this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as never),
    );
  }
  disconnect() {}
  unobserve() {}
}

beforeEach(() => localStorage.removeItem(ACTIVITY_PREFS_KEY));
afterEach(() => vi.unstubAllGlobals());

describe('ActivityPage', () => {
  it('default filters: my completions in this space; rows grouped by day', async () => {
    const { requests } = activityServer([
      [routineDone(1, '2026-12-27T08:00'), edited(2, '2026-12-26T09:00')],
    ]);
    renderActivity();
    expect(await screen.findByText('Water 1')).toBeInTheDocument();
    expect(requests[0]!.searchParams.get('spaceId')).toBe(S);
    expect(requests[0]!.searchParams.get('who')).toBe('me');
    expect(requests[0]!.searchParams.get('types')).toBe('completion');
    expect(requests[0]!.searchParams.get('allSpaces')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull();
    expect(screen.getAllByRole('region').length).toBe(2);
    expect(screen.getByText('That’s everything')).toBeInTheDocument();
  });

  it('changing a filter is remembered on this device; reset brings the defaults back', async () => {
    const { requests } = activityServer([[]]);
    renderActivity();
    await screen.findByText('Nothing completed yet.');
    await userEvent.click(screen.getByRole('button', { name: 'Who: Me' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Everyone' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(requests.at(-1)!.searchParams.get('who')).toBeNull());
    expect(JSON.parse(localStorage.getItem(ACTIVITY_PREFS_KEY)!)).toMatchObject({
      who: 'everyone',
    });
    expect(await screen.findByText('No activity matches these filters.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await waitFor(() => expect(requests.at(-1)!.searchParams.get('who')).toBe('me'));
    expect(JSON.parse(localStorage.getItem(ACTIVITY_PREFS_KEY)!)).toMatchObject({ who: 'me' });
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull();
  });

  it('stored filters are used at start', async () => {
    localStorage.setItem(
      ACTIVITY_PREFS_KEY,
      JSON.stringify({ scope: 'all', who: 'everyone', types: ['link'], period: 'today' }),
    );
    const { requests } = activityServer([[]]);
    renderActivity();
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));
    const p = requests[0]!.searchParams;
    expect([p.get('allSpaces'), p.get('types'), p.get('who'), p.get('tz') !== null]).toEqual([
      'true',
      'link',
      null,
      true,
    ]);
    expect(await screen.findByRole('button', { name: 'Reset to default' })).toBeInTheDocument();
  });

  it('infinite scroll: the next page loads and a day continues across pages', async () => {
    vi.stubGlobal('IntersectionObserver', VisibleObserver);
    const { requests } = activityServer([
      [routineDone(1, '2026-12-27T19:00'), routineDone(2, '2026-12-26T18:00')],
      [routineDone(3, '2026-12-26T08:00'), routineDone(4, '2026-12-20T08:00')],
    ]);
    renderActivity();
    expect(await screen.findByText('Water 4')).toBeInTheDocument();
    expect(requests.map((r) => r.searchParams.get('cursor'))).toEqual([null, '1']);
    const sections = screen.getAllByRole('region');
    expect(sections).toHaveLength(3);
    expect(within(sections[1]!).getByText('Water 2')).toBeInTheDocument();
    expect(within(sections[1]!).getByText('Water 3')).toBeInTheDocument();
    expect(screen.getByText('That’s everything')).toBeInTheDocument();
  });

  it('Undo of a routine completion calls the completion undo route', async () => {
    const undos: unknown[] = [];
    activityServer([
      [
        routineDone(2, '2026-12-27T19:00', {
          undo: { kind: 'routine', taskId: T1, completionId: uuid(6002), baseVersion: 5 },
        }),
        routineDone(1, '2026-12-27T08:00', { undoBlockedByLater: true }),
      ],
    ]);
    server.use(
      http.post(`${API}/api/task-log/${uuid(6002)}/undo`, async ({ request }) => {
        undos.push(await request.json());
        return HttpResponse.json({
          task: fullTask(taskEntry(3001), { version: 6 }),
          entry: {
            id: uuid(6002),
            spaceId: S,
            taskId: T1,
            kind: 'completion',
            userId: uuid(1),
            occurredAt: '2026-12-27T19:00:00.000Z',
            source: null,
            startedAt: null,
            endedAt: null,
            durationSeconds: null,
            eventId: null,
            completionId: null,
            fromStatus: null,
            toStatus: null,
            dueDate: null,
            nextDueDate: null,
            taskVersion: 5,
            voidedAt: '2026-12-27T19:05:00.000Z',
            voidedBy: uuid(1),
            note: '',
            createdAt: '2026-12-27T19:00:00.000Z',
            updatedAt: '2026-12-27T19:05:00.000Z',
          },
        });
      }),
    );
    renderActivity();
    expect(await screen.findByText('Undo the later one first')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo completion of Water 1' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Undo completion of Water 2' }));
    await waitFor(() => expect(undos).toEqual([{ baseVersion: 5 }]));
    expect(await screen.findByText('Completion undone')).toBeInTheDocument();
  });

  it('Undo of a one-off completion sends PATCH with the status before', async () => {
    const patches: unknown[] = [];
    activityServer([
      [
        onceDone(1, '2026-12-27T10:00', {
          undo: { kind: 'task', taskId: T2, baseVersion: 3, status: 'in_progress' },
        }),
        onceDone(2, '2026-12-27T09:00'),
      ],
    ]);
    server.use(
      http.get(`${API}/api/tasks/${T2}`, () =>
        HttpResponse.json(fullTask(taskEntry(3002), { version: 3, status: 'done', done: true })),
      ),
      http.patch(`${API}/api/tasks/${T2}`, async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json(fullTask(taskEntry(3002), { version: 4 }));
      }),
    );
    renderActivity();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo completion of Call 1' }));
    await waitFor(() => expect(patches).toEqual([{ baseVersion: 3, status: 'in_progress' }]));
    expect(await screen.findByText('Completion undone')).toBeInTheDocument();
    // another non-undoable completion shows nothing
    expect(screen.queryByRole('button', { name: 'Undo completion of Call 2' })).toBeNull();
  });

  it('a 409 from the undo shows the reason as a toast', async () => {
    activityServer([
      [
        onceDone(1, '2026-12-27T10:00', {
          undo: { kind: 'task', taskId: T2, baseVersion: 3, status: 'todo' },
        }),
      ],
    ]);
    server.use(
      http.get(`${API}/api/tasks/${T2}`, () =>
        HttpResponse.json(fullTask(taskEntry(3002), { version: 3, status: 'done', done: true })),
      ),
      http.patch(`${API}/api/tasks/${T2}`, () =>
        HttpResponse.json(
          {
            error: 'conflict',
            current: fullTask(taskEntry(3002), { version: 4 }),
            conflictingFields: ['title'],
          },
          { status: 409 },
        ),
      ),
    );
    renderActivity();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo completion of Call 1' }));
    expect(
      (
        await screen.findAllByText(
          'Can’t undo: the task changed after this completion. Use History.',
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  it('one-off: the task changed since the completion (another version): no PATCH, the reason', async () => {
    const patches: unknown[] = [];
    activityServer([
      [
        onceDone(1, '2026-12-27T10:00', {
          undo: { kind: 'task', taskId: T2, baseVersion: 3, status: 'todo' },
        }),
      ],
    ]);
    server.use(
      http.get(`${API}/api/tasks/${T2}`, () =>
        HttpResponse.json(fullTask(taskEntry(3002), { version: 4, status: 'done', done: true })),
      ),
      http.patch(`${API}/api/tasks/${T2}`, async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json(fullTask(taskEntry(3002), { version: 5 }));
      }),
    );
    renderActivity();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo completion of Call 1' }));
    expect(
      (
        await screen.findAllByText(
          'Can’t undo: the task changed after this completion. Use History.',
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(patches).toEqual([]);
  });

  it('a failed next page stops loading and offers Retry', async () => {
    vi.stubGlobal('IntersectionObserver', VisibleObserver);
    let fail = true;
    const requests: (string | null)[] = [];
    server.use(
      http.get(`${API}/api/activity`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        requests.push(cursor);
        if (cursor === null)
          return HttpResponse.json({
            items: [routineDone(1, '2026-12-27T19:00')],
            nextCursor: '1',
          });
        if (fail) return HttpResponse.json({ error: 'invalid_request' }, { status: 400 });
        return HttpResponse.json({ items: [routineDone(2, '2026-12-26T19:00')], nextCursor: null });
      }),
      http.get(`${API}/api/spaces/:id/members`, () => HttpResponse.json({ members: [] })),
    );
    renderActivity();
    expect(await screen.findByText('Couldn’t load earlier activity.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 100));
    const tries = requests.filter((c) => c === '1').length;
    expect(tries).toBeLessThanOrEqual(1);
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Water 2')).toBeInTheDocument();
    expect(screen.getByText('That’s everything')).toBeInTheDocument();
  });

  it('stored people not in this space are dropped; none left: me', async () => {
    localStorage.setItem(
      ACTIVITY_PREFS_KEY,
      JSON.stringify({ ...DEFAULTS, who: [uuid(901), uuid(902)] }),
    );
    const { requests } = activityServer([[]]);
    server.use(
      http.get(`${API}/api/spaces/:id/members`, ({ request }) =>
        HttpResponse.json({
          members:
            new URL(request.url).searchParams.get('former') === 'true'
              ? [
                  {
                    userId: uuid(902),
                    name: 'Old',
                    email: null,
                    avatarUrl: null,
                    leftAt: '2026-12-01T00:00:00.000Z',
                  },
                ]
              : [],
        }),
      ),
    );
    renderActivity();
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(ACTIVITY_PREFS_KEY)!).who).toEqual([uuid(902)]),
    );
    await waitFor(() => expect(requests.at(-1)!.searchParams.get('who')).toBe(uuid(902)));
  });

  it('all my spaces: the Who menu offers people of other spaces and keeps them', async () => {
    const OTHER = '00000000-0000-4000-8000-000000000002';
    const { requests } = activityServer([[]]);
    server.use(
      http.get(`${API}/api/spaces/:id/members`, ({ request, params }) =>
        HttpResponse.json({
          members:
            params.id === OTHER && new URL(request.url).searchParams.get('former') !== 'true'
              ? [
                  {
                    userId: uuid(950),
                    name: 'Bob',
                    email: 'b@x.test',
                    avatarUrl: null,
                    role: 'editor',
                  },
                ]
              : [],
        }),
      ),
    );
    renderActivity();
    await userEvent.click(await screen.findByRole('button', { name: /^Space:/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'All my spaces' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(requests.at(-1)!.searchParams.get('allSpaces')).toBe('true'));
    await userEvent.click(screen.getByRole('button', { name: 'Who: Me' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Bob' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(requests.at(-1)!.searchParams.get('who')).toBe(uuid(950)));
    expect(await screen.findByRole('button', { name: 'Who: Bob' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(ACTIVITY_PREFS_KEY)!).who).toEqual([uuid(950)]);
  });

  it('an undone routine completion reads "Undid completion" with a muted tile and no Undo', async () => {
    activityServer([
      [
        {
          ...base(9, '2026-12-27T10:00'),
          kind: 'completion_undone',
          target: { type: 'task', id: T1, title: 'Water', state: 'live' },
          details: { isRoutine: true, dueDate: '2026-12-27', completionId: null },
        },
      ],
    ]);
    renderActivity();
    const link = await screen.findByRole('link', { name: 'Water' });
    const row = link.closest('li')!;
    expect(within(row).getByText('Undid completion')).toBeInTheDocument();
    expect(within(row).getByText(/Due/)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /Undo/ })).toBeNull();
    expect(row.querySelector('.lucide-circle')).not.toBeNull();
    expect(row.querySelector('.lucide-check')).toBeNull();
  });

  it('a task row opens the task panel; a deleted target is not a link', async () => {
    activityServer([
      [
        onceDone(1, '2026-12-27T10:00'),
        onceDone(2, '2026-12-27T09:00', {
          target: { type: 'task', id: uuid(3003), title: 'Deleted', state: 'deleted' },
        }),
      ],
    ]);
    const { router } = renderActivity();
    expect(await screen.findByText('Deleted')).not.toHaveAttribute('href');
    await userEvent.click(screen.getByRole('link', { name: 'Call 1' }));
    expect(router.state.location.pathname).toBe(`/s/${S}/activity/tasks/${T2}`);
  });
});

describe('changedText', () => {
  it('labels the API fields once', () => {
    expect(changedText(['startLocal', 'endLocal', 'location'])).toBe('Time, location');
    expect(changedText(['labels'])).toBe('');
  });
});

describe('titleOf', () => {
  it('labels an untitled inbox entry by its first line, else "Untitled"', () => {
    expect(titleOf({ type: 'inbox', title: '', firstLine: 'Buy milk' })).toBe('Buy milk');
    expect(titleOf({ type: 'inbox', title: '' })).toBe('Untitled');
    expect(titleOf({ type: 'inbox', title: 'Note' })).toBe('Note');
    expect(titleOf({ type: 'document', title: '' })).toBe('Untitled');
    expect(titleOf({ type: 'task', title: '' })).toBe('(untitled)');
  });
});
