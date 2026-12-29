import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { screen } from 'storybook/test';
import { RepeatEditor } from '../components/task/RepeatEditor.tsx';
import { TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import { personalSpace, sampleMe, sampleSpaces } from '../fixtures.ts';
import { TasksPage } from '../pages/TasksPage.tsx';
import { fullTask, uuid } from '../test/para-fixtures.ts';
import { listRoutes, S, sampleAreas, sampleProjects, sampleTasks } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// The task card (plan section 5, step 4): panel states, repeat and link editors, quick add.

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

const base = fullTask(sampleTasks[1]!, {
  description: 'Two sockets and the ceiling light.\nQuote: https://example.com/quote',
  assigneeId: uuid(77),
  createdBy: sampleMe.id,
  updatedBy: uuid(77),
});
const routine = fullTask(sampleTasks[2]!, {
  repeatRule: 'FREQ=MONTHLY;BYDAY=3FR',
  repeatMode: 'ask',
  dueDate: '2030-01-18',
});
const done = fullTask(sampleTasks[4]!, { completedAt: '2026-12-01T10:00:00.000Z' });

const taskLinks = {
  home: { type: 'tasks', folderPath: [] },
  projects: [
    {
      linkId: uuid(7001),
      position: 'a0',
      id: sampleProjects[0]!.id,
      title: sampleProjects[0]!.title,
      type: 'project',
      status: 'active',
      archived: false,
    },
  ],
  areas: [],
};

function panelScreen(
  task: ReturnType<typeof fullTask> | 'missing',
  opts: { spaceId?: string; saving?: boolean } = {},
) {
  const spaceId = opts.spaceId ?? S;
  const id = task === 'missing' ? uuid(3999) : task.id;
  return () => (
    <StoryScreen
      path="/s/:spaceId/tasks"
      url={`/s/${spaceId}/tasks/${id}`}
      element={<TasksPage />}
      childRoutes={[{ path: ':taskId', element: <TaskPanelRoute /> }]}
      api={storyApi(
        listRoutes({
          'GET /api/spaces/:id/members': members,
          'GET /api/tasks/:id/links': taskLinks,
          'GET /api/tasks/:id': task === 'missing' ? 'not_found' : { ...task, spaceId },
          'PATCH /api/tasks/:id': opts.saving ? 'loading' : task === 'missing' ? {} : task,
          'POST /api/items/resolve': { items: [{ id, status: 'purged' }] },
          'GET /api/tasks/:id/revisions': {
            items: [
              {
                version: 2,
                authorIds: [sampleMe.id],
                changedFields: ['dueDate'],
                createdAt: '2026-12-20T10:00:00Z',
                kind: 'edit',
                entityKind: 'task',
              },
              {
                version: 1,
                authorIds: [sampleMe.id],
                changedFields: [],
                createdAt: '2026-12-12T10:00:00Z',
                kind: 'edit',
                entityKind: 'task',
              },
            ],
            nextCursor: null,
          },
        }),
      )}
    />
  );
}

const meta: Meta = { title: 'Tasks/Task card' };
export default meta;
type Story = StoryObj;

const wide = { globals: { viewport: { value: 'w1440', isRotated: false } } };

const normal: Story = { render: panelScreen(base), ...wide };
const routineStory: Story = { render: panelScreen(routine), ...wide };
const doneStory: Story = { render: panelScreen(done), ...wide };
const viewer: Story = {
  render: panelScreen(base, { spaceId: sampleSpaces[2]!.id }),
  ...wide,
};
const notFound: Story = { render: panelScreen('missing'), ...wide };
const saving: Story = {
  render: panelScreen(base, { saving: true }),
  ...wide,
  // the sheet is in a portal (outside the canvas)
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Edit description' }));
    await userEvent.type(screen.getByLabelText('Description'), ' More.');
    await userEvent.tab();
  },
};
const narrow: Story = {
  render: panelScreen(base),
  globals: { viewport: { value: 'w720', isRotated: false } },
};
const linkEditor: Story = {
  render: panelScreen(base),
  ...wide,
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Edit link' }));
    await screen.findByRole('dialog', { name: 'Link to project or area' });
    await screen.findByRole('checkbox', { name: new RegExp(sampleAreas[0]!.title) });
  },
};
/** The sheet header's History: the task's revisions in place of the fields. */
const history: Story = {
  render: panelScreen(base),
  ...wide,
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'History' }));
    await screen.findByRole('region', { name: 'Task history' });
  },
};
/** The repeat editor as a popover anchored to the Repeat field of the sheet. */
const repeatPopover: Story = {
  render: panelScreen(base),
  ...wide,
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole('button', { name: /^Repeat: / }));
    await screen.findByRole('dialog', { name: 'Repeat' });
  },
};

