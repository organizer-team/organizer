import type { Meta, StoryObj } from '@storybook/react-vite';
import { Folder, Layers } from 'lucide-react';
import { useState } from 'react';
import { MultiPicker, type PickerOption } from '../components/ui/multi-picker.tsx';

const meta: Meta = {
  title: 'UI/MultiPicker',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

const OPTIONS: PickerOption[] = [
  {
    id: 'p1',
    title: 'Kitchen renovation',
    group: 'Projects',
    icon: <Folder aria-hidden="true" className="size-4 shrink-0 text-muted" />,
    hint: 'Due 14 Mar',
  },
  {
    id: 'p2',
    title: 'Summer trip to Lisbon',
    group: 'Projects',
    icon: <Folder aria-hidden="true" className="size-4 shrink-0 text-muted" />,
  },
  {
    id: 'a1',
    title: 'Home',
    group: 'Areas',
    icon: <Layers aria-hidden="true" className="size-4 shrink-0 text-muted" />,
  },
  {
    id: 'a2',
    title: 'Health & fitness',
    group: 'Areas',
    icon: <Layers aria-hidden="true" className="size-4 shrink-0 text-muted" />,
  },
  {
    id: 'a3',
    title: 'Personal finance and long-term planning',
    group: 'Areas',
    icon: <Layers aria-hidden="true" className="size-4 shrink-0 text-muted" />,
  },
];

function PickerDemo({ alwaysOpen = false }: { alwaysOpen?: boolean }) {
  const [selected, setSelected] = useState<string[]>(['p1', 'a1']);
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => (on ? [...prev, id] : prev.filter((x) => x !== id)));
  return (
    <div className="max-w-md bg-surface p-4">
      <MultiPicker
        label="Linked projects and areas"
        options={OPTIONS}
        selected={selected}
        onToggle={toggle}
        alwaysOpen={alwaysOpen}
        placeholder="Search projects or areas"
      />
    </div>
  );
}

export const AlwaysOpenGrouped: Story = {
  render: () => <PickerDemo alwaysOpen />,
};

export const ClosedWithChips: Story = {
  render: () => <PickerDemo />,
};

export const LoadingAndEmpty: Story = {
  render: () => (
    <div className="flex max-w-md flex-col gap-6 bg-surface p-4">
      <MultiPicker
        label="Loading picker"
        options={[]}
        selected={[]}
        onToggle={() => {}}
        alwaysOpen
        loading
      />
      <MultiPicker
        label="Empty picker"
        options={[]}
        selected={[]}
        onToggle={() => {}}
        alwaysOpen
        empty="No matching areas"
      />
    </div>
  ),
};
