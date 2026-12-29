import type { AgendaResponse, CalendarResponse, Occurrence } from '@organizer/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { screen } from 'storybook/test';
import { EventPanelRoute, TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { RecurringScopeDialog } from '../components/event/RecurringScopeDialog.tsx';
import { sampleMe, sampleSpaces } from '../fixtures.ts';
import { deviceTimeZone, todayLocal } from '../lib/dates.ts';
import { addDays, toInstant } from '../lib/time.ts';
import { AgendaPage } from '../pages/AgendaPage.tsx';
import { CalendarPage } from '../pages/CalendarPage.tsx';
import { agendaPrefsKey } from '../api/agenda.ts';
import { sampleEvent } from '../test/event-fixtures.ts';
import { fullTask, taskEntry, uuid } from '../test/para-fixtures.ts';
import { listRoutes, S } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// Agenda, Calendar and the event card (plan section 5, step 5) against the fake API.

const ZONE = deviceTimeZone();
const today = todayLocal();
const at = (local: string) => toInstant(local, ZONE).toISOString();

const members = {
  members: [
    {
      userId: sampleMe.id,
      name: 'Alex Morgan',
      email: 'alex@example.com',
      avatarUrl: null,
      role: 'owner',
    },
    {
      userId: uuid(77),
      name: 'Sam Lee',
      email: 'sam@example.com',
      avatarUrl: null,
      role: 'editor',
    },
  ],
};

const link = (title: string) => [{ id: uuid(1001), title, kind: 'project' as const }];

function agendaEvent(n: number, start: string, end: string, over: Record<string, unknown> = {}) {
  return {
    kind: 'event' as const,
    id: uuid(5000 + n),
    key: start,
    title: `Event ${n}`,
    startsAt: at(start),
    endsAt: at(end),
    allDay: false,
    timezone: ZONE,
    recurring: false,
    modified: false,
    location: null,
    ended: false,
    dayIndex: 1,
    dayCount: 1,
    home: 'inbox' as const,
    links: [],
    ...over,
  };
}

function agendaTask(n: number, title: string, over: Record<string, unknown> = {}) {
  return {
    kind: 'task' as const,
    id: uuid(3000 + n),
    title,
    status: 'todo' as const,
    done: false,
    dueDate: today,
    completedAt: null,
    completedBy: null,
    isRoutine: false,
    assignee: null,
    version: 1,
    home: 'inbox' as const,
    links: [],
    ...over,
  };
}

const fullDay: AgendaResponse = {
  now: [
    agendaEvent(2, `${today}T10:00`, `${today}T11:00`, {
      title: 'Design review',
      location: 'Room 4',
    }),
  ],
  overdue: [
    agendaTask(9, 'Renew passport', { dueDate: addDays(today, -3), links: link('Move') }),
    {
      kind: 'project_deadline',
      id: uuid(1002),
      title: 'Tax return 2026',
      deadline: addDays(today, -2),
      status: 'active',
      links: [],
    },
  ],
  overdueTotal: 2,
  today: [
    agendaEvent(1, today, addDays(today, 1), {
      allDay: true,
      key: today,
      startDate: today,
      endDate: today,
      title: 'Team offsite',
    }),
    agendaEvent(3, `${today}T07:30`, `${today}T08:00`, {
      title: 'Run',
      ended: true,
      recurring: true,
    }),
    agendaTask(4, 'Water the plants', {
      done: true,
      status: 'done',
      completedAt: at(`${today}T08:10`),
      completedBy: uuid(77),
      home: 'tasks',
    }),
    {
      kind: 'routine_completion',
      id: uuid(6001),
      taskId: uuid(3005),
      title: 'Take vitamins',
      done: true,
      isRoutine: true,
      completedAt: at(`${today}T08:30`),
      completedBy: sampleMe.id,
      dueDate: today,
      home: 'inbox',
      links: [],
    },
    agendaEvent(2, `${today}T10:00`, `${today}T11:00`, {
      title: 'Design review',
      location: 'Room 4',
    }),
    agendaTask(6, 'Order worktop', { links: link('Kitchen renovation') }),
    agendaTask(7, 'Pay rent', { isRoutine: true }),
  ],
  tomorrow: [agendaTask(8, 'Call the plumber', { dueDate: addDays(today, 1) })],
  truncated: { today: false, tomorrow: false },
};

const empty: AgendaResponse = {
  now: [],
  overdue: [],
  overdueTotal: 0,
  today: [],
  tomorrow: [],
  truncated: { today: false, tomorrow: false },
};

const overdueDay: AgendaResponse = {
  ...empty,
  overdue: Array.from({ length: 6 }, (_, i) =>
    agendaTask(100 + i, `Late task ${i + 1}`, { dueDate: addDays(today, -10 + i) }),
  ),
  overdueTotal: 64,
  today: [agendaTask(4, 'Water the plants')],
};

function agendaScreen(data: AgendaResponse, storage: Record<string, unknown> = {}) {
  return () => (
    <StoryScreen
      path="/s/:spaceId/agenda"
      url={`/s/${S}/agenda`}
      element={<AgendaPage />}
      childRoutes={[
        { path: 'tasks/:taskId', element: <TaskPanelRoute /> },
        { path: 'events/:eventId', element: <EventPanelRoute /> },
      ]}
      storage={storage}
      api={storyApi(
        listRoutes({
          'GET /api/spaces/:id/agenda': data,
          'GET /api/spaces/:id/members': members,
        }),
      )}
    />
  );
}

const D = '2030-01-16';
function occ(n: number, start: string, end: string, over: Partial<Occurrence> = {}): Occurrence {
  return {
    eventId: uuid(5000 + n),
    key: start,
    title: `Event ${n}`,
    startsAt: at(start),
    endsAt: at(end),
    allDay: false,
    timezone: ZONE,
    recurring: false,
    modified: false,
    location: null,
    home: 'calendar',
    ...over,
  };
}

const calendarData: CalendarResponse = {
  events: [
    occ(1, `${D}T09:00`, `${D}T10:00`, { title: 'Standup', recurring: true }),
    occ(2, `${D}T09:30`, `${D}T11:00`, { title: 'Design review' }),
    occ(3, `${D}T10:00`, `${D}T10:30`, { title: 'Call' }),
    occ(4, '2030-01-14T13:00', '2030-01-14T15:00', { title: 'Dentist' }),
    occ(5, '2030-01-17T18:00', '2030-01-17T20:00', { title: 'Dinner' }),
    occ(6, '2030-01-15', '2030-01-17', {
      title: 'Conference',
      allDay: true,
      key: '2030-01-15',
      startDate: '2030-01-15',
      endDate: '2030-01-16',
      startsAt: '2030-01-15T00:00:00.000Z',
      endsAt: '2030-01-17T00:00:00.000Z',
    }),
  ],
  tasks: [
    fullTask(taskEntry(1, { title: 'Pay rent' }), { dueDate: D }),
    fullTask(taskEntry(2, { title: 'Call mum' }), {
      dueDate: '2030-01-18',
      status: 'done',
      done: true,
    }),
  ],
  projects: [{ id: uuid(7001), title: 'Tax return', deadline: D, status: 'active' }],
};

function calendarScreen(view: string, spaceId = S) {
  return () => (
    <StoryScreen
      path="/s/:spaceId/calendar"
      url={`/s/${spaceId}/calendar?view=${view}&date=${D}`}
      element={<CalendarPage />}
      childRoutes={[
        { path: 'tasks/:taskId', element: <TaskPanelRoute /> },
        { path: 'events/:eventId', element: <EventPanelRoute /> },
      ]}
      api={storyApi(listRoutes({ 'GET /api/spaces/:id/calendar': calendarData }))}
    />
  );
}

const eventLinks = { home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] };