function RepeatStory({ rule }: { rule: string | null }) {
  const [last, setLast] = useState('');
  return (
    <main className="min-h-dvh bg-surface p-6 text-ink">
      <div className="max-w-md rounded-lg border border-border bg-surface-raised p-4">
        <RepeatEditor
          task={{ repeatRule: rule, repeatMode: 'by_schedule', dueDate: '2030-01-18' }}
          today="2030-01-01"
          onBack={() => setLast('back')}
          onDone={(r) => setLast(JSON.stringify(r))}
        />
      </div>
      <p className="mt-2 text-xs text-muted">{last}</p>
    </main>
  );
}
const repeatWeekly: Story = { render: () => <RepeatStory rule="FREQ=WEEKLY;BYDAY=MO,WE" /> };
const repeatMonthly: Story = {
  render: () => <RepeatStory rule="FREQ=MONTHLY;BYDAY=3FR;COUNT=6" />,
};
const repeatCustom: Story = {
  render: () => <RepeatStory rule="FREQ=DAILY;INTERVAL=3;UNTIL=20300301" />,
};

const quickAdd: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/tasks"
      url={`/s/${personalSpace.id}/tasks`}
      element={
        <div className="max-w-lg">
          <QuickAddTask spaceId={personalSpace.id} onOpen={() => undefined} />
        </div>
      }
      api={storyApi(listRoutes())}
    />
  ),
};

