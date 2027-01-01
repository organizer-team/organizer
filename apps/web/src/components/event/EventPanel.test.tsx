import type { CalendarEvent } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { fullTask, plainProject, project, taskEntry, uuid } from '../../test/para-fixtures.ts';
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

function eventServer(
  initial: CalendarEvent,
  opts: { conflict?: CalendarEvent; concurrent?: number } = {},
) {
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
    http.get(`${API}/api/events/:id/time-log`, () => HttpResponse.json({ log: null })),
    http.get(`${API}/api/spaces/:id/tasks`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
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
    http.patch(`${API}/api/events/:id/occurrences/:key`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
      // `concurrent`: versions someone else added since the panel loaded (merged by the server)
      ev = { ...ev, version: ev.version + (opts.concurrent ?? 0) + 1 };
      return HttpResponse.json({ event: ev });
    }),
    http.delete(`${API}/api/events/:id/occurrences/:key`, ({ request }) => {
      const u = new URL(request.url);
      calls.push({ method: 'DELETE', path: `${u.pathname}${u.search}`, body: null });
      const scope = u.searchParams.get('scope');
      ev = { ...ev, version: ev.version + (opts.concurrent ?? 0) + 1 };
      return HttpResponse.json({ event: scope === 'all' ? null : ev });
    }),
    http.post(`${API}/api/events/:id/revisions/:version/restore`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'POST', path: new URL(request.url).pathname, body });
      ev = { ...ev, version: ev.version + 1 };
      return HttpResponse.json(ev);
    }),
  );
  /** Someone else (Sam Lee) changes the event on the server. */
  const touch = () => {
    ev = { ...ev, version: ev.version + 1, updatedBy: uuid(77) };
  };
  return { calls, touch };
}

function Screen() {
  return (
    <PanelLayout base={`/s/${S}/calendar`}>
      <p>calendar screen</p>
    </PanelLayout>
  );
}

