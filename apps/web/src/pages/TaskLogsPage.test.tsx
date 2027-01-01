import type { ApiClient, Task, TaskLogEntry } from '@organizer/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { setDateTimeFormat } from '../lib/dates.ts';
import { TaskLogsPage } from './TaskLogsPage.tsx';

const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const LOG_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';

const sampleTask: Task = {
  id: TASK_ID,
  spaceId: SPACE_ID,
  title: 'Write Stage 8 UI',
  description: '',
  status: 'in_progress',
  done: false,
  completedAt: null,
  completedBy: null,
  dueDate: null,
  assigneeId: null,
  priority: 0,
  position: 'a0',
  repeatRule: null,
  repeatMode: 'by_schedule',
  repeatStart: null,
  completionsCount: 0,
  lastCompletedAt: null,
  home: 'tasks',
  folderId: null,
  version: 1,
  archivedAt: null,
  archivedBy: null,
  createdBy: USER_ID,
  createdAt: '2027-01-01T08:00:00.000Z',
  updatedBy: USER_ID,
  updatedAt: '2027-01-01T08:00:00.000Z',
};

const sampleLog: TaskLogEntry = {
  id: LOG_ID,
  spaceId: SPACE_ID,
  taskId: TASK_ID,
  kind: 'time',
  userId: USER_ID,
  occurredAt: '2027-01-01T09:00:00.000Z',
  source: 'event',
  startedAt: '2027-01-01T09:00:00.000Z',
  endedAt: '2027-01-01T10:30:00.000Z',
  durationSeconds: 5400,
  eventId: EVENT_ID,
  completionId: null,
  fromStatus: null,
  toStatus: null,
  dueDate: null,
  nextDueDate: null,
  taskVersion: null,
  voidedAt: null,
  voidedBy: null,
  note: 'Implemented timer',
  createdAt: '2027-01-01T10:30:00.000Z',
  updatedAt: '2027-01-01T10:30:00.000Z',
};

function makeApi(entries: TaskLogEntry[]) {
  const state = [...entries];
  const request = vi.fn(async (method: string, path: string, opts?: { body?: unknown }) => {
    if (method === 'GET' && path === '/api/spaces') {
      return { spaces: [{ id: SPACE_ID, name: 'Personal', role: 'owner', kind: 'personal' }] };
    }
    if (method === 'GET' && path === `/api/tasks/${TASK_ID}`) {
      return sampleTask;
    }
    if (method === 'GET' && path === `/api/tasks/${TASK_ID}/log`) {
      const totalSeconds = state
        .filter((e) => e.kind === 'time')
        .reduce((sum, l) => sum + (l.durationSeconds ?? 0), 0);
      const unlinkedSeconds = state
        .filter((e) => e.kind === 'time' && e.completionId === null)
        .reduce((sum, l) => sum + (l.durationSeconds ?? 0), 0);
      const completions = state.filter(
        (e) => e.kind === 'completion' && e.voidedAt === null,
      ).length;
      return {
        entries: [...state],
        nextCursor: null,
        stats: {
          completions,
          lastCompletedAt: null,
          totalSeconds,
          unlinkedSeconds,
        },
      };
    }
    if (method === 'POST' && path === `/api/tasks/${TASK_ID}/log/time`) {
      const body = opts?.body as {
        startedAt: string;
        endedAt: string;
        note?: string;
      };
      const dur = Math.max(
        1,
        Math.round((Date.parse(body.endedAt) - Date.parse(body.startedAt)) / 1000),
      );
      const created: TaskLogEntry = {
        ...sampleLog,
        id: '66666666-6666-4666-8666-666666666666',
        source: 'manual',
        occurredAt: body.startedAt,
        startedAt: body.startedAt,
        endedAt: body.endedAt,
        durationSeconds: dur,
        eventId: null,
        note: body.note ?? '',
      };
      state.unshift(created);
      return { entry: created };
    }
    if (method === 'DELETE' && path.startsWith('/api/task-log/')) {
      const id = path.split('/').pop();
      const idx = state.findIndex((l) => l.id === id);
      if (idx >= 0) state.splice(idx, 1);
      return undefined;
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  return {
    request,
    getSpaces: vi.fn(async () => [
      { id: SPACE_ID, name: 'Personal', role: 'owner', isPersonal: true },
    ]),
  } as unknown as ApiClient;
}

function renderPage(api: ApiClient) {
  const router = createMemoryRouter(
    [{ path: '/s/:spaceId/tasks/:taskId/logs', element: <TaskLogsPage /> }],
    { initialEntries: [`/s/${SPACE_ID}/tasks/${TASK_ID}/logs`] },
  );
  return render(
    <AppProviders api={api}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

describe('TaskLogsPage', () => {
  it('renders task title, total logged time, journal entries, and allows deleting a time entry', async () => {
    const user = userEvent.setup();
    const api = makeApi([sampleLog]);
    renderPage(api);

    expect(await screen.findByText(/Task journal · Write Stage 8 UI/)).toBeInTheDocument();
    expect(screen.getAllByText('1h 30m').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Implemented timer')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Calendar event/ })).toHaveAttribute(
      'href',
      `/s/${SPACE_ID}/calendar/events/${EVENT_ID}`,
    );

    await user.click(await screen.findByRole('button', { name: 'Delete time entry' }));
    await waitFor(() => {
      expect(screen.getByText(/No journal entries recorded/)).toBeInTheDocument();
    });
  });

  it('opens Add time dialog and creates a new time entry', async () => {
    const user = userEvent.setup();
    const api = makeApi([]);
    renderPage(api);

    expect(await screen.findByText(/No journal entries recorded/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /Add time/ }));

    expect(await screen.findByRole('dialog', { name: 'Log time' })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Note/), 'Deep work session');
    await user.click(screen.getByRole('button', { name: 'Save log' }));

    expect(await screen.findByText('Deep work session')).toBeInTheDocument();
  });

  afterEach(() => {
    setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' });
  });

  it('respects ISO + 24h, MDY + 12h, and DMY + 24h preferences', async () => {
    const localLog: TaskLogEntry = {
      ...sampleLog,
      occurredAt: new Date(2027, 0, 1, 18, 32).toISOString(),
      startedAt: new Date(2027, 0, 1, 18, 32).toISOString(),
      endedAt: new Date(2027, 0, 1, 18, 33).toISOString(),
      durationSeconds: 60,
    };

    setDateTimeFormat({ dateFormat: 'iso', timeFormat: '24h' });
    const api = makeApi([localLog]);
    const { unmount } = renderPage(api);
    expect(await screen.findByText(/2027-01-01 · 18:32 – 18:33/)).toBeInTheDocument();
    unmount();

    setDateTimeFormat({ dateFormat: 'mdy', timeFormat: '12h' });
    const { unmount: unmount2 } = renderPage(makeApi([localLog]));
    expect(await screen.findByText(/Jan\s+1,\s+2027 · 6:32\s+PM – 6:33\s+PM/)).toBeInTheDocument();
    unmount2();

    setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' });
    renderPage(makeApi([localLog]));
    expect(await screen.findByText(/1\s+Jan\s+2027 · 18:32 – 18:33/)).toBeInTheDocument();
  });
});
