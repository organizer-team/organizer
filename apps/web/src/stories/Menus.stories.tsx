import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { screen as page } from 'storybook/test';
import { FilterMenu, SortMenu } from '../components/ui/menus.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

type Sort = 'due' | 'title';
const sortLabels: Record<Sort, string> = { due: 'Due date', title: 'Title' };

function SortDemo() {
  const [sort, setSort] = useState<Sort>('due');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  return (
    <div className="bg-surface p-4">
      <SortMenu
        sorts={['due', 'title']}
        labels={sortLabels}
        value={sort}
        onSort={setSort}
        direction={{
          value: order,
          labels: { asc: 'Soonest', desc: 'Latest' },
          onChange: setOrder,
        }}
      />
    </div>
  );
}

function FilterDemo() {
  const [selected, setSelected] = useState<string[]>(['me']);
  return (
    <div className="bg-surface p-4">
      <FilterMenu
        name="Assignee"
        multiple
        options={[
          { value: 'me', label: 'Me' },
          { value: 'none', label: 'Unassigned' },
          { value: 'former', label: 'Former members' },
        ]}
        selected={selected}
        onChange={setSelected}
      />
    </div>
  );
}

/**
 * The open menu is modal (Radix): the page behind it is aria-hidden while focus stays in the menu,
 * which axe reports as aria-hidden-focus for the trigger behind it; only that rule is off here
 * (as in Sidebar.stories.tsx).
 */
const meta: Meta = {
  title: 'UI/Menus',
  parameters: {
    layout: 'padded',
    a11y: {
      config: {
        rules: [
          { id: 'region', enabled: false },
          { id: 'aria-hidden-focus', enabled: false },
        ],
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const sortOpen: Story = {
  render: () => <SortDemo />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Sort/ }));
    await page.findByRole('menuitemradio', { name: 'Title' });
  },
};
const filterOpen: Story = {
  render: () => <FilterDemo />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Assignee/ }));
    await page.findByRole('menuitemcheckbox', { name: 'Me' });
  },
};

export const SortOpenLightCalm: Story = { ...sortOpen, ...lightCalm };
export const SortOpenLightVivid: Story = { ...sortOpen, ...lightVivid };
export const SortOpenDarkCalm: Story = { ...sortOpen, ...darkCalm };
export const SortOpenDarkVivid: Story = { ...sortOpen, ...darkVivid };
export const FilterOpenLightCalm: Story = { ...filterOpen, ...lightCalm };
export const FilterOpenLightVivid: Story = { ...filterOpen, ...lightVivid };
export const FilterOpenDarkCalm: Story = { ...filterOpen, ...darkCalm };
export const FilterOpenDarkVivid: Story = { ...filterOpen, ...darkVivid };