function InboxScreen() {
  return (
    <PanelLayout base={`/s/${S}/inbox`} home="inbox">
      <p>inbox screen</p>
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
      {
        path: '/s/:spaceId/inbox',
        element: <InboxScreen />,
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

const panel = () => screen.findByRole('dialog', { name: 'Event details' });

afterEach(() => vi.useRealTimers());

describe('EventPanel', () => {
  it('a date and a time share a row: the date takes the rest, the time its natural width', async () => {
    eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const field = await within(p).findByLabelText('Start date');
    // the date picker's outer element is the row's flex item
    const date = field.closest<HTMLElement>('[data-date-picker]')!;
    const time = within(p).getByLabelText('Start time');
    expect(date.parentElement).toBe(time.parentElement);
    expect(date.parentElement).toHaveClass('flex', 'flex-wrap');
    expect(date).toHaveClass('flex-[1_1_9rem]', 'min-w-0');
    expect(time).toHaveClass('w-[6.75rem]', 'flex-none');
    expect(time).not.toHaveClass('w-full');
    // below 600 px the labels go above (FieldRow)
    expect(date.closest('[data-field-row]')).toHaveClass('max-[600px]:grid-cols-1');
    expect(date.closest('[data-panel-fields]')).not.toBeNull();
  });

  it('shows the fields in the device zone', async () => {
    eventServer(sampleEvent({ location: 'Main St 4', description: 'See https://x.test/a' }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    expect(await within(p).findByLabelText('Title')).toHaveValue('Dentist');
    expect(within(p).getByLabelText('Start date')).toHaveAttribute('data-value', '2030-01-18');
    expect(within(p).getByLabelText('Start time')).toHaveValue('09:00');
    expect(within(p).getByLabelText('End time')).toHaveValue('10:00');
    expect(within(p).getByRole('checkbox', { name: 'All day' })).not.toBeChecked();
    expect(within(p).getByRole('checkbox', { name: 'Same day' })).toBeChecked();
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
    const start = await within(p).findByLabelText('Start date');
    fireEvent.change(start, { target: { value: '2030-01-21' } });
    fireEvent.blur(start);
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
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
    const start = await within(p).findByLabelText('Start date');
    fireEvent.change(start, { target: { value: '2030-01-31' } });
    fireEvent.blur(start);
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
    expect(
      await screen.findByText('Couldn’t move: the repeat rule can’t follow this day'),
    ).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  describe('recurring events ask the scope', () => {
    const weekly = () => sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR' });
    const KEY = '2030-01-25T09:00';
    const occPath = (key: string) =>
      `/api/events/${uuid(5001)}/occurrences/${encodeURIComponent(key)}`;
    const openOccurrence = async (key = KEY) => {
      const router = renderAt(`/s/${S}/calendar`);
      await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, {
        state: { panel: true, occurrence: key },
      });
      return panel();
    };

    it('shows the occurrence it was opened from', async () => {
      eventServer(weekly());
      const p = await openOccurrence();
      expect(await within(p).findByLabelText('Start date')).toHaveAttribute(
        'data-value',
        '2030-01-25',
      );
    });

    it('title on blur: "Only this event" patches that occurrence; Undo restores the version', async () => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      const title = await within(p).findByLabelText('Title');
      await userEvent.clear(title);
      await userEvent.type(title, 'Moved dentist');
      expect(screen.queryByRole('dialog', { name: /repeating event/ })).toBeNull();
      await userEvent.tab();
      const dialog = await screen.findByRole('dialog', { name: 'Change a repeating event' });
      expect(
        within(dialog)
          .getAllByRole('button')
          .filter((b) => !b.hasAttribute('data-sheet-handle'))
          .map((b) => b.textContent),
      ).toEqual(['Only this event', 'This and following', 'All events', 'Cancel']);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Only this event' }));
      await waitFor(() =>
        expect(calls[0]).toEqual({
          method: 'PATCH',
          path: occPath(KEY),
          body: { baseVersion: 3, scope: 'this', title: 'Moved dentist' },
        }),
      );
      await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() =>
        expect(calls[1]).toEqual({
          method: 'POST',
          path: `/api/events/${uuid(5001)}/revisions/3/restore`,
          body: { baseVersion: 4 },
        }),
      );
    });

    it("Undo restores the version before the server's change, not the cached one", async () => {
      const { calls } = eventServer(weekly(), { concurrent: 2 });
      const p = await openOccurrence();
      await userEvent.type(await within(p).findByLabelText('Title'), '!{Enter}');
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      // cached 3, the server was at 5 and wrote 6: restore 5
      await waitFor(() =>
        expect(calls[1]).toEqual({
          method: 'POST',
          path: `/api/events/${uuid(5001)}/revisions/5/restore`,
          body: { baseVersion: 6 },
        }),
      );
    });

    it('Delete "Only this event" with a newer server version: Undo restores the one before', async () => {
      const { calls } = eventServer(weekly(), { concurrent: 2 });
      const p = await openOccurrence();
      await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() =>
        expect(calls[1]?.path).toBe(`/api/events/${uuid(5001)}/revisions/5/restore`),
      );
    });

    it('Undo after someone else changed the event: nothing restored, "Changed by <name> since"', async () => {
      const { calls, touch } = eventServer(weekly());
      const p = await openOccurrence();
      await userEvent.type(await within(p).findByLabelText('Title'), '!{Enter}');
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      const undo = await screen.findByRole('button', { name: 'Undo' });
      touch();
      await userEvent.click(undo);
      expect(await screen.findByText('Changed by Sam Lee since — can’t undo')).toBeVisible();
      expect(calls.some((c) => c.path.includes('/revisions/'))).toBe(false);
    });

    it('Undo of a cancelled occurrence after someone else changed it: no restore', async () => {
      const { calls, touch } = eventServer(weekly());
      const p = await openOccurrence();
      await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      const undo = await screen.findByRole('button', { name: 'Undo' });
      touch();
      await userEvent.click(undo);
      expect(await screen.findByText('Changed by Sam Lee since — can’t undo')).toBeVisible();
      expect(calls.some((c) => c.path.includes('/revisions/'))).toBe(false);
    });

    it('Delete "This and following" on the first occurrence trashes: Undo restores it', async () => {
      const { calls } = eventServer(weekly());
      server.use(
        http.delete(`${API}/api/events/:id/occurrences/:key`, ({ request }) => {
          const u = new URL(request.url);
          calls.push({ method: 'DELETE', path: `${u.pathname}${u.search}`, body: null });
          return HttpResponse.json({ event: null });
        }),
      );
      const p = await openOccurrence('2030-01-18T09:00');
      await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      await userEvent.click(await screen.findByRole('button', { name: 'This and following' }));
      expect(await screen.findByText('Event moved to Trash')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(calls[1]?.path).toBe(`/api/events/${uuid(5001)}/restore`));
    });

    it('title on Enter: "This and following" splits, no Undo', async () => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      const title = await within(p).findByLabelText('Title');
      await userEvent.clear(title);
      await userEvent.type(title, 'New{Enter}');
      await userEvent.click(await screen.findByRole('button', { name: 'This and following' }));
      await waitFor(() =>
        expect(calls[0]?.body).toEqual({ baseVersion: 3, scope: 'following', title: 'New' }),
      );
      expect(await screen.findByText('Event changed')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('a time change with "All events" shifts the series by the difference', async () => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      const start = await within(p).findByLabelText('Start time');
      fireEvent.change(start, { target: { value: '11:00' } });
      fireEvent.blur(start);
      await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
      await waitFor(() =>
        expect(calls[0]).toEqual({
          method: 'PATCH',
          path: occPath(KEY),
          body: {
            baseVersion: 3,
            scope: 'all',
            startLocal: '2030-01-18T11:00',
            endLocal: '2030-01-18T12:00',
          },
        }),
      );
    });

    it('Cancel saves nothing and preserves the pending edits', async () => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      const start = await within(p).findByLabelText('Start time');
      fireEvent.change(start, { target: { value: '11:00' } });
      fireEvent.blur(start);
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(within(p).getByLabelText('Start time')).toHaveValue('11:00'));
      expect(calls).toEqual([]);
    });

    it('location cannot differ per event: only the two series scopes', async () => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      await userEvent.type(await within(p).findByLabelText('Location'), 'Clinic{Enter}');
      const dialog = await screen.findByRole('dialog', { name: /repeating event/ });
      expect(within(dialog).queryByRole('button', { name: 'Only this event' })).toBeNull();
      await userEvent.click(within(dialog).getByRole('button', { name: 'All events' }));
      await waitFor(() =>
        expect(calls[0]?.body).toEqual({ baseVersion: 3, scope: 'all', location: 'Clinic' }),
      );
    });

    it('the description is saved on blur only, after the question', async () => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      const box = await within(p).findByLabelText('Description');
      await userEvent.type(box, 'Bring card');
      await new Promise((r) => setTimeout(r, 1200));
      expect(screen.queryByRole('dialog', { name: /repeating event/ })).toBeNull();
      await userEvent.tab();
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      await waitFor(() =>
        expect(calls[0]?.body).toEqual({
          baseVersion: 3,
          scope: 'this',
          description: 'Bring card',
        }),
      );
    });

    it.each([
      ['Only this event', 'this', 'Event deleted', true],
      ['This and following', 'following', 'Events deleted', false],
      ['All events', 'all', 'Event moved to Trash', true],
    ] as const)('Delete asks: %s', async (label, scope, toast, undo) => {
      const { calls } = eventServer(weekly());
      const p = await openOccurrence();
      await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete a repeating event' });
      await userEvent.click(within(dialog).getByRole('button', { name: label }));
      await waitFor(() =>
        expect(calls[0]).toEqual({
          method: 'DELETE',
          path: `${occPath(KEY)}?scope=${scope}&baseVersion=3`,
          body: null,
        }),
      );
      expect(await screen.findByText(toast)).toBeInTheDocument();
      if (!undo) {
        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
        return;
      }
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(calls.length).toBe(2));
      expect(calls[1]!.path).toBe(
        scope === 'all'
          ? `/api/events/${uuid(5001)}/restore`
          : `/api/events/${uuid(5001)}/revisions/3/restore`,
      );
    });

    it('a direct link (no occurrence) uses the first occurrence', async () => {
      const { calls } = eventServer(weekly());
      renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
      const p = await panel();
      const title = await within(p).findByLabelText('Title');
      await userEvent.type(title, '!{Enter}');
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      await waitFor(() => expect(calls[0]?.path).toBe(occPath('2030-01-18T09:00')));
    });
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
    await userEvent.click(within(p).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({ baseVersion: 3, rrule: 'FREQ=WEEKLY;BYDAY=FR' }),
    );
  });

  it('409: the typed title stays with "Not saved"; Use theirs shows the fresh value', async () => {
    eventServer(sampleEvent(), {
      conflict: sampleEvent({ title: 'Changed', version: 4, updatedBy: uuid(77) }),
    });
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const title = await within(p).findByLabelText('Title');
    const typed = `${(title as HTMLTextAreaElement).value} x`;
    await userEvent.type(title, ' x{Enter}');
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    expect(await within(p).findByText('Not saved —')).toBeInTheDocument();
    expect(within(p).getByLabelText('Title')).toHaveValue(typed);
    await userEvent.click(within(p).getByRole('button', { name: 'Use theirs for the title' }));
    await waitFor(() => expect(within(p).getByLabelText('Title')).toHaveValue('Changed'));
  });

  it('a failed location save keeps the text; a plain focus and blur sends nothing', async () => {
    eventServer(sampleEvent());
    let patches = 0;
    server.use(
      http.patch(`${API}/api/events/:id`, () => {
        patches += 1;
        return HttpResponse.json({ error: 'internal_error' }, { status: 500 });
      }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const loc = await within(p).findByLabelText('Location');
    await userEvent.clear(loc);
    await userEvent.type(loc, 'Room 4{Enter}');
    expect(await within(p).findByText('Not saved —')).toBeInTheDocument();
    expect(loc).toHaveValue('Room 4');
    expect(patches).toBe(1);
    await userEvent.click(loc);
    await userEvent.tab();
    expect(patches).toBe(1);
    expect(within(p).getByText('Not saved —')).toBeInTheDocument();
    expect(loc).toHaveValue('Room 4');
  });

  it('closing while "Not saved" is shown asks "Discard unsaved text?"; Cancel keeps it open', async () => {
    eventServer(sampleEvent());
    server.use(
      http.patch(`${API}/api/events/:id`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    const router = renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const loc = await within(p).findByLabelText('Location');
    await userEvent.clear(loc);
    await userEvent.type(loc, 'Room 4{Enter}');
    expect(await within(p).findByText('Not saved —')).toBeInTheDocument();
    await userEvent.click(within(p).getByRole('button', { name: 'Close event' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard unsaved text?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Discard unsaved text?' })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`);
    expect(loc).toHaveValue('Room 4');
    await userEvent.click(within(p).getByRole('button', { name: 'Close event' }));
    const again = await screen.findByRole('dialog', { name: 'Discard unsaved text?' });
    await userEvent.click(within(again).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar`));
  });

  it('a failed description save keeps the typed text with Not saved — Retry', async () => {
    eventServer(sampleEvent());
    let fail = true;
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${API}/api/events/:id`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        if (fail) return HttpResponse.json({ error: 'internal_error' }, { status: 500 });
        return HttpResponse.json(
          sampleEvent({ description: body.description as string, version: 4 }),
        );
      }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const edit = within(p).queryByRole('button', { name: 'Edit description' });
    if (edit) await userEvent.click(edit);
    const box = await within(p).findByLabelText('Description');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'Bring snacks' } });
    fireEvent.blur(box);
    expect(await within(p).findByText('Not saved —')).toBeInTheDocument();
    expect(within(p).getByTestId('task-description')).toHaveTextContent('Bring snacks');
    fail = false;
    await userEvent.click(within(p).getByRole('button', { name: 'Retry saving the description' }));
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ description: 'Bring snacks' }));
    await waitFor(() => expect(within(p).queryByText('Not saved —')).toBeNull());
    expect(within(p).getByTestId('task-description')).toHaveTextContent('Bring snacks');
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

  it('new event with a title from the Inbox capture: shown, Enter creates it', async () => {
    const { calls } = eventServer(sampleEvent());
    const router = renderAt(`/s/${S}/calendar`);
    await screen.findByText('calendar screen');
    await act(() =>
      router.navigate(`/s/${S}/calendar/events/new`, { state: { panel: true, title: 'Dentist' } }),
    );
    const p = await panel();
    const title = within(p).getByLabelText('Title');
    await waitFor(() => expect(title).toHaveValue('Dentist'));
    await userEvent.type(title, '{Enter}');
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        method: 'POST',
        path: '/api/events',
        body: { title: 'Dentist' },
      }),
    );
  });

  it('new event from the Inbox: created in the Inbox (home inbox, ADR-037)', async () => {
    const { calls } = eventServer(sampleEvent());
    const router = renderAt(`/s/${S}/inbox`);
    await screen.findByText('inbox screen');
    await act(() =>
      router.navigate(`/s/${S}/inbox/events/new`, { state: { panel: true, title: 'Dentist' } }),
    );
    const title = within(await panel()).getByLabelText('Title');
    await waitFor(() => expect(title).toHaveValue('Dentist'));
    await userEvent.type(title, '{Enter}');
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/events',
        body: { title: 'Dentist', home: 'inbox' },
      }),
    );
  });

  /** Opens the new-event panel the way the Inbox capture does, with a carried title. */
  async function openCaptured(router: ReturnType<typeof renderAt>, title: string) {
    await screen.findByText('calendar screen');
    await act(() =>
      router.navigate(`/s/${S}/calendar/events/new`, { state: { panel: true, title } }),
    );
    const p = await panel();
    await waitFor(() => expect(within(p).getByLabelText('Title')).toHaveValue(title));
    return p;
  }

  it('a carried title is saved when the panel is closed without Enter or blur', async () => {
    const { calls } = eventServer(sampleEvent());
    const router = renderAt(`/s/${S}/calendar`);
    const p = await openCaptured(router, 'Dentist');
    // Esc on the sheet (not in the field): the field never blurs before the close
    fireEvent.keyDown(p, { key: 'Escape' });
    await waitFor(() =>
      expect(calls).toEqual([
        expect.objectContaining({
          method: 'POST',
          path: '/api/events',
          body: expect.objectContaining({ title: 'Dentist' }),
        }),
      ]),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar`));
    expect(screen.queryByRole('dialog', { name: 'Discard new event?' })).toBeNull();
  });

  it('a carried title that cannot be saved asks "Discard new event?" on close', async () => {
    eventServer(sampleEvent());
    server.use(
      http.post(`${API}/api/events`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    const router = renderAt(`/s/${S}/calendar`);
    const p = await openCaptured(router, 'Dentist');
    fireEvent.keyDown(p, { key: 'Escape' });
    const ask = await screen.findByRole('dialog', { name: 'Discard new event?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Discard new event?' })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/new`);
    expect(within(p).getByLabelText('Title')).toHaveValue('Dentist');
    await userEvent.click(within(p).getByRole('button', { name: 'Close event' }));
    const again = await screen.findByRole('dialog', { name: 'Discard new event?' });
    await userEvent.click(within(again).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar`));
  });

  it('Close clicked while the blur-started create fails asks "Discard new event?"', async () => {
    eventServer(sampleEvent());
    server.use(
      http.post(`${API}/api/events`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    const router = renderAt(`/s/${S}/calendar`);
    const p = await openCaptured(router, 'Dentist');
    // the click blurs the title (the create starts), then closes
    await userEvent.click(within(p).getByRole('button', { name: 'Close event' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard new event?' });
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/new`);
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(within(p).getByLabelText('Title')).toHaveValue('Dentist');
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
    await userEvent.click(await screen.findByRole('button', { name: 'New event' }));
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

describe('EventPanel ⋯: Change type and Create project from this (PR 13)', () => {
  const filed = () => sampleEvent({ home: 'calendar' });
  const openMenu = async () => {
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'Actions for Dentist' }));
  };

  it('Change type › shows the warning and the other kinds, posts the kind; a failed Undo says so', async () => {
    eventServer(filed());
    const posts: unknown[] = [];
    server.use(
      http.post(`${API}/api/items/:id/kind`, async ({ request }) => {
        const body = (await request.json()) as { kind: string };
        posts.push(body);
        if (body.kind === 'event') return HttpResponse.json({ error: 'conflict' }, { status: 409 });
        return HttpResponse.json({
          item: {
            ...filed(),
            home: 'inbox',
            version: 4,
          },
          previousKind: 'event',
          carried: [],
          warnings: [],
        });
      }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    await openMenu();
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items.slice(0, 3)).toEqual([
      'Change type',
      'Create project from this…',
      'Create area from this…',
    ]);
    expect(items.at(-1)).toBe('Delete');
    await userEvent.click(screen.getByRole('menuitem', { name: /Change type/ }));
    const sub = await screen.findByRole('menu', { name: 'Change type' });
    expect(sub).toHaveTextContent('It will move back to the Inbox');
    expect(
      within(sub)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Task', 'Document', 'Inbox entry']);
    await userEvent.click(within(sub).getByRole('menuitem', { name: 'Task' }));
    await waitFor(() => expect(posts[0]).toMatchObject({ kind: 'task', baseVersion: 3 }));
    const toast = await screen.findByRole('status');
    await userEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Couldn’t undo. Try again')).toBeVisible();
    expect(posts[1]).toMatchObject({ kind: 'event', baseVersion: 4 });
  });

  it('Create project from this… posts the escalate and opens the new project', async () => {
    eventServer(filed());
    let body: unknown;
    const made = plainProject(project(7, { title: 'Dentist' }));
    server.use(
      http.get(`${API}/api/spaces/:id/areas`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
      http.post(`${API}/api/items/:id/escalate`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          {
            project: made,
            link: {
              id: uuid(9001),
              spaceId: S,
              from: { type: 'project', id: made.id },
              to: { type: 'event', id: uuid(5001) },
              position: 'a0',
            },
            item: filed(),
          },
          { status: 201 },
        );
      }),
    );
    const router = renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    await openMenu();
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Create project from this…' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Create project from this' });
    expect(within(dialog).getByLabelText(/^Title/)).toHaveValue('Dentist');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/projects/${made.id}`));
    expect(body).toEqual({ to: 'project', title: 'Dentist' });
  });

  it('a failed escalate keeps the dialog and says what was not created (CC-07 c5)', async () => {
    eventServer(filed());
    server.use(
      http.post(`${API}/api/items/:id/escalate`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    await openMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Create area from this…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create area from this' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create area' }));
    expect(await screen.findByText('Couldn’t create the area. Try again.')).toBeVisible();
    expect(dialog).toBeVisible();
  });

  it('hidden for a viewer and for an archived event', async () => {
    const viewer = sampleSpaces[2]!.id;
    eventServer(sampleEvent({ spaceId: viewer, home: 'calendar' }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`, viewer);
    await openMenu();
    await screen.findAllByRole('menuitem');
    expect(screen.queryByRole('menuitem', { name: /Change type/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Create project/ })).toBeNull();
  });

  it('hidden for an archived event', async () => {
    eventServer(
      sampleEvent({ home: 'calendar', archivedAt: '2026-12-01T10:00:00Z', archivedBy: null }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    await openMenu();
    await screen.findAllByRole('menuitem');
    expect(screen.queryByRole('menuitem', { name: /Change type/ })).toBeNull();
  });
});

