import { type Calendar } from '@organizer/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { API, server, testApi } from '../test/msw.ts';
import { Sidebar } from './Sidebar.tsx';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const CAL_ID = '00000000-0000-4000-8000-000000000010';

const USER_ID = '00000000-0000-4000-8000-000000000099';

const sampleCalendar: Calendar = {
  id: CAL_ID,
  spaceId: SPACE_ID,
  name: 'Personal',
  color: 'cobalt',
  timezone: 'UTC',
  isDefault: true,
  position: 'a0',
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: USER_ID,
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: USER_ID,
  deletedAt: null,
  deletedBy: null,
  isVisible: true,
  colorOverride: null,
};

describe('Sidebar', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders two primary sections (Work and Calendar) plus utility links', () => {
    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/inbox`]}>
        <AppProviders>
          <Sidebar
            spaceId={SPACE_ID}
            user={{ name: 'Ada Lovelace', email: 'ada@example.com', avatarUrl: null }}
          />
        </AppProviders>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Work' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Calendar' })).toBeInTheDocument();

    // Work / PARA links
    for (const label of ['Inbox', 'Projects', 'Areas', 'Resources', 'Tasks', 'Task Logs']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }

    // Calendar links
    for (const label of ['Agenda', 'Calendar']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }

    // Utilities & user settings
    for (const label of ['Activity', 'Archive', 'Trash', 'Space Settings']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: /Ada Lovelace/i })).toHaveAttribute(
      'href',
      '/settings/profile',
    );
  });

  it('loads calendars via API and toggles per-user visibility via PATCH /api/calendars/:id/settings', async () => {
    const user = userEvent.setup();
    const patchSpy = vi.fn();
    server.use(
      http.get(`${API}/api/spaces/${SPACE_ID}/calendars`, () =>
        HttpResponse.json({ calendars: [sampleCalendar] }),
      ),
      http.patch(`${API}/api/calendars/${CAL_ID}/settings`, async ({ request }) => {
        const body = await request.json();
        patchSpy(body);
        return HttpResponse.json({
          calendarId: CAL_ID,
          userId: USER_ID,
          isVisible: false,
          colorOverride: null,
        });
      }),
    );

    const api = testApi();
    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/calendar`]}>
        <AppProviders api={api}>
          <Sidebar spaceId={SPACE_ID} />
        </AppProviders>
      </MemoryRouter>,
    );

    const calCheckbox = await screen.findByRole('checkbox', { name: 'Personal' });
    expect(calCheckbox).toBeChecked();

    await user.click(calCheckbox);
    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith({ isVisible: false });
    });

    // Built-in Tasks layer toggle
    const tasksCheckbox = screen.getByRole('checkbox', { name: 'Tasks' });
    expect(tasksCheckbox).toBeChecked();
    await user.click(tasksCheckbox);
    expect(tasksCheckbox).not.toBeChecked();
  });

  it('opens the + New menu and triggers Search', async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const onNewTask = vi.fn();

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/inbox`]}>
        <AppProviders>
          <Sidebar spaceId={SPACE_ID} onSearch={onSearch} onNewTask={onNewTask} />
        </AppProviders>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /Search/i }));
    expect(onSearch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'New' }));
    await user.click(await screen.findByRole('menuitem', { name: /Task/i }));
    expect(onNewTask).toHaveBeenCalledTimes(1);
  });
});
