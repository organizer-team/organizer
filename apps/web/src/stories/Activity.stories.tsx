import type { ActivityEntry } from '@organizer/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { sampleMe } from '../fixtures.ts';
import { ACTIVITY_PREFS_KEY, DEFAULT_ACTIVITY_FILTERS } from '../lib/activity.ts';
import { todayLocal } from '../lib/dates.ts';
import { addDays } from '../lib/time.ts';
import { ActivityPage } from '../pages/ActivityPage.tsx';
import { uuid } from '../test/para-fixtures.ts';
import { listRoutes, S } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, lightCalm } from './themes.ts';

// Activity (ADR-028, WActivity.dc.html, WActivityAll.dc.html) against the fake API.

const today = todayLocal();
const at = (day: number, hm: string) => new Date(`${addDays(today, day)}T${hm}`).toISOString();
const me = { id: sampleMe.id, name: 'Alex Morgan', avatarUrl: null };
const anna = { id: uuid(77), name: 'Anna Berg', avatarUrl: null };

const common = (n: number, when: string, who = me) => ({
  id: `r:${n}`,
  at: when,
  actors: [who],
  spaceId: S,
  spaceName: 'Family',
  undo: null,
  undoBlockedByLater: false as const,
});
const task = (n: number, title: string) => ({
  type: 'task' as const,
  id: uuid(3000 + n),
  title,
  state: 'live' as const,
});

const completions: ActivityEntry[] = [
  {
    ...common(1, at(0, '19:29')),
    id: `c:${uuid(6001)}`,
    kind: 'completion',
    target: task(1, 'Water the plants'),
    details: {
      isRoutine: true,
      dueDate: today,
      nextDueDate: addDays(today, 1),
      completionId: uuid(6001),
    },
    undo: { kind: 'routine', taskId: uuid(3001), completionId: uuid(6001), baseVersion: 7 },
  },
  {
    ...common(2, at(0, '12:10')),
    kind: 'completion',
    target: task(2, 'Call the bike shop'),
    details: { isRoutine: false, dueDate: null, nextDueDate: null },
    undo: { kind: 'task', taskId: uuid(3002), baseVersion: 3, status: 'todo' },
  },
  {
    ...common(3, at(0, '08:02')),
    id: `c:${uuid(6003)}`,
    kind: 'completion',
    target: task(1, 'Water the plants'),
    details: {
      isRoutine: true,
      dueDate: addDays(today, -1),
      nextDueDate: today,
      completionId: uuid(6003),
    },
    undoBlockedByLater: true,
  },
  {
    ...common(4, at(-1, '16:45')),
    kind: 'completion',
    target: task(4, 'Shortlist three flats'),
    details: { isRoutine: false, dueDate: null, nextDueDate: null },
  },
];

const others: ActivityEntry[] = [
  {
    ...common(10, at(0, '17:05'), anna),
    id: 'l:10',
    kind: 'link',
    target: { type: 'project', id: uuid(1001), title: 'Move to Rotterdam-Zuid', state: 'live' },
    details: {
      op: 'linked',
      owner: { type: 'project', id: uuid(1001), title: 'Move to Rotterdam-Zuid', state: 'live' },
      other: task(10, 'Book viewing at Hillevliet'),
    },
  },
  {
    ...common(11, at(0, '15:40'), anna),
    kind: 'edited',
    target: { type: 'event', id: uuid(5001), title: 'Lunch with Anna', state: 'live' },
    details: { changedFields: ['startLocal', 'endLocal', 'location'] },
  },
  {
    ...common(12, at(0, '11:02')),
    kind: 'created',
    target: { type: 'document', id: uuid(4001), title: 'Holiday packing list', state: 'live' },
    details: {},
  },
  {
    ...common(13, at(-1, '14:20'), anna),
    kind: 'trash',
    target: { type: 'document', id: uuid(4002), title: 'Old shopping list', state: 'trashed' },
    details: { op: 'trashed' },
  },
  {
    ...common(14, at(-3, '09:30')),
    kind: 'archive',
    target: { type: 'project', id: uuid(1002), title: 'Deleted', state: 'deleted' },
    details: { op: 'archived' },
  },
];

// a routine completion and its undo (the completion's own revision, then completion_undone)
const undone: ActivityEntry[] = [
  {
    ...common(20, at(0, '19:40')),
    kind: 'completion_undone',
    target: task(1, 'Water the plants'),
    details: { isRoutine: true, dueDate: today, completionId: null },
  },
  {
    ...common(21, at(0, '19:29')),
    kind: 'completion',
    target: task(1, 'Water the plants'),
    details: {
      isRoutine: true,
      dueDate: today,
      nextDueDate: addDays(today, 1),
      completionId: null,
    },
  },
];

const everything = [...completions, ...others].sort((a, b) => b.at.localeCompare(a.at));

function activityScreen(items: ActivityEntry[] | 'loading', all = false) {
  return () => (
    <StoryScreen
      path="/s/:spaceId/activity"
      url={`/s/${S}/activity`}
      element={<ActivityPage />}
      childRoutes={[{ path: 'tasks/:taskId', element: <TaskPanelRoute /> }]}
      storage={{
        [ACTIVITY_PREFS_KEY]: all
          ? {
              ...DEFAULT_ACTIVITY_FILTERS,
              who: 'everyone',
              types: ['completion', 'created', 'edited', 'link', 'trash', 'archive'],
            }
          : DEFAULT_ACTIVITY_FILTERS,
      }}
      api={storyApi(
        listRoutes({
          'GET /api/activity': items === 'loading' ? 'loading' : { items, nextCursor: null },
        }),
      )}
    />
  );
}

const meta: Meta = { title: 'Views/Activity' };
export default meta;
type Story = StoryObj;

const wide = { globals: { viewport: { value: 'w1440', isRotated: false } } };

export const Default: Story = {
  render: activityScreen(completions),
  ...wide,
  globals: { ...wide.globals, ...lightCalm.globals },
};
export const AllTypes: Story = {
  render: activityScreen(everything, true),
  ...wide,
  globals: { ...wide.globals, ...lightCalm.globals },
};
export const AllTypesDark: Story = {
  render: activityScreen(everything, true),
  ...wide,
  globals: { ...wide.globals, ...darkCalm.globals },
};
export const CompletionUndone: Story = {
  render: activityScreen(undone),
  ...wide,
  globals: { ...wide.globals, ...lightCalm.globals },
};
export const Empty: Story = {
  render: activityScreen([]),
  ...wide,
  globals: { ...wide.globals, ...lightCalm.globals },
};
export const Loading: Story = {
  render: activityScreen('loading'),
  ...wide,
  globals: { ...wide.globals, ...lightCalm.globals },
};