describe('EventPanel history (P13History)', () => {
  it('History lists every kind; a version of another kind restores as it, confirmed', async () => {
    eventServer(sampleEvent({ home: 'calendar' }));
    const restores: unknown[] = [];
    const rev = (version: number, entityKind: string, changedFields: string[]) => ({
      version,
      authorIds: [],
      changedFields,
      createdAt: `2026-12-1${version}T10:00:00Z`,
      kind: 'edit',
      entityKind,
    });
    server.use(
      http.get(`${API}/api/items/:id/revisions`, () =>
        HttpResponse.json({
          items: [rev(3, 'event', ['kind']), rev(2, 'task', ['title']), rev(1, 'task', [])],
          nextCursor: null,
        }),
      ),
      http.post(`${API}/api/events/:id/revisions/:version/restore`, async ({ request }) => {
        restores.push({ path: new URL(request.url).pathname, body: await request.json() });
        return HttpResponse.json({
          ...fullTask(taskEntry(1, { id: uuid(5001), home: 'inbox' })),
          movedToInbox: true,
        });
      }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'History' }));
    const history = await within(p).findByRole('region', { name: 'Event history' });
    expect(await within(history).findByText('Version 3 · Event')).toBeVisible();
    expect(within(history).getByText(/^Type: Task → Event/)).toBeVisible();
    await userEvent.click(
      within(history).getByRole('button', { name: 'Restore as task, version 2' }),
    );
    const confirm = await screen.findByRole('dialog', { name: 'Restore as task?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(restores).toEqual([
        { path: `/api/events/${uuid(5001)}/revisions/2/restore`, body: { baseVersion: 3 } },
      ]),
    );
    expect(await screen.findByText('Restored as task in the Inbox')).toBeVisible();
  });
});

