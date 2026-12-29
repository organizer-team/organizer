import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen as page, within } from 'storybook/test';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';
import { tasksPrefsKey, TasksPage } from '../pages/TasksPage.tsx';
import { listRoutes, S } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { modalA11y } from './a11y.ts';
import { narrowScreen } from './narrow.tsx';
import { StoryScreen } from './StoryScreen.tsx';

const screen = (view: 'compact' | 'descriptions') => () => (
  <StoryScreen
    path="/s/:spaceId/tasks"
    url={`/s/${S}/tasks`}
    element={<TasksPage />}
    api={storyApi(listRoutes())}
    storage={{ [tasksPrefsKey(S)]: { sort: 'due', order: 'asc', view } }}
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
    await userEvent.click(canvas.getByRole('button', { name: 'Status' }));
    await userEvent.click(await page.findByRole('menuitemcheckbox', { name: 'To do' }));
    await userEvent.keyboard('{Escape}');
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

/** Below 600 px (2026-12-29): one Filters button with the active chips; its bottom sheet open. */
const narrowFilters: Story = {
  ...narrowScreen,
  render: screen('compact'),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Filters' }));
    const sheet = await page.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(sheet).getByRole('button', { name: /^Overdue/ }));
    await expect(within(sheet).getByRole('button', { name: /^Overdue/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  },
  // the open sheet is modal
  parameters: modalA11y,
};
export const NarrowFiltersLightCalm: Story = {
  ...narrowFilters,
  globals: { ...narrowFilters.globals, ...lightCalm.globals },
};
export const NarrowFiltersDarkVivid: Story = {
  ...narrowFilters,
  globals: { ...narrowFilters.globals, ...darkVivid.globals },
};