function eventScreen(
  ev: ReturnType<typeof sampleEvent> | 'missing' | 'new',
  opts: { spaceId?: string } = {},
) {
  const spaceId = opts.spaceId ?? S;
  const id = ev === 'missing' ? uuid(5999) : ev === 'new' ? 'new' : ev.id;
  return () => (
    <StoryScreen
      path="/s/:spaceId/calendar"
      url={`/s/${spaceId}/calendar/events/${id}?view=week&date=${D}`}
      element={<CalendarPage />}
      childRoutes={[{ path: 'events/:eventId', element: <EventPanelRoute /> }]}
      api={storyApi(
        listRoutes({
          'GET /api/spaces/:id/calendar': calendarData,
          'GET /api/spaces/:id/members': members,
          'GET /api/events/:id/links': eventLinks,
          'GET /api/events/:id':
            ev === 'missing' || ev === 'new' ? 'not_found' : { ...ev, spaceId },
          'POST /api/items/resolve': { items: [{ id, status: 'purged' }] },
        }),
      )}
    />
  );
}

const baseEvent = sampleEvent({
  id: uuid(5002),
  title: 'Design review',
  startLocal: `${D}T09:30`,
  endLocal: `${D}T11:00`,
  location: 'Room 4',
  description: 'Agenda: https://example.com/review',
});
const recurringEvent = sampleEvent({
  id: uuid(5001),
  title: 'Standup',
  startLocal: `${D}T09:00`,
  endLocal: `${D}T09:15`,
  rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
});

