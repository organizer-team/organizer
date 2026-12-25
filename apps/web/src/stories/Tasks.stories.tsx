import type { Meta, StoryObj } from '@storybook/react-vite';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';
import { TASKS_PREFS_KEY, TasksPage } from '../pages/TasksPage.tsx';
import { listRoutes, S } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';

const screen = (view: 'compact' | 'descriptions') => () => (
  <StoryScreen
    path="/s/:spaceId/tasks"
    url={`/s/${S}/tasks`}
    element={<TasksPage />}
    api={storyApi(listRoutes())}
    storage={{ [TASKS_PREFS_KEY]: { sort: 'due', order: 'asc', hideDone: false, view } }}
  />
);

const meta: Meta = { title: 'Lists/Tasks' };
export default meta;
type Story = StoryObj;

const groups: Story = { render: screen('compact') };
const descriptions: Story = { render: screen('descriptions') };
const filters: Story = {
  render: screen('compact'),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Overdue' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Assigned to me' }));
  },
};

export const GroupsLightCalm: Story = { ...groups, ...lightCalm };
export const GroupsLightVivid: Story = { ...groups, ...lightVivid };
export const GroupsDarkCalm: Story = { ...groups, ...darkCalm };
export const GroupsDarkVivid: Story = { ...groups, ...darkVivid };
export const DescriptionsLightCalm: Story = { ...descriptions, ...lightCalm };
export const DescriptionsLightVivid: Story = { ...descriptions, ...lightVivid };
export const DescriptionsDarkCalm: Story = { ...descriptions, ...darkCalm };
export const DescriptionsDarkVivid: Story = { ...descriptions, ...darkVivid };
export const FiltersLightCalm: Story = { ...filters, ...lightCalm };
export const FiltersLightVivid: Story = { ...filters, ...lightVivid };
export const FiltersDarkCalm: Story = { ...filters, ...darkCalm };
export const FiltersDarkVivid: Story = { ...filters, ...darkVivid };
