import type { CalendarEvent } from '@organizer/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../App.tsx';
import {
  fakeApi,
  personalSpace,
  sampleMe,
  sampleSpaces,
  seededQueryClient,
} from '../../fixtures.ts';
import { deviceTimeZone } from '../../lib/dates.ts';
import { entityKey } from '../../api/keys.ts';
import { nextHourRange } from '../../lib/time.ts';
import { ProjectPage } from '../../pages/ContainerPage.tsx';
import { API, server, testApi } from '../../test/msw.ts';
import { sampleEvent } from '../../test/event-fixtures.ts';
import { plainProject, project, uuid } from '../../test/para-fixtures.ts';
import {
  EventPanelRoute,
  newEventPath,
  PanelLayout,
  TaskPanelRoute,
} from '../task/PanelLayout.tsx';

const S = personalSpace.id;
const ZONE = deviceTimeZone();

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function eventServer(initial: CalendarEvent, opts: { conflict?: CalendarEvent } = {}) {
  let ev = initial;
  const calls: Call[] = [];
  server.use(
    http.get(`${API}/api/events/:id`, ({ params }) =>
      params.id === ev.id
        ? HttpResponse.json(ev)
        : HttpResponse.json({ error: 'not_found' }, { status: 404 }),
    ),
    http.get(`${API}/api/events/:id/links`, () =>
      HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
    ),
    http.get(`${API}/api/spaces/:id/members`, () =>
      HttpResponse.json({
        members: [
          {
            userId: sampleMe.id,
            name: 'Alex Morgan',
            email: 'a@x.test',
            avatarUrl: null,
            role: 'owner',
          },
          { userId: uuid(77), name: 'Sam Lee', email: 's@x.test', avatarUrl: null, role: 'editor' },
        ],
      }),
    ),
    http.patch(`${API}/api/events/:id`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
      if (opts.conflict) {
        ev = opts.conflict;
        return HttpResponse.json(
          { error: 'conflict', current: opts.conflict, conflictingFields: ['title'] },
          { status: 409 },
        );
      }
      const fields = { ...body };
      delete fields.baseVersion;
      ev = { ...ev, ...fields, version: ev.version + 1 } as CalendarEvent;
      return HttpResponse.json(ev);
    }),
    http.post(`${API}/api/events`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'POST', path: '/api/events', body });
      ev = sampleEvent({
        id: uuid(5900),
        title: body.title as string,
        startLocal: body.startLocal as string,
        endLocal: body.endLocal as string,
      });
      return HttpResponse.json(ev, { status: 201 });
    }),
    http.delete(`${API}/api/events/:id`, ({ request }) => {
      calls.push({ method: 'DELETE', path: new URL(request.url).pathname, body: null });
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/api/events/:id/restore`, ({ request }) => {
      calls.push({ method: 'POST', path: new URL(request.url).pathname, body: null });
      return HttpResponse.json(ev);
    }),
  );
  return { calls };
}

function Screen() {
  return (
    <PanelLayout base={`/s/${S}/calendar`}>
      <p>calendar screen</p>
    </PanelLayout>
  );
}

function renderAt(path: string, spaceId = S) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/calendar',
        element: <Screen />,
        children: [
          { path: 'events/:eventId', element: <EventPanelRoute /> },
          { path: 'tasks/:taskId', element: <TaskPanelRoute /> },
        ],
      },
      {
        path: '/s/:spaceId/projects/:id',
        element: <ProjectPage />,
        children: [{ path: 'events/:eventId', element: <EventPanelRoute /> }],
      },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [path.replace(S, spaceId)] },
  );
  const qc = seededQueryClient();
  render(
    <AppProviders api={api} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  lastClient = qc;
  return router;
}
let lastClient: ReturnType<typeof seededQueryClient> | null = null;

const panel = () => screen.findByRole('complementary', { name: 'Event details' });

afterEach(() => vi.useRealTimers());

describe('EventPanel', () => {
  it('shows the fields in the device zone', async () => {
    eventServer(sampleEvent({ location: 'Main St 4', description: 'See https://x.test/a' }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    expect(await within(p).findByLabelText('Title')).toHaveValue('Dentist');
    expect(within(p).getByLabelText('Start date')).toHaveValue('2030-01-18');
    expect(within(p).getByLabelText('Start time')).toHaveValue('09:00');
    expect(within(p).getByLabelText('End time')).toHaveValue('10:00');
    expect(within(p).getByRole('checkbox', { name: 'All day' })).not.toBeChecked();
    expect(within(p).getByRole('checkbox', { name: 'Multi-day' })).not.toBeChecked();
    expect(within(p).getByLabelText('Location')).toHaveValue('Main St 4');
    expect(within(p).getByRole('link', { name: 'https://x.test/a' })).toBeInTheDocument();
    expect(within(p).getByRole('button', { name: 'Repeat: Does not repeat' })).toBeInTheDocument();
    expect(within(p).getByText(`Times in ${ZONE}`)).toBeInTheDocument();
  });

  it('autosaves each field on its own with the base version', async () => {
    const { calls } = eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const title = await within(p).findByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Dentist visit{Enter}');
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}`,
        body: { baseVersion: 3, title: 'Dentist visit' },
      }),
    );
    // a new start time keeps the one-hour duration
    fireEvent.change(within(p).getByLabelText('Start time'), { target: { value: '11:30' } });
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({
        baseVersion: 4,
        startLocal: '2030-01-18T11:30',
        endLocal: '2030-01-18T12:30',
      }),
    );
    const location = within(p).getByLabelText('Location');
    await userEvent.type(location, 'Clinic{Enter}');
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual(expect.objectContaining({ location: 'Clinic' })),
    );
    await userEvent.click(within(p).getByRole('checkbox', { name: 'All day' }));
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual(
        expect.objectContaining({ allDay: true, startDate: '2030-01-18', endDate: '2030-01-18' }),
      ),
    );
  });

  it('a repeating event moved to another start day rewrites the rule in the same body', async () => {
    const { calls } = eventServer(sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR' }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    fireEvent.change(await within(p).findByLabelText('Start date'), {
      target: { value: '2030-01-21' },
    });
    await waitFor(() =>
      expect(calls[0]?.body).toEqual(
        expect.objectContaining({
          startLocal: '2030-01-21T09:00',
          rrule: 'FREQ=WEEKLY;BYDAY=MO',
        }),
      ),
    );
  });

  it('a start day the rule cannot follow is refused with the toast', async () => {
    const { calls } = eventServer(sampleEvent({ rrule: 'FREQ=MONTHLY;BYDAY=3FR' }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    fireEvent.change(await within(p).findByLabelText('Start date'), {
      target: { value: '2030-01-31' },
    });
    expect(
      await screen.findByText('Couldn’t move: the repeat rule can’t follow this day'),
    ).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('All day keeps focus on its checkbox (the time fields are not remounted)', async () => {
    const { calls } = eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const box = await within(p).findByRole('checkbox', { name: 'All day' });
    await userEvent.click(box);
    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() => expect(within(p).getByRole('checkbox', { name: 'All day' })).toBeChecked());
    expect(within(p).getByRole('checkbox', { name: 'All day' })).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  it('an end before the start is not saved', async () => {
    const { calls } = eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    fireEvent.change(await within(p).findByLabelText('End time'), { target: { value: '08:00' } });
    expect(await within(p).findByText('The end is before the start.')).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('repeat: the editor with event semantics saves the rule', async () => {
    const { calls } = eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    await userEvent.click(
      await within(p).findByRole('button', { name: 'Repeat: Does not repeat' }),
    );
    await userEvent.click(within(p).getByRole('radio', { name: 'Weekly' }));
    expect(within(p).queryByRole('radio', { name: 'Ask me' })).toBeNull();
    await userEvent.click(within(p).getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({ baseVersion: 3, rrule: 'FREQ=WEEKLY;BYDAY=FR' }),
    );
  });

  it('409: the fresh value and "Updated by <name>"', async () => {
    eventServer(sampleEvent(), {
      conflict: sampleEvent({ title: 'Changed', version: 4, updatedBy: uuid(77) }),
    });
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const title = await within(p).findByLabelText('Title');
    await userEvent.type(title, ' x{Enter}');
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    await waitFor(() => expect(within(p).getByLabelText('Title')).toHaveValue('Changed'));
  });

  it('a live update does not overwrite a focused time field', async () => {
    let ev = sampleEvent();
    eventServer(ev);
    server.use(http.get(`${API}/api/events/${uuid(5001)}`, () => HttpResponse.json(ev)));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const start = await within(p).findByLabelText('Start time');
    start.focus();
    ev = sampleEvent({ version: 4, startLocal: '2030-01-18T13:00', endLocal: '2030-01-18T14:00' });
    await lastClient!.invalidateQueries({ queryKey: entityKey('event', uuid(5001)) });
    await waitFor(() =>
      expect(lastClient!.getQueryData(entityKey('event', uuid(5001)))).toEqual(ev),
    );
    expect(within(p).getByLabelText('Start time')).toHaveValue('09:00');
    // the time group keeps what was shown at focus
    expect(within(p).getByLabelText('End time')).toHaveValue('10:00');
    within(p).getByLabelText('Title').focus();
    await waitFor(() => expect(within(p).getByLabelText('Start time')).toHaveValue('13:00'));
  });

  it('Archive 409: the fresh event and "Updated by <name>"', async () => {
    eventServer(sampleEvent());
    const fresh = sampleEvent({ title: 'Changed', version: 4, updatedBy: uuid(77) });
    let archived = false;
    server.use(
      http.get(`${API}/api/events/${uuid(5001)}`, () =>
        HttpResponse.json(archived ? fresh : sampleEvent()),
      ),
      http.post(`${API}/api/events/:id/archive`, () => {
        archived = true;
        return HttpResponse.json(
          { error: 'conflict', current: fresh, conflictingFields: ['title'] },
          { status: 409 },
        );
      }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    await waitFor(() => expect(within(p).getByLabelText('Title')).toHaveValue('Changed'));
  });

  it('Delete moves it to the Trash with Undo', async () => {
    const { calls } = eventServer(sampleEvent());
    const router = renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar`));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        `DELETE /api/events/${uuid(5001)}`,
        `POST /api/events/${uuid(5001)}/restore`,
      ]),
    );
  });

  it('not found: the ON-05 text', async () => {
    eventServer(sampleEvent());
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({ items: [{ id: uuid(5999), status: 'no_access' }] }),
      ),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5999)}`);
    expect(await screen.findByText('You don’t have access to this item')).toBeInTheDocument();
  });

  it('viewer: read only', async () => {
    const viewer = sampleSpaces[2]!.id;
    eventServer(sampleEvent({ spaceId: viewer }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`, viewer);
    const p = await panel();
    expect(
      await within(p).findByText('Viewers can’t make changes in this space.'),
    ).toBeInTheDocument();
    expect(within(p).getByLabelText('Start time')).toBeDisabled();
    expect(within(p).queryByRole('button', { name: /^Repeat:/ })).toBeNull();
  });

  it('new event: the next full hour, one hour long; created on the first title', async () => {
    const { calls } = eventServer(sampleEvent());
    const router = renderAt(`/s/${S}/calendar/events/new`);
    const p = await panel();
    const { start, end } = nextHourRange();
    expect(within(p).getByLabelText('Start time')).toHaveValue(start.slice(11));
    expect(within(p).getByLabelText('End time')).toHaveValue(end.slice(11));
    await userEvent.type(within(p).getByLabelText('Title'), 'Standup{Enter}');
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'POST',
        path: '/api/events',
        body: { spaceId: S, title: 'Standup', timezone: ZONE, startLocal: start, endLocal: end },
      }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5900)}`),
    );
  });

  it('project page: Add event opens the panel; the new event is linked to the project', async () => {
    const p = plainProject(project(1));
    server.use(
      http.get(`${API}/api/projects/${p.id}`, () => HttpResponse.json(p)),
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({ areas: [], items: [], hiddenArchivedCount: 0 }),
      ),
    );
    const { calls } = eventServer(sampleEvent());
    const router = renderAt(`/s/${S}/projects/${p.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Add event' }));
    expect(router.state.location.pathname).toBe(`/s/${S}/projects/${p.id}/events/new`);
    await userEvent.type(within(await panel()).getByLabelText('Title'), 'Kickoff{Enter}');
    await waitFor(() =>
      expect(calls[0]?.body).toEqual(
        expect.objectContaining({ title: 'Kickoff', linkTo: [{ type: 'project', id: p.id }] }),
      ),
    );
  });

  it('where Add → Event opens', () => {
    expect(newEventPath(`/s/${S}/agenda`, S)).toBe(`/s/${S}/agenda/events/new`);
    expect(newEventPath(`/s/${S}/calendar/events/x`, S)).toBe(`/s/${S}/calendar/events/new`);
    expect(newEventPath(`/s/${S}/projects/p1/tasks/t`, S)).toBe(`/s/${S}/projects/p1/events/new`);
    expect(newEventPath(`/s/${S}/tasks`, S)).toBe(`/s/${S}/calendar/events/new`);
  });
});
