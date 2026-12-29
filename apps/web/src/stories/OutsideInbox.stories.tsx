import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor, within } from 'storybook/test';
import { EscalateDialog } from '../components/item/EscalateDialog.tsx';
import { ItemHistory } from '../components/item/ItemHistory.tsx';
import { TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { clearToasts, showToast } from '../lib/toast.ts';
import { AreaPage, ProjectPage } from '../pages/ContainerPage.tsx';
import { tasksPrefsKey, TasksPage } from '../pages/TasksPage.tsx';
import {
  area,
  fullTask,
  plainArea,
  plainProject,
  project,
  taskEntry,
  uuid,
} from '../test/para-fixtures.ts';
import { listRoutes, S } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkVivid, lightCalm } from './themes.ts';

// Capture and classify outside the Inbox (docs/mockups/outside-inbox, capture-classify PR 13): one
// story per artboard (P13Markers … P13AreaStrip), each in light Calm and dark Vivid.

const page = <T,>(items: T[]) => ({ items, nextCursor: null });

const flat = project(1, { title: 'Move to the new flat', deadline: '2027-01-31' });
const tasks = [
  taskEntry(1, { title: 'Renew bike insurance', dueDate: '2027-01-02', home: 'inbox' }),
  taskEntry(2, {
    title: 'Pay the water bill',
    dueDate: '2027-01-02',
    links: [{ id: uuid(2002), title: 'Money', kind: 'area' }],
  }),
  taskEntry(3, {
    title: 'Book the van for the move',
    dueDate: '2027-01-05',
    home: 'inbox',
    links: [{ id: flat.id, title: flat.title, kind: 'project' }],
  }),
  taskEntry(4, { title: 'Return library books', dueDate: '2027-01-06' }),
];
const dentist = fullTask(
  taskEntry(5, {
    title: 'Dentist with Maya',
    dueDate: '2027-01-08',
    description: 'Ask about the braces follow-up. Bring the insurance card.',
  }),
);

const areaNames = [
  'Car',
  'Family',
  'Friends',
  'Garden',
  'Health',
  'Home',
  'Learning Spanish and preparing for the B2 exam in June',
  'Money',
  'Neighbourhood',
  'Side project',
  'Travel',
  'Work',
];
const areas = areaNames.map((title, i) => area(i + 1, { title }));

const linked = (n: number, type: string, title: string, over: Record<string, unknown> = {}) => ({
  linkId: uuid(7000 + n),
  position: `a${n}`,
  id: uuid(3100 + n),
  title,
  type,
  ...over,
});

