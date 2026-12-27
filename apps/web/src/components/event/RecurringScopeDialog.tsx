import type { OccurrenceScope } from '../../api/events.ts';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';

const choices: { scope: OccurrenceScope; label: string }[] = [
  { scope: 'this', label: 'Only this event' },
  { scope: 'following', label: 'This and following' },
  { scope: 'all', label: 'All events' },
];

/**
 * A change (move, resize, a field in the event panel) or a delete of one occurrence of a recurring
 * event: which events (EV-06).
 */
export function RecurringScopeDialog({
  open,
  title,
  mode = 'change',
  allowThis = true,
  onChoose,
  onCancel,
}: {
  open: boolean;
  /** The event's title. */
  title: string;
  mode?: 'change' | 'delete';
  /** False: "Only this event" is not offered (location, repeat, all day cannot differ per event). */
  allowThis?: boolean;
  onChoose: (scope: OccurrenceScope) => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onCancel()}
      title={mode === 'delete' ? 'Delete a repeating event' : 'Change a repeating event'}
      description={`“${title}” repeats. Which events should ${mode === 'delete' ? 'be deleted' : 'change'}?`}
    >
      <div className="flex flex-col gap-2">
        {choices
          .filter((c) => allowThis || c.scope !== 'this')
          .map((c) => (
            <Button
              key={c.scope}
              variant={c.scope === (allowThis ? 'this' : 'following') ? 'primary' : 'secondary'}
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