describe('EventPanel times: Same day, kept values, duration (2026-12-30)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const field = (p: HTMLElement, name: string) => within(p).getByLabelText(name);
  const setDate = (el: HTMLElement, value: string) => {
    fireEvent.change(el, { target: { value } });
    fireEvent.blur(el);
  };
  /** A new event on a fixed day: 2030-01-18 10:00–11:00. */
  const openNew = async () => {
    eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/new`);
    const p = await panel();
    setDate(field(p, 'Start date'), '2030-01-18');
    fireEvent.change(field(p, 'Start time'), { target: { value: '10:00' } });
    await waitFor(() => expect(field(p, 'End time')).toHaveValue('11:00'));
    return p;
  };
  const chooseDuration = async (p: HTMLElement, label: string) => {
    await userEvent.click(within(p).getByRole('combobox', { name: 'Duration' }));
    await userEvent.click(
      await screen.findByRole('option', { name: (n) => n.replace(/\s/g, ' ') === label }),
    );
  };

  it('a new event opens with Same day ticked: no end date; unticked shows Ends date', async () => {
    const p = await openNew();
    const same = within(p).getByRole('checkbox', { name: 'Same day' });
    expect(same).toBeChecked();
    expect(within(p).queryByLabelText('End date')).toBeNull();
    await userEvent.click(same);
    expect(within(p).getByLabelText('End date')).toHaveAttribute('data-value', '2030-01-18');
  });

  it('an existing event over two days opens with Same day unticked', async () => {
    eventServer(sampleEvent({ endLocal: '2030-01-19T01:00' }));
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    expect(await within(p).findByRole('checkbox', { name: 'Same day' })).not.toBeChecked();
    expect(within(p).getByLabelText('End date')).toHaveAttribute('data-value', '2030-01-19');
  });

  it('Same day with an end time before the start time is an inline error', async () => {
    const p = await openNew();
    fireEvent.change(field(p, 'End time'), { target: { value: '09:00' } });
    expect(await within(p).findByText('The end is before the start.')).toBeInTheDocument();
  });

  it('All day and back restores the times; Same day and back restores the end date', async () => {
    const p = await openNew();
    fireEvent.change(field(p, 'Start time'), { target: { value: '14:00' } });
    await userEvent.click(within(p).getByRole('checkbox', { name: 'All day' }));
    expect(within(p).queryByLabelText('Start time')).toBeNull();
    await userEvent.click(within(p).getByRole('checkbox', { name: 'All day' }));
    expect(field(p, 'Start time')).toHaveValue('14:00');
    expect(field(p, 'End time')).toHaveValue('15:00');

    await userEvent.click(within(p).getByRole('checkbox', { name: 'Same day' }));
    setDate(field(p, 'End date'), '2030-01-20');
    await waitFor(() => expect(field(p, 'End date')).toHaveAttribute('data-value', '2030-01-20'));
    await userEvent.click(within(p).getByRole('checkbox', { name: 'Same day' }));
    expect(within(p).queryByLabelText('End date')).toBeNull();
    await userEvent.click(within(p).getByRole('checkbox', { name: 'Same day' }));
    expect(field(p, 'End date')).toHaveAttribute('data-value', '2030-01-20');
    expect(field(p, 'End time')).toHaveValue('15:00');
  });

  it('a duration preset sets the end; a new start keeps it; a new end shows it', async () => {
    const p = await openNew();
    const duration = within(p).getByRole('combobox', { name: 'Duration' });
    expect(duration).toHaveTextContent('1 h');
    await chooseDuration(p, '1 h 30');
    expect(field(p, 'End time')).toHaveValue('11:30');
    fireEvent.change(field(p, 'Start time'), { target: { value: '12:00' } });
    expect(field(p, 'End time')).toHaveValue('13:30');
    fireEvent.change(field(p, 'End time'), { target: { value: '18:45' } });
    expect(duration).toHaveTextContent('6 h 45');
  });

  it('Custom… takes hours and minutes', async () => {
    const p = await openNew();
    await chooseDuration(p, 'Custom…');
    fireEvent.change(within(p).getByLabelText('Hours'), { target: { value: '2' } });
    fireEvent.change(within(p).getByLabelText('Minutes'), { target: { value: '15' } });
    expect(field(p, 'End time')).toHaveValue('12:15');
  });

  it('a duration over midnight unticks Same day and shows the end date', async () => {
    const p = await openNew();
    fireEvent.change(field(p, 'Start time'), { target: { value: '22:00' } });
    await chooseDuration(p, '4 h');
    expect(within(p).getByRole('checkbox', { name: 'Same day' })).not.toBeChecked();
    expect(field(p, 'End date')).toHaveAttribute('data-value', '2030-01-19');
    expect(field(p, 'End time')).toHaveValue('02:00');
  });

  it('all-day: the duration in days', async () => {
    const p = await openNew();
    await userEvent.click(within(p).getByRole('checkbox', { name: 'All day' }));
    expect(within(p).getByRole('combobox', { name: 'Duration' })).toHaveTextContent('1 day');
    await chooseDuration(p, '3 days');
    expect(within(p).getByRole('checkbox', { name: 'Same day' })).not.toBeChecked();
    expect(field(p, 'End date')).toHaveAttribute('data-value', '2030-01-20');
    setDate(field(p, 'Start date'), '2030-01-25');
    await waitFor(() => expect(field(p, 'End date')).toHaveAttribute('data-value', '2030-01-27'));
  });

  it('the new title: one hint, "A title is required" only after a save attempt', async () => {
    eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/new`);
    const p = await panel();
    const title = within(p).getByLabelText('Title');
    expect(within(p).getByText('Enter a title to create the event.')).toBeInTheDocument();
    expect(within(p).queryByRole('alert')).toBeNull();
    // opening focuses it; leaving it untouched shows nothing new
    fireEvent.blur(title);
    expect(within(p).queryByRole('alert')).toBeNull();
    expect(title).not.toHaveAttribute('aria-invalid');
    await userEvent.type(title, '{Enter}');
    expect(await within(p).findByRole('alert')).toHaveTextContent('A title is required');
    expect(within(p).queryByText('Enter a title to create the event.')).toBeNull();
    await userEvent.type(title, 'S');
    expect(within(p).queryByRole('alert')).toBeNull();
  });

  it('the title ring mark: none after a click opened the panel, set after a key press opened it', async () => {
    eventServer(sampleEvent());
    fireEvent.pointerDown(document.body);
    renderAt(`/s/${S}/calendar/events/new`);
    const title = within(await panel()).getByLabelText('Title');
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).not.toHaveAttribute('data-keyboard-focus');
    title.blur();
    fireEvent.keyDown(document, { key: 'Enter' });
    title.focus();
    expect(title).toHaveAttribute('data-keyboard-focus');
  });

  it('a title with invalid times: no "not created" message (the time error shows)', async () => {
    const { calls } = eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/new`);
    const p = await panel();
    setDate(field(p, 'Start date'), '2030-01-18');
    fireEvent.change(field(p, 'Start time'), { target: { value: '10:00' } });
    await waitFor(() => expect(field(p, 'End time')).toHaveValue('11:00'));
    fireEvent.change(field(p, 'End time'), { target: { value: '09:00' } });
    await userEvent.type(within(p).getByLabelText('Title'), 'Late{Enter}');
    expect(within(p).getByText('The end is before the start.')).toBeInTheDocument();
    expect(within(p).queryByText(/was not created/)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('Custom… 0 h 0 min is ignored: the Duration keeps its value', async () => {
    eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/new`);
    const p = await panel();
    await userEvent.click(within(p).getByRole('combobox', { name: 'Duration' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Custom…' }));
    fireEvent.change(within(p).getByLabelText('Hours'), { target: { value: '0' } });
    fireEvent.change(within(p).getByLabelText('Minutes'), { target: { value: '0' } });
    const start = (within(p).getByLabelText('Start time') as HTMLInputElement).value;
    const end = (within(p).getByLabelText('End time') as HTMLInputElement).value;
    expect(end).not.toBe(start);
    expect(within(p).getByRole('combobox', { name: 'Duration' })).toHaveTextContent('Custom…');
    expect(within(p).getByLabelText('Hours')).toHaveValue(0);
    // an end equal to the start shows "0 min", never an empty field
    await userEvent.click(within(p).getByRole('combobox', { name: 'Duration' }));
    await userEvent.click(
      await screen.findByRole('option', { name: (n) => n.replace(/\s/g, ' ') === '1 h' }),
    );
    fireEvent.change(within(p).getByLabelText('End time'), { target: { value: start } });
    expect(within(p).getByRole('combobox', { name: 'Duration' })).toHaveTextContent('0 min');
  });
});