const routes = listRoutes({
  'GET /api/spaces/:id/tasks': page(tasks),
  'GET /api/spaces/:id/areas': page(areas),
  'GET /api/tasks/:id': dentist,
  'GET /api/tasks/:id/links': {
    home: { type: 'tasks', folderPath: [] },
    projects: [],
    areas: [{ linkId: uuid(7200), position: 'a0', type: 'area', id: uuid(2005), title: 'Health' }],
  },
  'GET /api/tasks/:id/completions': page([]),
  'GET /api/projects/:id': plainProject(flat),
  'GET /api/projects/:id/links': {
    areas: [{ linkId: uuid(7100), position: 'a0', id: uuid(2006), title: 'Home', type: 'area' }],
    items: [
      linked(1, 'inbox', 'Ask the landlord about the parking spot', {
        home: 'inbox',
        firstLine: '',
      }),
      linked(2, 'inbox', 'Compare internet providers', { home: 'inbox', firstLine: '' }),
      linked(3, 'task', 'Book the van for the move', {
        home: 'inbox',
        status: 'todo',
        version: 1,
        dueDate: '2027-01-05',
        repeatRule: null,
        assigneeId: null,
      }),
      linked(4, 'task', 'Cancel the old electricity contract', {
        home: 'tasks',
        status: 'todo',
        version: 1,
        dueDate: '2027-01-15',
        repeatRule: null,
        assigneeId: null,
      }),
      linked(5, 'task', 'Pack the books', {
        home: 'tasks',
        status: 'todo',
        version: 1,
        dueDate: null,
        repeatRule: null,
        assigneeId: null,
      }),
      linked(6, 'document', 'Moving checklist', {
        home: 'resources',
        updatedAt: '2026-12-20T09:00:00.000Z',
      }),
      linked(7, 'document', 'Floor plan notes', {
        home: 'inbox',
        updatedAt: '2026-12-22T09:00:00.000Z',
      }),
      linked(8, 'event', 'Viewing with the landlord', {
        home: 'calendar',
        startsAt: '2027-01-07T10:00:00.000Z',
        endsAt: '2027-01-07T11:00:00.000Z',
        allDay: false,
        startDate: null,
      }),
    ],
    hiddenArchivedCount: 0,
  },
  'GET /api/areas/:id': plainArea(area(5, { title: 'Health' })),
  'GET /api/areas/:id/links': {
    projects: [],
    items: [
      linked(1, 'inbox', 'Ask about the braces follow-up', { home: 'inbox', firstLine: '' }),
      linked(2, 'inbox', '', { home: 'inbox', firstLine: 'https://example.com/sleep-study' }),
      linked(3, 'task', 'Book the dentist check-up', {
        home: 'inbox',
        status: 'todo',
        version: 1,
        dueDate: '2027-01-08',
        repeatRule: null,
        assigneeId: null,
      }),
      linked(4, 'task', 'Renew gym membership', {
        home: 'tasks',
        status: 'todo',
        version: 1,
        dueDate: '2027-01-31',
        repeatRule: null,
        assigneeId: null,
      }),
      linked(5, 'document', 'Allergy list', {
        home: 'resources',
        updatedAt: '2026-12-02T09:00:00.000Z',
      }),
      linked(6, 'event', 'Physio', {
        home: 'calendar',
        startsAt: '2027-01-07T10:00:00.000Z',
        endsAt: '2027-01-07T11:00:00.000Z',
        allDay: false,
        startDate: null,
      }),
    ],
    hiddenArchivedCount: 0,
  },
  'GET /api/items/:id/revisions': page(
    [
      [6, 'event', ['kind', 'allDay', 'startDate', 'endDate'], '2026-12-29T12:40:00Z'],
      [5, 'task', ['dueDate'], '2026-12-28T09:00:00Z'],
      [4, 'task', ['kind'], '2026-12-27T09:00:00Z'],
      [3, 'inbox', ['text'], '2026-12-27T08:00:00Z'],
      [1, 'inbox', [], '2026-12-26T08:00:00Z'],
    ].map(([version, entityKind, changedFields, createdAt]) => ({
      version,
      authorIds: [],
      changedFields,
      createdAt,
      kind: 'edit',
      entityKind,
    })),
  ),
});

const tasksAt =
  (url = `/s/${S}/tasks`) =>
  () => (
    <StoryScreen
      path="/s/:spaceId/tasks"
      url={url}
      element={<TasksPage />}
      api={storyApi(routes)}
      storage={{ [tasksPrefsKey(S)]: { sort: 'due', order: 'asc', view: 'compact' } }}
      childRoutes={[{ path: ':taskId', element: <TaskPanelRoute /> }]}
    />
  );

const meta: Meta = { title: 'Inbox/Outside the Inbox' };
export default meta;
type Story = StoryObj;

const light = (story: Story, params?: Story['parameters']): Story => ({
  ...story,
  globals: lightCalm.globals,
  parameters: params,
});
const dark = (story: Story, params?: Story['parameters']): Story => ({
  ...story,
  globals: darkVivid.globals,
  parameters: params,
});
/** An open Radix menu or dialog is modal: axe reports the page behind it. */
const modalA11y = {
  a11y: {
    config: {
      rules: [
        { id: 'region', enabled: false },
        { id: 'aria-hidden-focus', enabled: false },
      ],
    },
  },
};

/** P13Markers: "In Inbox" on configured, unsent tasks with a date. */
const markers: Story = {
  render: tasksAt(),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('link', { name: 'In Inbox: open Renew bike insurance in the Inbox' }),
    ).toBeVisible();
  },
};

/** P13ChangeType: a filed task's ⋯ menu with Change type › open. */
const changeType: Story = {
  render: tasksAt(`/s/${S}/tasks/${dentist.id}`),
  play: async ({ userEvent }) => {
    const sheet = await screen.findByRole('dialog', { name: 'Task details' });
    await userEvent.click(
      await within(sheet).findByRole('button', { name: 'Actions for Dentist with Maya' }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: /Change type/ }));
    await expect(await screen.findByText('It will move back to the Inbox')).toBeVisible();
  },
};

