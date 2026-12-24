import { useId, useState, type FormEvent } from 'react';
import { Modal } from './ui/dialog.tsx';
import { Button } from './ui/button.tsx';

/** Client check of a space name (the API: 1–100 characters after trimming). */
export function spaceNameError(name: string): string | null {
  const n = [...name.trim()].length;
  if (n === 0) return 'Enter a name.';
  if (n > 100) return 'Use at most 100 characters.';
  return null;
}

export interface CreateSpaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Creates the space with the trimmed name. */
  onSubmit: (name: string) => void;
  pending?: boolean;
  /** A server error to show. */
  error?: string | null;
}

/** SP-01: a name field; "Create" posts it. The form state starts afresh at every opening. */
export function CreateSpaceDialog({ open, onOpenChange, ...rest }: CreateSpaceDialogProps) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Create space">
      <CreateSpaceForm onCancel={() => onOpenChange(false)} {...rest} />
    </Modal>
  );
}

function CreateSpaceForm({
  onSubmit,
  onCancel,
  pending = false,
  error = null,
}: Omit<CreateSpaceDialogProps, 'open' | 'onOpenChange'> & { onCancel: () => void }) {
  const id = useId();
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const invalid = spaceNameError(name);
  const shown = (touched && invalid) || error;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid || pending) return;
    onSubmit(name.trim());
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-name`} className="text-sm font-medium">
          Name
        </label>
        <input
          id={`${id}-name`}
          value={name}
          autoFocus
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={shown ? true : undefined}
          aria-describedby={shown ? `${id}-error` : undefined}
          className="h-11 rounded-md border border-border-strong bg-surface px-3 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        />
        {shown && (
          <p id={`${id}-error`} role="alert" className="text-sm text-danger">
            {shown}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? 'Creating…' : 'Create'}
        </Button>
      </div>
    </form>
  );
}
