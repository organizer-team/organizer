import { Plus } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import type { Task } from '@organizer/shared';
import { useNarrow } from '../../lib/breakpoint.ts';
import { TITLE_MAX, useCreateTask, type CreateTaskInput } from '../../api/task.ts';
import { Button } from '../ui/button.tsx';
import { TextInput } from '../ui/field.tsx';

/**
 * The shared "+ Add task" row (Tasks, project and area pages; the Inbox later): Enter creates the task
 * and clears the row for the next one; Shift+Enter or "Open" creates it and opens its panel. The new
 * task appears at once (optimistic) and is rolled back with the toast on error (the text comes back).
 * `defaults` are the context's: a project/area page links it (`linkTo`), Tasks with Today sets the
 * due date; none: the API's default place (the Inbox).
 */
export function QuickAddTask({
  spaceId,
  defaults = {},
  onOpen,
  label = 'Add task',
}: {
  spaceId: string;
  defaults?: Omit<CreateTaskInput, 'title'>;
  /** Opens the panel of the created task. */
  onOpen: (task: Task) => void;
  label?: string;
}) {
  const id = useId();
  const create = useCreateTask(spaceId);
  const [text, setText] = useState('');
  // narrow screens drop "Open" (it was cut); Shift+Enter and tapping the new row still open it
  const narrow = useNarrow();

  const submit = (open: boolean) => {
    const title = text.trim();
    if (!title) return;
    setText('');
    create.mutate(
      { title, ...defaults },
      {
        onSuccess: (task) => {
          if (open) onOpen(task);
        },
        onError: () => setText((t) => (t === '' ? title : t)),
      },
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    submit(e.shiftKey);
  };

  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Plus aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <TextInput
        id={id}
        value={text}
        placeholder={narrow ? label : `${label} (Enter, Shift+Enter to open)`}
        maxLength={TITLE_MAX}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        className="min-w-0 flex-1"
      />
      {!narrow && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={text.trim() === ''}
          onClick={() => submit(true)}
        >
          Open
        </Button>
      )}
    </div>
  );
}