/** P13Moved: after a type change, the toast with Undo and Open. */
const moved: Story = {
  render: tasksAt(),
  play: async () => {
    clearToasts();
    showToast('“Dentist with Maya” is an event now and moved to the Inbox', {
      open: `/s/${S}/inbox/items/${dentist.id}`,
      action: { label: 'Undo', onClick: () => undefined },
      duration: 600000,
    });
    await waitFor(() =>
      expect(screen.getAllByText(/is an event now and moved to the Inbox/).at(-1)).toBeVisible(),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Open' }).at(-1)).toBeVisible(),
    );
  },
};

const escalateAt = (title: string) => () => (
  <StoryScreen
    path="/s/:spaceId/resources"
    url={`/s/${S}/resources`}
    element={
      <EscalateDialog
        open
        spaceId={S}
        to="project"
        item={{ type: 'document', title }}
        onClose={() => undefined}
        onSubmit={() => undefined}
      />
    }
    api={storyApi(routes)}
  />
);

/** P13Escalate: Create project from a document, two areas picked, the list open. */
const escalate: Story = {
  render: escalateAt('Move to the new flat'),
  play: async ({ userEvent }) => {
    const dialog = await screen.findByRole('dialog', { name: 'Create project from this' });
    await userEvent.click(await within(dialog).findByLabelText('Areas'));
    for (const name of ['Home', 'Money'])
      await userEvent.click(await screen.findByRole('checkbox', { name }));
    await expect(screen.getByRole('button', { name: 'Remove Money' })).toBeVisible();
  },
};

/** P13EscalateOverflow: many areas: the chips scroll after three lines, long names truncated. */
const escalateOverflow: Story = {
  render: escalateAt('Move to the new flat'),
  play: async ({ userEvent }) => {
    const dialog = await screen.findByRole('dialog', { name: 'Create project from this' });
    await userEvent.click(await within(dialog).findByLabelText('Areas'));
    for (const name of [
      'Home',
      'Money',
      'Health',
      'Work',
      'Family',
      'Garden',
      'Car',
      'Travel',
      'Learning Spanish and preparing for the B2 exam in June',
    ])
      await userEvent.click(await screen.findByRole('checkbox', { name }));
    await expect(await screen.findByText(/9 selected/)).toBeVisible();
  },
};

/** P13History: one numbering across kinds, "Type: Task → Event", "Restore as task". */
const history: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/inbox"
      url={`/s/${S}/inbox`}
      element={
        <div className="max-w-md rounded-xl border border-border-card bg-surface-raised p-5">
          <ItemHistory
            spaceId={S}
            item={{ id: dentist.id, type: 'event', version: 6 }}
            canRestore
            header={<h2 className="text-sm font-semibold text-heading">Version history</h2>}
          />
        </div>
      }
      api={storyApi(routes)}
    />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/^Type: Task → Event/)).toBeVisible();
    await expect(canvas.getAllByRole('button', { name: /^Restore as task/ })[0]).toBeVisible();
  },
};

/** P13ProjectInbox: the filter with counts, the Inbox group and the markers. */
const projectInbox: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/projects/:id"
      url={`/s/${S}/projects/${flat.id}`}
      element={<ProjectPage />}
      api={storyApi(routes)}
    />
  ),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Inbox · 2' })).toBeVisible();
  },
};

/** P13AreaStrip: the "Inbox · N" strip above the columns. */
const areaStrip: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/areas/:id"
      url={`/s/${S}/areas/${area(5).id}`}
      element={<AreaPage />}
      api={storyApi(routes)}
    />
  ),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Inbox · 2 not sorted yet' }),
    ).toBeVisible();
  },
};

export const P13MarkersLightCalm = light(markers);
export const P13MarkersDarkVivid = dark(markers);
export const P13ChangeTypeLightCalm = light(changeType, modalA11y);
export const P13ChangeTypeDarkVivid = dark(changeType, modalA11y);
export const P13MovedLightCalm = light(moved);
export const P13MovedDarkVivid = dark(moved);
export const P13EscalateLightCalm = light(escalate, modalA11y);
export const P13EscalateDarkVivid = dark(escalate, modalA11y);
export const P13EscalateOverflowLightCalm = light(escalateOverflow, modalA11y);
export const P13EscalateOverflowDarkVivid = dark(escalateOverflow, modalA11y);
export const P13HistoryLightCalm = light(history);
export const P13HistoryDarkVivid = dark(history);
export const P13ProjectInboxLightCalm = light(projectInbox);
export const P13ProjectInboxDarkVivid = dark(projectInbox);
export const P13AreaStripLightCalm = light(areaStrip);
export const P13AreaStripDarkVivid = dark(areaStrip);
