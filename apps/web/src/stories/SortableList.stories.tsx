import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { SortableList } from '../components/SortableList.tsx';

const meta: Meta = {
  title: 'UI/SortableList',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

interface DemoItem {
  id: string;
  title: string;
}

const INITIAL: DemoItem[] = [
  { id: '1', title: 'Draft architecture notes' },
  { id: '2', title: 'Review pull request' },
  { id: '3', title: 'Prepare sprint demo' },
  { id: '4', title: 'Send weekly summary' },
];

function SortableDemo({ enabled }: { enabled: boolean }) {
  const [items, setItems] = useState(INITIAL);
  const move = (id: string, toIndex: number) => {
    setItems((prev) => {
      const from = prev.findIndex((i) => i.id === id);
      if (from < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(toIndex, 0, moved!);
      return next;
    });
  };
  return (
    <div className="max-w-md bg-surface p-4">
      <SortableList
        aria-label="Sortable demo tasks"
        items={items}
        getId={(i) => i.id}
        getLabel={(i) => i.title}
        enabled={enabled}
        onMove={move}
        className="divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
        renderItem={(item, handle) => (
          <div className="flex items-center gap-2 px-3 py-2.5 text-sm text-ink">
            {handle}
            <span>{item.title}</span>
          </div>
        )}
      />
    </div>
  );
}

export const Enabled: Story = {
  render: () => <SortableDemo enabled />,
};

export const Disabled: Story = {
  render: () => <SortableDemo enabled={false} />,
};
