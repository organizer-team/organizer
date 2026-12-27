import type { Meta, StoryObj } from '@storybook/react-vite';
import { Repeat } from 'lucide-react';
import type { ReactNode } from 'react';
import { LastDoneLine } from '../components/task/TaskPanel.tsx';
import { UndoCompletionMark } from '../pages/AgendaPage.tsx';

// Undo of a routine completion: the Agenda completion row's check mark and the task panel's
// "Last done" line (undoable, and changed since).

const meta: Meta = {
  title: 'Tasks/Undo completion',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();

function Row({ undoable }: { undoable: boolean | null }) {
  return (
    <ul className="w-[560px] rounded-lg border border-border bg-surface">
      <li className="flex min-h-[50px] items-center gap-3.5 px-4 py-2">
        <span className="w-[92px] shrink-0" />
        <span className="flex w-[18px] shrink-0 justify-center">
          <UndoCompletionMark title="Water the plants" undoable={undoable} onUndo={() => {}} />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate text-[15px] text-muted line-through">
            Water the plants
          </span>
          <Repeat role="img" aria-label="Repeats" className="size-3.5 shrink-0 text-muted" />
        </span>
        <span className="shrink-0 text-right text-[13px] text-muted">Done 08:30 by you</span>
      </li>
    </ul>
  );
}

export const RowUndoable: Story = { name: 'Agenda row: undoable', render: () => <Row undoable /> };
export const RowNotKnownYet: Story = {
  name: 'Agenda row: before hover',
  render: () => <Row undoable={null} />,
};
export const RowNotUndoable: Story = {
  name: 'Agenda row: changed since',
  render: () => <Row undoable={false} />,
};

const panelBox = (child: ReactNode) => (
  <div className="w-[480px] rounded-lg border border-border bg-surface p-4">{child}</div>
);

export const PanelUndoable: Story = {
  name: 'Panel line: undoable',
  render: () =>
    panelBox(<LastDoneLine completedAt={twoHoursAgo} by="you" undoable onUndo={() => {}} />),
};
export const PanelNotUndoable: Story = {
  name: 'Panel line: changed since',
  render: () =>
    panelBox(
      <LastDoneLine completedAt={twoHoursAgo} by="Sam Lee" undoable={false} onUndo={() => {}} />,
    ),
};
export const PanelViewer: Story = {
  name: 'Panel line: viewer',
  render: () => panelBox(<LastDoneLine completedAt={twoHoursAgo} by="Sam Lee" undoable />),
};