describe('EventPanel: time changes save at once with Undo (2026-12-30, decision 8)', () => {
  it('one PATCH and one "Moved to …" toast per burst; Undo restores the starting times', async () => {
    const { calls } = eventServer(sampleEvent());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const start = await within(p).findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '10:00' } });
    fireEvent.change(start, { target: { value: '11:30' } });
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]?.body).toEqual({
      baseVersion: 3,
      startLocal: '2030-01-18T11:30',
      endLocal: '2030-01-18T12:30',
    });
    const toast = await screen.findByText(/^Moved to /);
    expect(toast).toHaveTextContent('Moved to Fri 18 Jan 2030, 11:30');
    expect(screen.getAllByText(/^Moved to /)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1]?.body).toEqual({
      baseVersion: 4,
      startLocal: '2030-01-18T09:00',
      endLocal: '2030-01-18T10:00',
    });
  });

  describe('recurring', () => {
    const KEY = '2030-01-25T09:00';
    const occ = (key: string, start: string, end: string) => ({
      eventId: uuid(5001),
      key,
      title: 'Dentist',
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
      allDay: false,
      timezone: ZONE,
      recurring: true,
      modified: false,
      location: null,
      home: 'calendar' as const,
    });
    const open = async () => {
      const router = renderAt(`/s/${S}/calendar`);
      lastClient!.setQueryData(['space', S, 'calendar', '2030-01-14', '2030-02-04', ZONE], {
        events: [
          occ('2030-01-18T09:00', '2030-01-18T09:00', '2030-01-18T10:00'),
          occ(KEY, '2030-01-25T09:00', '2030-01-25T10:00'),
          occ('2030-02-01T09:00', '2030-02-01T09:00', '2030-02-01T10:00'),
        ],
        tasks: [],
        projects: [],
      });
      await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, {
        state: { panel: true, occurrence: KEY },
      });
      return panel();
    };
    const cachedStarts = () =>
      (
        lastClient!.getQueryData(['space', S, 'calendar', '2030-01-14', '2030-02-04', ZONE]) as {
          events: { startsAt: string }[];
        }
      ).events.map((o) => o.startsAt);

    it('asks the scope once per burst; "All events" moves every shown occurrence at once', async () => {
      const { calls } = eventServer(sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR' }));
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      server.use(
        http.patch(`${API}/api/events/:id/occurrences/:key`, async ({ request }) => {
          calls.push({
            method: 'PATCH',
            path: new URL(request.url).pathname,
            body: await request.json(),
          });
          await held;
          return HttpResponse.json({
            event: sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR', version: 4 }),
          });
        }),
      );
      const p = await open();
      const start = await within(p).findByLabelText('Start time');
      fireEvent.change(start, { target: { value: '10:00' } });
      fireEvent.change(start, { target: { value: '11:00' } });
      fireEvent.blur(start);
      const dialog = await screen.findByRole('dialog', { name: 'Change a repeating event' });
      await userEvent.click(within(dialog).getByRole('button', { name: 'All events' }));
      // drawn before the server answers: every occurrence two hours later
      await waitFor(() =>
        expect(cachedStarts()).toEqual([
          new Date('2030-01-18T11:00').toISOString(),
          new Date('2030-01-25T11:00').toISOString(),
          new Date('2030-02-01T11:00').toISOString(),
        ]),
      );
      release();
      expect(await screen.findByText(/^Moved to /)).toBeInTheDocument();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.body).toEqual({
        baseVersion: 3,
        scope: 'all',
        startLocal: '2030-01-18T11:00',
        endLocal: '2030-01-18T12:00',
      });
      expect(screen.queryAllByRole('dialog', { name: 'Change a repeating event' })).toHaveLength(0);
    });

    it('closing with an unsaved change asks the scope, saves, then closes; Cancel keeps it open', async () => {
      const { calls } = eventServer(sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR' }));
      const router = renderAt(`/s/${S}/calendar`);
      await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, {
        state: { panel: true, occurrence: KEY },
      });
      const p = await panel();
      const start = await within(p).findByLabelText('Start time');
      fireEvent.change(start, { target: { value: '11:00' } });
      fireEvent.click(within(p).getByRole('button', { name: 'Close event' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`);
      expect(calls).toEqual([]);
      fireEvent.change(within(p).getByLabelText('Start time'), { target: { value: '12:00' } });
      fireEvent.click(within(p).getByRole('button', { name: 'Close event' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
      await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar`));
      expect(calls).toHaveLength(1);
      expect(calls[0]?.body).toMatchObject({ scope: 'this', startLocal: '2030-01-25T12:00' });
    });

    it('"This and following" moves the opened and later occurrences only', async () => {
      eventServer(sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR' }));
      const p = await open();
      const start = await within(p).findByLabelText('Start time');
      fireEvent.change(start, { target: { value: '11:00' } });
      fireEvent.blur(start);
      await userEvent.click(await screen.findByRole('button', { name: 'This and following' }));
      await waitFor(() =>
        expect(cachedStarts()).toEqual([
          new Date('2030-01-18T09:00').toISOString(),
          new Date('2030-01-25T11:00').toISOString(),
          new Date('2030-02-01T11:00').toISOString(),
        ]),
      );
    });
  });
});