export const NormalLightCalm: Story = {
  ...normal,
  globals: { ...normal.globals, ...lightCalm.globals },
};
export const NormalLightVivid: Story = {
  ...normal,
  globals: { ...normal.globals, ...lightVivid.globals },
};
export const NormalDarkCalm: Story = {
  ...normal,
  globals: { ...normal.globals, ...darkCalm.globals },
};
export const NormalDarkVivid: Story = {
  ...normal,
  globals: { ...normal.globals, ...darkVivid.globals },
};
export const RoutineLightCalm: Story = {
  ...routineStory,
  globals: { ...routineStory.globals, ...lightCalm.globals },
};
export const RoutineLightVivid: Story = {
  ...routineStory,
  globals: { ...routineStory.globals, ...lightVivid.globals },
};
export const RoutineDarkCalm: Story = {
  ...routineStory,
  globals: { ...routineStory.globals, ...darkCalm.globals },
};
export const RoutineDarkVivid: Story = {
  ...routineStory,
  globals: { ...routineStory.globals, ...darkVivid.globals },
};
export const DoneLightCalm: Story = {
  ...doneStory,
  globals: { ...doneStory.globals, ...lightCalm.globals },
};
export const DoneLightVivid: Story = {
  ...doneStory,
  globals: { ...doneStory.globals, ...lightVivid.globals },
};
export const DoneDarkCalm: Story = {
  ...doneStory,
  globals: { ...doneStory.globals, ...darkCalm.globals },
};
export const DoneDarkVivid: Story = {
  ...doneStory,
  globals: { ...doneStory.globals, ...darkVivid.globals },
};
export const ViewerLightCalm: Story = {
  ...viewer,
  globals: { ...viewer.globals, ...lightCalm.globals },
};
export const ViewerLightVivid: Story = {
  ...viewer,
  globals: { ...viewer.globals, ...lightVivid.globals },
};
export const ViewerDarkCalm: Story = {
  ...viewer,
  globals: { ...viewer.globals, ...darkCalm.globals },
};
export const ViewerDarkVivid: Story = {
  ...viewer,
  globals: { ...viewer.globals, ...darkVivid.globals },
};
export const NotFoundLightCalm: Story = {
  ...notFound,
  globals: { ...notFound.globals, ...lightCalm.globals },
};
export const NotFoundLightVivid: Story = {
  ...notFound,
  globals: { ...notFound.globals, ...lightVivid.globals },
};
export const NotFoundDarkCalm: Story = {
  ...notFound,
  globals: { ...notFound.globals, ...darkCalm.globals },
};
export const NotFoundDarkVivid: Story = {
  ...notFound,
  globals: { ...notFound.globals, ...darkVivid.globals },
};
export const SavingLightCalm: Story = {
  ...saving,
  globals: { ...saving.globals, ...lightCalm.globals },
};
export const SavingLightVivid: Story = {
  ...saving,
  globals: { ...saving.globals, ...lightVivid.globals },
};
export const SavingDarkCalm: Story = {
  ...saving,
  globals: { ...saving.globals, ...darkCalm.globals },
};
export const SavingDarkVivid: Story = {
  ...saving,
  globals: { ...saving.globals, ...darkVivid.globals },
};
export const NarrowLightCalm: Story = {
  ...narrow,
  globals: { ...narrow.globals, ...lightCalm.globals },
};
export const NarrowLightVivid: Story = {
  ...narrow,
  globals: { ...narrow.globals, ...lightVivid.globals },
};
export const NarrowDarkCalm: Story = {
  ...narrow,
  globals: { ...narrow.globals, ...darkCalm.globals },
};
export const NarrowDarkVivid: Story = {
  ...narrow,
  globals: { ...narrow.globals, ...darkVivid.globals },
};
export const LinkEditorLightCalm: Story = {
  ...linkEditor,
  globals: { ...linkEditor.globals, ...lightCalm.globals },
};
export const LinkEditorLightVivid: Story = {
  ...linkEditor,
  globals: { ...linkEditor.globals, ...lightVivid.globals },
};
export const LinkEditorDarkCalm: Story = {
  ...linkEditor,
  globals: { ...linkEditor.globals, ...darkCalm.globals },
};
export const LinkEditorDarkVivid: Story = {
  ...linkEditor,
  globals: { ...linkEditor.globals, ...darkVivid.globals },
};
export const RepeatWeeklyLightCalm: Story = { ...repeatWeekly, ...lightCalm };
export const RepeatWeeklyLightVivid: Story = { ...repeatWeekly, ...lightVivid };
export const RepeatWeeklyDarkCalm: Story = { ...repeatWeekly, ...darkCalm };
export const RepeatWeeklyDarkVivid: Story = { ...repeatWeekly, ...darkVivid };
export const RepeatMonthlyLightCalm: Story = { ...repeatMonthly, ...lightCalm };
export const RepeatMonthlyLightVivid: Story = { ...repeatMonthly, ...lightVivid };
export const RepeatMonthlyDarkCalm: Story = { ...repeatMonthly, ...darkCalm };
export const RepeatMonthlyDarkVivid: Story = { ...repeatMonthly, ...darkVivid };
export const RepeatCustomLightCalm: Story = { ...repeatCustom, ...lightCalm };
export const RepeatCustomLightVivid: Story = { ...repeatCustom, ...lightVivid };
export const RepeatCustomDarkCalm: Story = { ...repeatCustom, ...darkCalm };
export const RepeatCustomDarkVivid: Story = { ...repeatCustom, ...darkVivid };
export const QuickAddLightCalm: Story = { ...quickAdd, ...lightCalm };
export const QuickAddLightVivid: Story = { ...quickAdd, ...lightVivid };
export const QuickAddDarkCalm: Story = { ...quickAdd, ...darkCalm };
export const QuickAddDarkVivid: Story = { ...quickAdd, ...darkVivid };
export const RepeatPopoverLightCalm: Story = {
  ...repeatPopover,
  globals: { ...repeatPopover.globals, ...lightCalm.globals },
};
export const RepeatPopoverLightVivid: Story = {
  ...repeatPopover,
  globals: { ...repeatPopover.globals, ...lightVivid.globals },
};
export const RepeatPopoverDarkCalm: Story = {
  ...repeatPopover,
  globals: { ...repeatPopover.globals, ...darkCalm.globals },
};
export const RepeatPopoverDarkVivid: Story = {
  ...repeatPopover,
  globals: { ...repeatPopover.globals, ...darkVivid.globals },
};
export const HistoryLightCalm: Story = {
  ...history,
  globals: { ...history.globals, ...lightCalm.globals },
};
export const HistoryDarkVivid: Story = {
  ...history,
  globals: { ...history.globals, ...darkVivid.globals },
};
