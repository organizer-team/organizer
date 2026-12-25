import type { TaskListEntry, TaskStatus } from '@organizer/shared';
import { useId, useState, type FormEvent } from 'react';
import { todayLocal } from '../../lib/dates.ts';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';

export const statusLabels: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

/** Routine mode "Ask me": choose the next due date before completing (TK-10). */
export function AskDateDialog({
  task,
  onClose,
  onConfirm,
}: {
  task: Pick<TaskListEntry, 'id' | 'title'> | null;
  onClose: () => void;
  onConfirm: (nextDueDate: string | null) => void;
}) {
  const id = useId();
  const [date, setDate] = useState('');
  const close = () => {
    setDate('');
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onConfirm(date === '' ? null : date);
    setDate('');
  };
  return (
    <Modal
      open={task !== null}
      onOpenChange={(o) => !o && close()}
      title="Next due date"
      description={`When is “${task?.title ?? ''}” due next? Leave empty for no date.`}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <label htmlFor={id} className="text-sm font-medium">
          Next due date
        </label>
        <input
          id={id}
          type="date"
          value={date}
          min={todayLocal()}
          onChange={(e) => setDate(e.target.value)}
          className="rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-ink"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit">Complete</Button>
        </div>
      </form>
    </Modal>
  );
}
