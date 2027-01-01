import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiContext } from '../api/context.tsx';
import { sampleSpaces } from '../fixtures.ts';
import { todayLocal } from '../lib/dates.ts';
import { clearHighlightedItems, useHighlightedItems } from '../lib/highlight.ts';
import type { SendableItem } from '../lib/send-to.ts';
import { setInboxConfirmSuppressed } from '../lib/send-to-prefs.ts';
import { clearToasts, setToastLifetime, setToastNavigator } from '../lib/toast.ts';
import { SettingsPage } from '../pages/SettingsPage.tsx';
import { server, testApi } from '../test/msw.ts';
import { SendToProvider, useSendTo, useSendToShortcut } from './SendToProvider.tsx';
import { Sidebar } from './Sidebar.tsx';
import { Toaster } from './Toaster.tsx';
import { TooltipProvider } from './ui/tooltip.tsx';

const SPACE_ID = sampleSpaces[0]!.id;

const inboxEntry: SendableItem = {
  type: 'inbox',
  id: '00000000-0000-4000-8000-000000000101',
  title: 'Buy milk',
  version: 1,
  home: 'inbox',
  folderId: null,
};

const filedTask: SendableItem = {
  type: 'task',
  id: '00000000-0000-4000-8000-000000000102',
  title: 'Finish report',
  version: 2,
  home: 'tasks',
  folderId: null,
  date: '2026-12-31',
};

const folderDoc: SendableItem = {
  type: 'document',
  id: '00000000-0000-4000-8000-000000000103',
  title: 'Design spec',
  version: 3,
  home: 'resources',
  folderId: '00000000-0000-4000-8000-000000000999',
};

const rootDoc: SendableItem = {
  type: 'document',
  id: '00000000-0000-4000-8000-000000000104',
  title: 'Root note',
  version: 1,
  home: 'resources',
  folderId: null,
};