describe('EventPanel: time bursts, review fixes (2026-12-30)', () => {
  const KEY = '2030-01-25T09:00';
  const weekly = () => sampleEvent({ rrule: 'FREQ=WEEKLY;BYDAY=FR' });
  const openOccurrence = async () => {
    const router = renderAt(`/s/${S}/calendar`);
    await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, {
      state: { panel: true, occurrence: KEY },
    });
    return panel();
  };

  it('a second burst of a recurring event is sent over the version the first produced', async () => {
    const { calls } = eventServer(weekly());
    const p = await openOccurrence();
    const start1 = await within(p).findByLabelText('Start time');
    fireEvent.change(start1, { target: { value: '10:00' } });
    fireEvent.blur(start1);
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await screen.findByText(/^Moved to /);
    const start = within(p).getByLabelText('Start time');
    start.focus();
    fireEvent.change(start, { target: { value: '11:00' } });
    fireEvent.blur(start);
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]?.body).toMatchObject({ baseVersion: 3 });
    expect(calls[1]?.body).toMatchObject({ baseVersion: 4 });
  });

  it('a title saved while a time change waits: the time scope first, then the title', async () => {
    const { calls } = eventServer(weekly());
    const p = await openOccurrence();
    fireEvent.change(await within(p).findByLabelText('Start time'), { target: { value: '11:00' } });
    const title = within(p).getByLabelText('Title');
    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: 'Moved' } });
    fireEvent.blur(title);
    await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({ scope: 'this', startLocal: '2030-01-25T11:00' });
    await userEvent.click(await screen.findByRole('button', { name: 'Only this event' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]?.body).toMatchObject({ scope: 'this', title: 'Moved' });
  });

  it('a burst started while the previous save is on its way starts from the shown times', async () => {
    const { calls } = eventServer(sampleEvent());
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let ev = sampleEvent();
    server.use(
      http.patch(`${API}/api/events/:id`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
        if (calls.length === 1) await held;
        const f = { ...body };
        delete f.baseVersion;
        ev = { ...ev, ...f, version: ev.version + 1 } as CalendarEvent;
        return HttpResponse.json(ev);
      }),
    );
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const start = await within(p).findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '11:00' } });
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.change(start, { target: { value: '12:00' } });
    release();
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(screen.getAllByText(/^Moved to /)).toHaveLength(2));
    const undos = screen.getAllByRole('button', { name: 'Undo' });
    await userEvent.click(undos.at(-1)!);
    await waitFor(() => expect(calls).toHaveLength(3));
    // back to 11:00 (shown when the second burst began), not the cached 09:00
    expect(calls[2]?.body).toMatchObject({ startLocal: '2030-01-18T11:00' });
  });

  it('409 on a burst save: the conflict toast and the server times shown', async () => {
    eventServer(sampleEvent(), {
      conflict: sampleEvent({
        version: 4,
        updatedBy: uuid(77),
        startLocal: '2030-01-18T13:00',
        endLocal: '2030-01-18T14:00',
      }),
    });
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    fireEvent.change(await within(p).findByLabelText('Start time'), { target: { value: '11:00' } });
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    await waitFor(() => expect(within(p).getByLabelText('Start time')).toHaveValue('13:00'));
    expect(screen.queryByText(/^Moved to /)).toBeNull();
  });

  it('Undo after a later edit by someone else: refused (409), the block drawn back', async () => {
    let ev = sampleEvent();
    const calls: { body: Record<string, unknown> }[] = [];
    eventServer(ev);
    server.use(
      http.get(`${API}/api/events/:id`, () => HttpResponse.json(ev)),
      http.patch(`${API}/api/events/:id`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ body });
        if ((body.baseVersion as number) < ev.version)
          return HttpResponse.json(
            { error: 'conflict', current: ev, conflictingFields: ['startLocal'] },
            { status: 409 },
          );
        const f = { ...body };
        delete f.baseVersion;
        ev = { ...ev, ...f, version: ev.version + 1 } as CalendarEvent;
        return HttpResponse.json(ev);
      }),
    );
    const router = renderAt(`/s/${S}/calendar`);
    const rangeKey = ['space', S, 'calendar', '2030-01-14', '2030-01-21', ZONE];
    lastClient!.setQueryData(rangeKey, {
      events: [
        {
          eventId: uuid(5001),
          key: '2030-01-18T09:00',
          title: 'Dentist',
          startsAt: new Date('2030-01-18T09:00').toISOString(),
          endsAt: new Date('2030-01-18T10:00').toISOString(),
          allDay: false,
          timezone: ZONE,
          recurring: false,
          modified: false,
          location: null,
          home: 'calendar',
        },
      ],
      tasks: [],
      projects: [],
    });
    await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, { state: { panel: true } });
    const p = await panel();
    fireEvent.change(await within(p).findByLabelText('Start time'), { target: { value: '11:00' } });
    const undo = await screen.findByRole('button', { name: 'Undo' });
    const starts = () =>
      (lastClient!.getQueryData(rangeKey) as { events: { startsAt: string }[] }).events[0]!
        .startsAt;
    await waitFor(() => expect(starts()).toBe(new Date('2030-01-18T11:00').toISOString()));
    // someone else moves it later
    ev = {
      ...ev,
      startLocal: '2030-01-18T15:00',
      endLocal: '2030-01-18T16:00',
      version: ev.version + 1,
      updatedBy: uuid(77),
    };
    await userEvent.click(undo);
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    expect(calls.at(-1)?.body).toMatchObject({ baseVersion: 4, startLocal: '2030-01-18T09:00' });
    // drawn back at the times the undo tried to leave
    expect(starts()).toBe(new Date('2030-01-18T11:00').toISOString());
  });

  it('a failed scoped save puts every moved occurrence back', async () => {
    eventServer(weekly());
    server.use(
      http.patch(`${API}/api/events/:id/occurrences/:key`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    const router = renderAt(`/s/${S}/calendar`);
    const rangeKey = ['space', S, 'calendar', '2030-01-21', '2030-02-04', ZONE];
    const occ = (key: string) => ({
      eventId: uuid(5001),
      key,
      title: 'Dentist',
      startsAt: new Date(key).toISOString(),
      endsAt: new Date(key.replace('09:00', '10:00')).toISOString(),
      allDay: false,
      timezone: ZONE,
      recurring: true,
      modified: false,
      location: null,
      home: 'calendar' as const,
    });
    const before = { events: [occ(KEY), occ('2030-02-01T09:00')], tasks: [], projects: [] };
    lastClient!.setQueryData(rangeKey, before);
    await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, {
      state: { panel: true, occurrence: KEY },
    });
    const p = await panel();
    const start = await within(p).findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '11:00' } });
    fireEvent.blur(start);
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
    await screen.findByText('Couldn’t update. Try again');
    expect(lastClient!.getQueryData(rangeKey)).toEqual(before);
  });

  it('recurring time edit never auto-opens scope dialog after a pause', async () => {
    eventServer(weekly());
    const p = await openOccurrence();
    const start = await within(p).findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '11:00' } });
    // wait longer than TIME_BURST_MS (1000 ms) to verify no auto-open
    await new Promise((r) => setTimeout(r, 1300));
    expect(screen.queryByRole('dialog', { name: 'Change a repeating event' })).toBeNull();
  });

  it('recurring scope dialog opens on Enter in a time field and on Esc close', async () => {
    const { calls } = eventServer(weekly());
    const p = await openOccurrence();
    const start = await within(p).findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '11:00' } });
    fireEvent.keyDown(start, { key: 'Enter' });
    expect(
      await screen.findByRole('dialog', { name: 'Change a repeating event' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Change a repeating event' })).toBeNull();
    // pending edit is preserved; Esc on the panel asks scope again
    fireEvent.keyDown(p, { key: 'Escape' });
    expect(
      await screen.findByRole('dialog', { name: 'Change a repeating event' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Only this event' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toMatchObject({ scope: 'this', startLocal: '2030-01-25T11:00' });
  });

  it('route-leave guard: Cancel stays on page with edits preserved; confirm saves and navigates', async () => {
    const { calls } = eventServer(weekly());
    const router = renderAt(`/s/${S}/calendar`);
    await router.navigate(`/s/${S}/calendar/events/${uuid(5001)}`, {
      state: { panel: true, occurrence: KEY },
    });
    const p = await panel();
    const start = await within(p).findByLabelText('Start time');
    fireEvent.change(start, { target: { value: '11:00' } });
    // attempt to navigate to another route while burst is pending
    void router.navigate(`/s/${S}/calendar/events/${uuid(5002)}`);
    expect(
      await screen.findByRole('dialog', { name: 'Change a repeating event' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`);
    expect(within(p).getByLabelText('Start time')).toHaveValue('11:00');
    expect(calls).toEqual([]);
    // navigate again and confirm
    void router.navigate(`/s/${S}/calendar/events/${uuid(5002)}`);
    expect(
      await screen.findByRole('dialog', { name: 'Change a repeating event' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Only this event' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5002)}`),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ scope: 'this', startLocal: '2030-01-25T11:00' });
  });

  it('chained second burst ("All events" race) computes shift from server latest series start', async () => {
    const { calls } = eventServer(weekly());
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    let ev = weekly();
    server.use(
      http.patch(`${API}/api/events/:id/occurrences/:key`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
        if (calls.length === 1) await firstHeld;
        ev = {
          ...ev,
          startLocal: (body.startLocal as string) ?? ev.startLocal,
          endLocal: (body.endLocal as string) ?? ev.endLocal,
          version: ev.version + 1,
        };
        return HttpResponse.json({ event: ev });
      }),
    );
    const p = await openOccurrence();
    const start = await within(p).findByLabelText('Start time');
    // burst 1: 09:00 -> 10:00 (+1h)
    fireEvent.change(start, { target: { value: '10:00' } });
    fireEvent.keyDown(start, { key: 'Enter' });
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    // burst 2 answered BEFORE burst 1 returns: 10:00 -> 11:00 (+1h from 10:00)
    fireEvent.change(start, { target: { value: '11:00' } });
    fireEvent.keyDown(start, { key: 'Enter' });
    await userEvent.click(await screen.findByRole('button', { name: 'All events' }));
    releaseFirst();
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]?.body).toMatchObject({
      baseVersion: 3,
      scope: 'all',
      startLocal: '2030-01-18T10:00',
      endLocal: '2030-01-18T11:00',
    });
    expect(calls[1]?.body).toMatchObject({
      baseVersion: 4,
      scope: 'all',
      startLocal: '2030-01-18T11:00',
      endLocal: '2030-01-18T12:00',
    });
  });

  it('#33: time inputs support 1-minute precision typing and 15-minute quick-pick datalist', async () => {
    eventServer(weekly());
    renderAt(`/s/${S}/calendar/events/${uuid(5001)}`);
    const p = await panel();
    const start = (await within(p).findByLabelText('Start time')) as HTMLInputElement;
    const end = within(p).getByLabelText('End time') as HTMLInputElement;
    expect(start).toHaveAttribute('step', '60');
    expect(end).toHaveAttribute('step', '60');
    const listId = start.getAttribute('list');
    expect(listId).toBeTruthy();
    expect(end).toHaveAttribute('list', listId!);
    const datalist = document.getElementById(listId!);
    expect(datalist?.tagName).toBe('DATALIST');
    expect(datalist?.querySelectorAll('option').length).toBe(96);
    fireEvent.change(start, { target: { value: '09:07' } });
    expect(start).toHaveValue('09:07');
    fireEvent.change(end, { target: { value: '09:42' } });
    expect(end).toHaveValue('09:42');
  });
});