function ScopeStory() {
  const [last, setLast] = useState('');
  return (
    <main className="min-h-dvh bg-surface p-6 text-ink">
      <RecurringScopeDialog
        open
        title="Standup"
        onChoose={(s) => setLast(s)}
        onCancel={() => setLast('cancel')}
      />
      <p className="text-xs text-muted">{last}</p>
    </main>
  );
}

const meta: Meta = { title: 'Calendar/Agenda, Calendar and event card' };
export default meta;
type Story = StoryObj;

const wide = { globals: { viewport: { value: 'w1440', isRotated: false } } };
const narrowVp = { globals: { viewport: { value: 'w720', isRotated: false } } };

const agendaFull: Story = { render: agendaScreen(fullDay), ...wide };
const agendaEmpty: Story = { render: agendaScreen(empty), ...wide };
const agendaOverdue: Story = { render: agendaScreen(overdueDay), ...wide };
const agendaFilters: Story = {
  render: agendaScreen(fullDay, {
    [agendaPrefsKey(S)]: {
      kinds: { tasks: true, events: true, deadlines: false },
      assignees: ['me'],
      links: null,
      showDone: true,
      showPast: false,
      showTomorrow: false,
    },
  }),
  ...wide,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole('checkbox', { name: 'Sam Lee' });
    // the Projects & areas dropdown open
    await userEvent.click(canvas.getByRole('button', { name: /^Projects and areas/ }));
  },
};
/** Below 1280 px: the Filters button opens the panel in an overlay sheet. */
const agendaFiltersOverlay: Story = {
  render: agendaScreen(fullDay, {
    [agendaPrefsKey(S)]: { assignees: ['me'] },
  }),
  ...narrowVp,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Filters/ }));
    await screen.findByRole('checkbox', { name: 'Sam Lee' });
  },
};
const calendarWeek: Story = { render: calendarScreen('week'), ...wide };
const calendarMonth: Story = { render: calendarScreen('month'), ...wide };
const calendarDay: Story = { render: calendarScreen('day'), ...wide };
const calendarNarrow: Story = { render: calendarScreen('list'), ...narrowVp };
const eventNormal: Story = { render: eventScreen(baseEvent), ...wide };
const eventRecurring: Story = { render: eventScreen(recurringEvent), ...wide };
const eventNew: Story = { render: eventScreen('new'), ...wide };
const eventViewer: Story = {
  render: eventScreen(baseEvent, { spaceId: sampleSpaces[2]!.id }),
  ...wide,
};
const eventNotFound: Story = { render: eventScreen('missing'), ...wide };
const scopeDialog: Story = { render: () => <ScopeStory /> };
/** The event card asks the scope before saving a field of a recurring event (title on blur). */
const eventScope: Story = {
  render: eventScreen(recurringEvent),
  ...wide,
  play: async ({ userEvent }) => {
    // the event card is a sheet in a portal (outside the canvas)
    const title = await screen.findByLabelText('Title');
    await userEvent.type(title, ' (moved)');
    await userEvent.tab();
    await screen.findByRole('dialog', { name: 'Change a repeating event' });
  },
};

