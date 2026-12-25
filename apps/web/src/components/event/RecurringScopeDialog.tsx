import type { OccurrenceScope } from '../../api/events.ts';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';

const choices: { scope: OccurrenceScope; label: string }[] = [
  { scope: 'this', label: 'Only this event' },
  { scope: 'following', label: 'This and following' },
  { scope: 'all', label: 'All events' },
];

/** Moving or resizing one occurrence of a recurring event: which events change (EV-06). */
export function RecurringScopeDialog({
  open,
  title,
  onChoose,
  onCancel,
}: {
  open: boolean;
  /** The event's title. */
  title: string;
  onChoose: (scope: OccurrenceScope) => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onCancel()}
      title="Change a repeating event"
      description={`“${title}” repeats. Which events should change?`}
    >
      <div className="flex flex-col gap-2">
        {choices.map((c) => (
          <Button
            key={c.scope}
            variant={c.scope === 'this' ? 'default' : 'outline'}
            onClick={() => onChoose(c.scope)}
          >
            {c.label}
          </Button>
        ))}
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}
