import type { Task } from '@organizer/shared';
import { ItemHistory } from '../item/ItemHistory.tsx';
import { Button } from '../ui/button.tsx';

/**
 * The task's version history (TaskDetail.dc.html "History", P13History): every kind the item had,
 * one numbering, newest first with "Load more"; editors and owners restore an older version (a
 * version of another kind: "Restore as <kind>", into the Inbox).
 */
export function TaskHistory({
  task,
  canRestore,
  onBack,
}: {
  task: Task;
  canRestore: boolean;
  onBack: () => void;
}) {
  return (
    <ItemHistory
      spaceId={task.spaceId}
      item={{ id: task.id, type: 'task', version: task.version }}
      canRestore={canRestore}
      label="Task history"
      onRestored={onBack}
      header={
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-heading">History</h2>
          <Button variant="secondary" size="sm" onClick={onBack}>
            Back to task
          </Button>
        </div>
      }
    />
  );
}
