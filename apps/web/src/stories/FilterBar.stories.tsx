import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { screen as page } from 'storybook/test';
import { FilterBar, showResults, type FilterSection } from '../components/ui/filter-sheet.tsx';

const meta: Meta = {
  title: 'UI/FilterBar',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

function FilterBarDemo() {
  const [sort, setSort] = useState('due');
  const [statuses, setStatuses] = useState<string[]>(['todo', 'in_progress']);
  const [overdue, setOverdue] = useState(true);
  const [today, setToday] = useState(false);

  const sections: FilterSection[] = [
    {
      kind: 'choice',
      id: 'sort',
      label: 'Sort by',
      value: sort,
      defaultValue: 'due',
      onChange: setSort,
      options: [
        { value: 'due', label: 'Due date' },
        { value: 'title', label: 'Title' },
        { value: 'updated', label: 'Last updated' },
      ],
    },
    {
      kind: 'multi',
      id: 'status',
      label: 'Status',
      selected: statuses,
      onChange: setStatuses,
      options: [
        { value: 'todo', label: 'To do' },
        { value: 'in_progress', label: 'In progress' },
        { value: 'done', label: 'Done' },
      ],
    },
    {
      kind: 'toggles',
      id: 'quick',
      label: 'Quick filters',
      items: [
        { id: 'overdue', label: 'Overdue', on: overdue, onChange: setOverdue, count: 3 },
        { id: 'today', label: 'Today', on: today, onChange: setToday, count: 5 },
      ],
    },
  ];

  const reset = () => {
    setSort('due');
    setStatuses([]);
    setOverdue(false);
    setToday(false);
  };

  return (
    <div className="bg-surface p-4">
      <FilterBar
        sections={sections}
        onReset={reset}
        resultLabel={showResults(12, ['task', 'tasks'])}
      />
    </div>
  );
}

export const WithActiveChips: Story = {
  render: () => <FilterBarDemo />,
};

export const SheetOpen: Story = {
  render: () => <FilterBarDemo />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Filters/ }));
    await page.findByRole('button', { name: 'Show 12 tasks' });
  },
};