export const AgendaFullLightCalm: Story = {
  ...agendaFull,
  globals: { ...agendaFull.globals, ...lightCalm.globals },
};
export const AgendaFullLightVivid: Story = {
  ...agendaFull,
  globals: { ...agendaFull.globals, ...lightVivid.globals },
};
export const AgendaFullDarkCalm: Story = {
  ...agendaFull,
  globals: { ...agendaFull.globals, ...darkCalm.globals },
};
export const AgendaFullDarkVivid: Story = {
  ...agendaFull,
  globals: { ...agendaFull.globals, ...darkVivid.globals },
};
export const AgendaEmptyLightCalm: Story = {
  ...agendaEmpty,
  globals: { ...agendaEmpty.globals, ...lightCalm.globals },
};
export const AgendaEmptyLightVivid: Story = {
  ...agendaEmpty,
  globals: { ...agendaEmpty.globals, ...lightVivid.globals },
};
export const AgendaEmptyDarkCalm: Story = {
  ...agendaEmpty,
  globals: { ...agendaEmpty.globals, ...darkCalm.globals },
};
export const AgendaEmptyDarkVivid: Story = {
  ...agendaEmpty,
  globals: { ...agendaEmpty.globals, ...darkVivid.globals },
};
export const AgendaOverdueLightCalm: Story = {
  ...agendaOverdue,
  globals: { ...agendaOverdue.globals, ...lightCalm.globals },
};
export const AgendaOverdueLightVivid: Story = {
  ...agendaOverdue,
  globals: { ...agendaOverdue.globals, ...lightVivid.globals },
};
export const AgendaOverdueDarkCalm: Story = {
  ...agendaOverdue,
  globals: { ...agendaOverdue.globals, ...darkCalm.globals },
};
export const AgendaOverdueDarkVivid: Story = {
  ...agendaOverdue,
  globals: { ...agendaOverdue.globals, ...darkVivid.globals },
};
export const AgendaFiltersLightCalm: Story = {
  ...agendaFilters,
  globals: { ...agendaFilters.globals, ...lightCalm.globals },
};
export const AgendaFiltersLightVivid: Story = {
  ...agendaFilters,
  globals: { ...agendaFilters.globals, ...lightVivid.globals },
};
export const AgendaFiltersDarkCalm: Story = {
  ...agendaFilters,
  globals: { ...agendaFilters.globals, ...darkCalm.globals },
};
export const AgendaFiltersDarkVivid: Story = {
  ...agendaFilters,
  globals: { ...agendaFilters.globals, ...darkVivid.globals },
};
export const CalendarWeekLightCalm: Story = {
  ...calendarWeek,
  globals: { ...calendarWeek.globals, ...lightCalm.globals },
};
export const CalendarWeekLightVivid: Story = {
  ...calendarWeek,
  globals: { ...calendarWeek.globals, ...lightVivid.globals },
};
export const CalendarWeekDarkCalm: Story = {
  ...calendarWeek,
  globals: { ...calendarWeek.globals, ...darkCalm.globals },
};
export const CalendarWeekDarkVivid: Story = {
  ...calendarWeek,
  globals: { ...calendarWeek.globals, ...darkVivid.globals },
};
export const CalendarMonthLightCalm: Story = {
  ...calendarMonth,
  globals: { ...calendarMonth.globals, ...lightCalm.globals },
};
export const CalendarMonthLightVivid: Story = {
  ...calendarMonth,
  globals: { ...calendarMonth.globals, ...lightVivid.globals },
};
export const CalendarMonthDarkCalm: Story = {
  ...calendarMonth,
  globals: { ...calendarMonth.globals, ...darkCalm.globals },
};
export const CalendarMonthDarkVivid: Story = {
  ...calendarMonth,
  globals: { ...calendarMonth.globals, ...darkVivid.globals },
};
export const CalendarDayLightCalm: Story = {
  ...calendarDay,
  globals: { ...calendarDay.globals, ...lightCalm.globals },
};
export const CalendarDayLightVivid: Story = {
  ...calendarDay,
  globals: { ...calendarDay.globals, ...lightVivid.globals },
};
export const CalendarDayDarkCalm: Story = {
  ...calendarDay,
  globals: { ...calendarDay.globals, ...darkCalm.globals },
};
export const CalendarDayDarkVivid: Story = {
  ...calendarDay,
  globals: { ...calendarDay.globals, ...darkVivid.globals },
};
export const CalendarNarrowLightCalm: Story = {
  ...calendarNarrow,
  globals: { ...calendarNarrow.globals, ...lightCalm.globals },
};
export const CalendarNarrowLightVivid: Story = {
  ...calendarNarrow,
  globals: { ...calendarNarrow.globals, ...lightVivid.globals },
};
export const CalendarNarrowDarkCalm: Story = {
  ...calendarNarrow,
  globals: { ...calendarNarrow.globals, ...darkCalm.globals },
};
export const CalendarNarrowDarkVivid: Story = {
  ...calendarNarrow,
  globals: { ...calendarNarrow.globals, ...darkVivid.globals },
};
export const EventNormalLightCalm: Story = {
  ...eventNormal,
  globals: { ...eventNormal.globals, ...lightCalm.globals },
};
export const EventNormalLightVivid: Story = {
  ...eventNormal,
  globals: { ...eventNormal.globals, ...lightVivid.globals },
};
export const EventNormalDarkCalm: Story = {
  ...eventNormal,
  globals: { ...eventNormal.globals, ...darkCalm.globals },
};
export const EventNormalDarkVivid: Story = {
  ...eventNormal,
  globals: { ...eventNormal.globals, ...darkVivid.globals },
};
export const EventRecurringLightCalm: Story = {
  ...eventRecurring,
  globals: { ...eventRecurring.globals, ...lightCalm.globals },
};
export const EventRecurringLightVivid: Story = {
  ...eventRecurring,
  globals: { ...eventRecurring.globals, ...lightVivid.globals },
};
export const EventRecurringDarkCalm: Story = {
  ...eventRecurring,
  globals: { ...eventRecurring.globals, ...darkCalm.globals },
};
export const EventRecurringDarkVivid: Story = {
  ...eventRecurring,
  globals: { ...eventRecurring.globals, ...darkVivid.globals },
};
export const EventNewLightCalm: Story = {
  ...eventNew,
  globals: { ...eventNew.globals, ...lightCalm.globals },
};
export const EventNewLightVivid: Story = {
  ...eventNew,
  globals: { ...eventNew.globals, ...lightVivid.globals },
};
export const EventNewDarkCalm: Story = {
  ...eventNew,
  globals: { ...eventNew.globals, ...darkCalm.globals },
};
export const EventNewDarkVivid: Story = {
  ...eventNew,
  globals: { ...eventNew.globals, ...darkVivid.globals },
};
export const EventViewerLightCalm: Story = {
  ...eventViewer,
  globals: { ...eventViewer.globals, ...lightCalm.globals },
};
export const EventViewerLightVivid: Story = {
  ...eventViewer,
  globals: { ...eventViewer.globals, ...lightVivid.globals },
};
export const EventViewerDarkCalm: Story = {
  ...eventViewer,
  globals: { ...eventViewer.globals, ...darkCalm.globals },
};
export const EventViewerDarkVivid: Story = {
  ...eventViewer,
  globals: { ...eventViewer.globals, ...darkVivid.globals },
};
export const EventNotFoundLightCalm: Story = {
  ...eventNotFound,
  globals: { ...eventNotFound.globals, ...lightCalm.globals },
};
export const EventNotFoundLightVivid: Story = {
  ...eventNotFound,
  globals: { ...eventNotFound.globals, ...lightVivid.globals },
};
export const EventNotFoundDarkCalm: Story = {
  ...eventNotFound,
  globals: { ...eventNotFound.globals, ...darkCalm.globals },
};
export const EventNotFoundDarkVivid: Story = {
  ...eventNotFound,
  globals: { ...eventNotFound.globals, ...darkVivid.globals },
};
export const ScopeDialogLightCalm: Story = {
  ...scopeDialog,
  globals: { ...scopeDialog.globals, ...lightCalm.globals },
};
export const ScopeDialogLightVivid: Story = {
  ...scopeDialog,
  globals: { ...scopeDialog.globals, ...lightVivid.globals },
};
export const ScopeDialogDarkCalm: Story = {
  ...scopeDialog,
  globals: { ...scopeDialog.globals, ...darkCalm.globals },
};
export const ScopeDialogDarkVivid: Story = {
  ...scopeDialog,
  globals: { ...scopeDialog.globals, ...darkVivid.globals },
};
export const EventScopeLightCalm: Story = {
  ...eventScope,
  globals: { ...eventScope.globals, ...lightCalm.globals },
};
export const EventScopeLightVivid: Story = {
  ...eventScope,
  globals: { ...eventScope.globals, ...lightVivid.globals },
};
export const EventScopeDarkCalm: Story = {
  ...eventScope,
  globals: { ...eventScope.globals, ...darkCalm.globals },
};
export const EventScopeDarkVivid: Story = {
  ...eventScope,
  globals: { ...eventScope.globals, ...darkVivid.globals },
};

export const AgendaFiltersOverlayLightCalm: Story = {
  ...agendaFiltersOverlay,
  globals: { ...agendaFiltersOverlay.globals, ...lightCalm.globals },
};
export const AgendaFiltersOverlayDarkVivid: Story = {
  ...agendaFiltersOverlay,
  globals: { ...agendaFiltersOverlay.globals, ...darkVivid.globals },
};