function Harness({
  items,
  canEdit = true,
  collapsed = false,
  onFailed,
}: {
  items: SendableItem[];
  canEdit?: boolean;
  collapsed?: boolean;
  onFailed?: (f: Map<string, string>) => void;
}) {
  const sendTo = useSendTo();
  const [selected, setSelected] = useState<string[]>([]);
  const highlighted = useHighlightedItems();
  const location = useLocation();

  useSendToShortcut({
    canEdit,
    getItems: () =>
      selected.length > 0 ? items.filter((i) => selected.includes(i.id)) : items.slice(0, 1),
    onBatchFailed: onFailed,
  });

  return (
    <div className="flex">
      <Sidebar spaceId={SPACE_ID} spaces={sampleSpaces} collapsed={collapsed} />
      <div>
        <div data-testid="location">{location.pathname + location.search}</div>
        <div data-testid="highlighted">{[...highlighted].join(',')}</div>
        <input aria-label="Filter" />
        <ul>
          {items.map((item) => {
            const dragItems = selected.includes(item.id)
              ? items.filter((i) => selected.includes(i.id))
              : [item];
            return (
              <li
                key={item.id}
                data-testid={`row-${item.id}`}
                draggable={canEdit}
                onDragStart={(e) => sendTo.startDrag(dragItems, e, { onBatchFailed: onFailed })}
                onDragEnd={() => sendTo.endDrag()}
              >
                <input
                  type="checkbox"
                  aria-label={`Select ${item.title}`}
                  checked={selected.includes(item.id)}
                  onChange={(e) =>
                    setSelected((prev) =>
                      e.target.checked ? [...prev, item.id] : prev.filter((x) => x !== item.id),
                    )
                  }
                />
                <span>{item.title}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function renderHarness(
  opts: {
    items?: SendableItem[];
    canEdit?: boolean;
    collapsed?: boolean;
    onFailed?: (f: Map<string, string>) => void;
    initialPath?: string;
  } = {},
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const api = testApi();
  const navSpy = vi.fn();
  setToastNavigator(navSpy);
  const res = render(
    <QueryClientProvider client={qc}>
      <ApiContext.Provider value={api}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[opts.initialPath ?? `/s/${SPACE_ID}/inbox`]}>
            <SendToProvider spaceId={SPACE_ID} canEdit={opts.canEdit ?? true}>
              <Routes>
                <Route path="/settings/:section" element={<SettingsPage />} />
                <Route
                  path="*"
                  element={
                    <Harness
                      items={opts.items ?? [inboxEntry, filedTask, folderDoc, rootDoc]}
                      canEdit={opts.canEdit ?? true}
                      collapsed={opts.collapsed ?? false}
                      onFailed={opts.onFailed}
                    />
                  }
                />
              </Routes>
              <Toaster />
            </SendToProvider>
          </MemoryRouter>
        </TooltipProvider>
      </ApiContext.Provider>
    </QueryClientProvider>,
  );
  return { ...res, navSpy };
}

const USER_ID = '00000000-0000-4000-8000-000000000001';
const ISO = '2026-12-30T12:00:00.000Z';

function mockTask(id: string, title: string, version: number, home: 'inbox' | 'tasks' = 'tasks') {
  return {
    id,
    spaceId: SPACE_ID,
    home,
    folderId: null,
    title,
    description: '',
    status: 'todo' as const,
    dueDate: null,
    assigneeId: null,
    priority: null,
    repeatRule: null,
    repeatStart: null,
    repeatMode: null,
    repeatCount: 0,
    position: 'a0',
    version,
    archivedAt: null,
    archivedBy: null,
    deletedAt: null,
    deletedBy: null,
    createdBy: USER_ID,
    updatedBy: USER_ID,
    createdAt: ISO,
    updatedAt: ISO,
    homeChangedAt: ISO,
  };
}

function mockEvent(
  id: string,
  title: string,
  version: number,
  home: 'inbox' | 'calendar' = 'calendar',
  startDate = '2026-12-30',
) {
  return {
    id,
    spaceId: SPACE_ID,
    home,
    folderId: null,
    title,
    description: '',
    allDay: true,
    timezone: 'UTC',
    startDate,
    endDate: startDate,
    startLocal: null,
    endLocal: null,
    startAt: `${startDate}T00:00:00.000Z`,
    endAt: `${startDate}T23:59:59.000Z`,
    rrule: null,
    exceptions: {},
    location: null,
    position: 'a0',
    version,
    archivedAt: null,
    archivedBy: null,
    deletedAt: null,
    deletedBy: null,
    createdBy: USER_ID,
    updatedBy: USER_ID,
    createdAt: ISO,
    updatedAt: ISO,
    homeChangedAt: ISO,
  };
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  setToastLifetime(null);
  clearToasts();
  clearHighlightedItems();
  setInboxConfirmSuppressed(false);
});

afterEach(() => {
  setToastNavigator(null);
  clearToasts();
  clearHighlightedItems();
  setInboxConfirmSuppressed(false);
});

describe('Sidebar drop targets & labels (SN-01, SN-06)', () => {
  it('shows drop labels on valid targets in expanded sidebar and ignores non-targets', () => {
    renderHarness();
    const row = screen.getByTestId(`row-${inboxEntry.id}`);
    fireEvent.dragStart(row);

    const tasksTarget = screen.getByRole('link', { name: 'Tasks' }).closest('li')!;
    fireEvent.dragOver(tasksTarget);
    expect(tasksTarget).toHaveAttribute('data-drop-active', 'true');
    expect(tasksTarget).toHaveTextContent('Move to Tasks');

    const projectsTarget = screen.getByRole('link', { name: 'Projects' }).closest('li')!;
    fireEvent.dragOver(projectsTarget);
    expect(projectsTarget).toHaveTextContent('Link to a project…');

    const agendaItem = screen.getByRole('link', { name: 'Agenda' }).closest('li')!;
    fireEvent.dragOver(agendaItem);
    expect(agendaItem).not.toHaveAttribute('data-drop-target');
    expect(agendaItem).not.toHaveAttribute('data-drop-active');
    expect(agendaItem).toHaveTextContent('Agenda');
  });

  it('shows drop label pill in 64 px icon rail', () => {
    renderHarness({ collapsed: true });
    const row = screen.getByTestId(`row-${inboxEntry.id}`);
    fireEvent.dragStart(row);

    const calTarget = screen.getByRole('link', { name: 'Calendar' }).closest('li')!;
    fireEvent.dragOver(calTarget);
    expect(screen.getByTestId('drop-label-calendar')).toHaveTextContent('Move to Calendar');
  });

  it('disables drag and S shortcut for viewers', async () => {
    const user = userEvent.setup();
    renderHarness({ canEdit: false });
    const row = screen.getByTestId(`row-${inboxEntry.id}`);
    expect(row).toHaveAttribute('draggable', 'false');
    await user.keyboard('s');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is a silent no-op when dropping an item onto its current home with the same kind', async () => {
    let called = false;
    server.use(
      http.post('http://api.test/api/*', () => {
        called = true;
        return HttpResponse.json({});
      }),
    );
    renderHarness();
    const row = screen.getByTestId(`row-${filedTask.id}`);
    fireEvent.dragStart(row);
    const tasksTarget = screen.getByRole('link', { name: 'Tasks' }).closest('li')!;
    fireEvent.drop(tasksTarget);
    expect(called).toBe(false);
    expect(document.querySelector('[data-toaster] [role="status"]')?.textContent).toBe('');
  });
});

describe('Drop onto Tasks / Calendar / Resources & Undo / Open (SN-01, SN-04)', () => {
  it('changes kind and files an inbox entry dropped onto Tasks, with Undo and Open', async () => {
    const user = userEvent.setup();
    const kindBodies: unknown[] = [];
    const sendBodies: unknown[] = [];
    server.use(
      http.post('http://api.test/api/items/kind-batch', async ({ request }) => {
        const body = (await request.json()) as { items: { id: string; kind: string }[] };
        kindBodies.push(body);
        return HttpResponse.json({
          results: body.items.map((i) => ({
            ok: true,
            item: mockTask(i.id, 'Buy milk', 2, 'inbox'),
            previousKind: 'inbox',
            carried: ['title'],
            warnings: ['description_truncated'],
          })),
        });
      }),
      http.post('http://api.test/api/items/send-batch', async ({ request }) => {
        const body = (await request.json()) as { items: { id: string }[] };
        sendBodies.push(body);
        return HttpResponse.json({
          results: body.items.map((i) => ({
            ok: true,
            item: mockTask(i.id, 'Buy milk', 3, 'tasks'),
          })),
        });
      }),
    );

    const { navSpy } = renderHarness();
    const row = screen.getByTestId(`row-${inboxEntry.id}`);
    fireEvent.dragStart(row);
    fireEvent.drop(screen.getByRole('link', { name: 'Tasks' }).closest('li')!);

    await waitFor(() =>
      expect(screen.getByText(/“Buy milk” is a task now and moved to Tasks/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/Text was shortened to 10 000 characters/)).toBeInTheDocument();
    expect(kindBodies).toHaveLength(1);
    expect(sendBodies).toHaveLength(1);

    // Undo restores previous kind (also verify Open button is present)
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(kindBodies).toHaveLength(2));

    // Drop again and verify Open navigates to the task panel
    fireEvent.dragStart(row);
    fireEvent.drop(screen.getByRole('link', { name: 'Tasks' }).closest('li')!);
    await waitFor(() =>
      expect(screen.getByText(/“Buy milk” is a task now and moved to Tasks/)).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(navSpy).toHaveBeenCalledWith(`/s/${SPACE_ID}/tasks/${inboxEntry.id}`);
  });

  it('moves a document in a folder to the Resources root when dropped onto Resources', async () => {
    const moveBodies: unknown[] = [];
    server.use(
      http.post(`http://api.test/api/documents/${folderDoc.id}/move`, async ({ request }) => {
        moveBodies.push(await request.json());
        return HttpResponse.json({
          id: folderDoc.id,
          version: 4,
          home: 'resources',
          folderId: null,
        });
      }),
    );

    renderHarness();
    fireEvent.dragStart(screen.getByTestId(`row-${folderDoc.id}`));
    fireEvent.drop(screen.getByRole('link', { name: 'Resources' }).closest('li')!);

    await waitFor(() =>
      expect(screen.getByText('Moved “Design spec” to Resources')).toBeInTheDocument(),
    );
    expect(moveBodies).toEqual([{ home: 'resources', folderId: null }]);
  });

  it('handles multi-item drop to Calendar with partial 409 conflict and Open to first event day', async () => {
    const user = userEvent.setup();
    const today = todayLocal();
    const onFailed = vi.fn();
    server.use(
      http.post('http://api.test/api/items/kind-batch', async () =>
        HttpResponse.json({
          results: [
            {
              ok: true,
              item: mockEvent(inboxEntry.id, 'Buy milk', 2, 'inbox', today),
              previousKind: 'inbox',
              carried: ['title'],
              warnings: [],
            },
            { error: 'conflict' },
            {
              ok: true,
              item: mockEvent(folderDoc.id, 'Design spec', 4, 'inbox', today),
              previousKind: 'document',
              carried: ['title'],
              warnings: [],
            },
          ],
        }),
      ),
      http.post('http://api.test/api/items/send-batch', async ({ request }) => {
        const body = (await request.json()) as { items: { id: string }[] };
        return HttpResponse.json({
          results: body.items.map((i) => ({
            ok: true,
            item: mockEvent(i.id, 'Moved', 5, 'calendar', today),
          })),
        });
      }),
    );

    const { navSpy } = renderHarness({ onFailed });
    await user.click(screen.getByLabelText('Select Buy milk'));
    await user.click(screen.getByLabelText('Select Finish report'));
    await user.click(screen.getByLabelText('Select Design spec'));

    fireEvent.dragStart(screen.getByTestId(`row-${inboxEntry.id}`));
    fireEvent.drop(screen.getByRole('link', { name: 'Calendar' }).closest('li')!);

    await waitFor(() =>
      expect(
        screen.getByText(/Moved 2 items to Calendar; 1 couldn’t be moved/),
      ).toBeInTheDocument(),
    );
    expect(onFailed).toHaveBeenCalledTimes(1);
    const failedMap = onFailed.mock.calls[0]![0] as Map<string, string>;
    expect(failedMap.get(filedTask.id)).toContain('edited by someone meanwhile');

    // Open navigates to Calendar on the first moved event's day & highlights only moved items
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(navSpy).toHaveBeenCalledWith(`/s/${SPACE_ID}/calendar?date=${today}`);
    expect(screen.getByTestId('highlighted')).toHaveTextContent(`${inboxEntry.id},${folderDoc.id}`);
  });
});

describe('Drop onto Projects / Areas (SN-02)', () => {
  it('opens multi-select chips picker, links via links/batch, and supports Open and Undo', async () => {
    const user = userEvent.setup();
    const linkPayloads: unknown[] = [];
    server.use(
      http.get(`http://api.test/api/spaces/${SPACE_ID}/projects`, () =>
        HttpResponse.json({
          items: [
            {
              id: '00000000-0000-4000-8000-000000000201',
              spaceId: SPACE_ID,
              title: 'Alpha Project',
              description: '',
              status: 'active',
              deadline: null,
              completedAt: null,
              position: 'a0',
              column: 0,
              activityAt: ISO,
              version: 1,
              archivedAt: null,
              archivedBy: null,
              deletedAt: null,
              deletedBy: null,
              createdBy: USER_ID,
              updatedBy: USER_ID,
              createdAt: ISO,
              updatedAt: ISO,
            },
          ],
          nextCursor: null,
        }),
      ),
      http.post('http://api.test/api/links/batch', async ({ request }) => {
        const body = (await request.json()) as { add?: unknown[]; remove?: unknown[] };
        linkPayloads.push(body);
        if (body.add) {
          return HttpResponse.json({
            results: body.add.map(() => ({
              ok: true,
              link: {
                id: '00000000-0000-4000-8000-000000000301',
                spaceId: SPACE_ID,
                from: { type: 'project', id: '00000000-0000-4000-8000-000000000201' },
                to: { type: 'task', id: filedTask.id },
                position: 'a0',
              },
            })),
          });
        }
        return HttpResponse.json({ results: (body.remove ?? []).map(() => ({ ok: true })) });
      }),
    );

    const { navSpy } = renderHarness();
    fireEvent.dragStart(screen.getByTestId(`row-${filedTask.id}`));
    fireEvent.drop(screen.getByRole('link', { name: 'Projects' }).closest('li')!);

    await waitFor(() => expect(screen.getByText('Alpha Project')).toBeInTheDocument());
    await user.click(screen.getByLabelText('Alpha Project'));
    await user.click(screen.getByRole('button', { name: 'Link' }));

    await waitFor(() =>
      expect(screen.getByText('Linked “Finish report” to “Alpha Project”')).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(linkPayloads).toHaveLength(2));
    expect(linkPayloads[1]).toEqual({ remove: ['00000000-0000-4000-8000-000000000301'] });

    // Link again and verify Open navigates to the project page
    fireEvent.dragStart(screen.getByTestId(`row-${filedTask.id}`));
    fireEvent.drop(screen.getByRole('link', { name: 'Projects' }).closest('li')!);
    await waitFor(() => expect(screen.getByText('Alpha Project')).toBeInTheDocument());
    await user.click(screen.getByLabelText('Alpha Project'));
    await user.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() =>
      expect(screen.getByText('Linked “Finish report” to “Alpha Project”')).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(navSpy).toHaveBeenCalledWith(
      `/s/${SPACE_ID}/projects/00000000-0000-4000-8000-000000000201`,
    );
  });
});

describe('Drop onto Inbox & "Don\'t ask again" + Settings reset (SN-03)', () => {
  it('shows confirmation dialog, remembers "Don\'t ask again", and can be reset in Settings', async () => {
    const user = userEvent.setup();
    const moves: string[] = [];
    server.use(
      http.post(`http://api.test/api/tasks/${filedTask.id}/move`, () => {
        moves.push(filedTask.id);
        return HttpResponse.json({ id: filedTask.id, version: 3, home: 'inbox' });
      }),
      http.get('http://api.test/api/me', () =>
        HttpResponse.json({
          id: '00000000-0000-4000-8000-000000000001',
          email: 'ada@example.com',
          displayName: 'Ada',
          avatarUrl: null,
          preferences: {
            theme: 'light',
            style: 'calm',
            weekStart: 'monday',
            dateFormat: 'dmy',
            timeFormat: '24h',
          },
        }),
      ),
    );

    renderHarness();
    fireEvent.dragStart(screen.getByTestId(`row-${filedTask.id}`));
    fireEvent.drop(screen.getByRole('link', { name: 'Inbox' }).closest('li')!);

    expect(
      await screen.findByText(
        'Move 1 item back to the Inbox? It keeps its type; file it again with Ready.',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByLabelText("Don't ask again"));
    await user.click(screen.getByRole('button', { name: 'Move to Inbox' }));

    await waitFor(() =>
      expect(screen.getByText('Moved “Finish report” to Inbox')).toBeInTheDocument(),
    );
    expect(moves).toHaveLength(1);

    // Second drop acts immediately without dialog
    fireEvent.dragStart(screen.getByTestId(`row-${filedTask.id}`));
    fireEvent.drop(screen.getByRole('link', { name: 'Inbox' }).closest('li')!);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(moves).toHaveLength(2));

    // Reset in Settings
    const settingsView = renderHarness({ initialPath: '/settings/appearance' });
    const resetBtn = await settingsView.findByRole('button', { name: 'Ask again' });
    expect(resetBtn).toBeEnabled();
    await user.click(resetBtn);
    await waitFor(() => expect(resetBtn).toBeDisabled());
  });
});

describe('"Send to…" keyboard shortcut S & offline error (SN-05, SN-06)', () => {
  it('opens Send to… menu on S, ignores S in text inputs, and shows toast on network error', async () => {
    const user = userEvent.setup();
    server.use(http.post('http://api.test/api/items/kind-batch', () => HttpResponse.error()));

    renderHarness();

    // Ignored when typing in an input
    const input = screen.getByLabelText('Filter');
    await user.click(input);
    await user.keyboard('s');
    expect(screen.queryByRole('menu', { name: 'Send to' })).toBeNull();
    input.blur();

    // Pressing S opens the menu
    await user.keyboard('s');
    const menu = await screen.findByRole('menu', { name: 'Send to' });
    expect(menu).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: /Tasks/ }));
    await waitFor(() => expect(screen.getByText(/Offline or network error/)).toBeInTheDocument());
  });
});
