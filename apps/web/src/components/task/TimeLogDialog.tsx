import type { TaskCompletionEntry } from '@organizer/shared';
import { useId, useState } from 'react';
import { formatDateTime, useDateTimeFormat } from '../../lib/dates.ts';
import {
  calcDurationSeconds,
  calcEndedAt,
  calcStartedAt,
  fromLocalDateTimeInput,
  toLocalDateTimeInput,
} from '../../lib/time-log-calc.ts';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';
import { TextArea, TextInput } from '../ui/field.tsx';
import { Select } from '../ui/select.tsx';

export interface TimeLogSubmitValues {
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  note: string;
  completionId?: string | null;
}

export interface TimeLogInitialValues {
  startedAt?: string;
  endedAt?: string;
  durationSeconds?: number;
  note?: string;
  completionId?: string | null;
}

function computeDefaults(initial?: TimeLogInitialValues) {
  const now = new Date();
  const defaultEndIso = initial?.endedAt ?? now.toISOString();
  const defaultDurationSec =
    initial?.durationSeconds ??
    (initial?.startedAt && initial?.endedAt
      ? (calcDurationSeconds(initial.startedAt, initial.endedAt) ?? 1800)
      : 1800);
  const defaultStartIso =
    initial?.startedAt ??
    calcStartedAt(defaultEndIso, defaultDurationSec) ??
    new Date(now.getTime() - 1800 * 1000).toISOString();

  return {
    startInput: toLocalDateTimeInput(defaultStartIso),
    endInput: toLocalDateTimeInput(defaultEndIso),
    durationMinutes: String(Math.max(1, Math.round(defaultDurationSec / 60))),
    note: initial?.note ?? '',
  };
}

function TimeLogForm({
  mode,
  initial,
  completions,
  busy,
  onSave,
  onSkip,
  onClose,
}: {
  mode: 'create' | 'edit' | 'complete';
  initial?: TimeLogInitialValues;
  completions?: TaskCompletionEntry[];
  busy: boolean;
  onSave: (values: TimeLogSubmitValues) => void | Promise<void>;
  onSkip?: () => void | Promise<void>;
  onClose: () => void;
}) {
  useDateTimeFormat();
  const startId = useId();
  const endId = useId();
  const durationId = useId();
  const completionSelectId = useId();
  const noteId = useId();

  const [defaults] = useState(() => computeDefaults(initial));
  const [startInput, setStartInput] = useState(defaults.startInput);
  const [endInput, setEndInput] = useState(defaults.endInput);
  const [durationMinutes, setDurationMinutes] = useState(defaults.durationMinutes);
  const [completionId, setCompletionId] = useState<string>(initial?.completionId ?? '');
  const [note, setNote] = useState(defaults.note);
  const [error, setError] = useState<string | null>(null);

  const handleStartChange = (nextStart: string) => {
    setStartInput(nextStart);
    setError(null);
    const startIso = fromLocalDateTimeInput(nextStart);
    const endIso = fromLocalDateTimeInput(endInput);
    if (startIso && endIso) {
      const sec = calcDurationSeconds(startIso, endIso);
      if (sec !== null) {
        setDurationMinutes(String(Math.max(1, Math.round(sec / 60))));
        return;
      }
    }
    const mins = Number(durationMinutes);
    if (startIso && Number.isFinite(mins) && mins > 0) {
      const nextEnd = calcEndedAt(startIso, Math.round(mins * 60));
      if (nextEnd) setEndInput(toLocalDateTimeInput(nextEnd));
    }
  };

  const handleEndChange = (nextEnd: string) => {
    setEndInput(nextEnd);
    setError(null);
    const startIso = fromLocalDateTimeInput(startInput);
    const endIso = fromLocalDateTimeInput(nextEnd);
    if (startIso && endIso) {
      const sec = calcDurationSeconds(startIso, endIso);
      if (sec !== null) {
        setDurationMinutes(String(Math.max(1, Math.round(sec / 60))));
        return;
      }
    }
    const mins = Number(durationMinutes);
    if (endIso && Number.isFinite(mins) && mins > 0) {
      const nextStart = calcStartedAt(endIso, Math.round(mins * 60));
      if (nextStart) setStartInput(toLocalDateTimeInput(nextStart));
    }
  };

  const handleDurationChange = (nextDur: string) => {
    setDurationMinutes(nextDur);
    setError(null);
    const mins = Number(nextDur);
    if (!Number.isFinite(mins) || mins <= 0) return;
    const sec = Math.round(mins * 60);
    const startIso = fromLocalDateTimeInput(startInput);
    const endIso = fromLocalDateTimeInput(endInput);
    if (startIso) {
      const nextEnd = calcEndedAt(startIso, sec);
      if (nextEnd) setEndInput(toLocalDateTimeInput(nextEnd));
    } else if (endIso) {
      const nextStart = calcStartedAt(endIso, sec);
      if (nextStart) setStartInput(toLocalDateTimeInput(nextStart));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const startIso = fromLocalDateTimeInput(startInput);
    const endIso = fromLocalDateTimeInput(endInput);
    if (!startIso || !endIso) {
      setError('Enter both start and end times.');
      return;
    }
    const durationSeconds = calcDurationSeconds(startIso, endIso);
    if (durationSeconds === null || durationSeconds <= 0) {
      setError('End time must be after start time.');
      return;
    }
    void onSave({
      startedAt: startIso,
      endedAt: endIso,
      durationSeconds,
      note: note.trim(),
      ...(completions && completions.length > 0
        ? { completionId: completionId === '' ? null : completionId }
        : {}),
    });
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={startId} className="text-xs font-medium text-muted">
            Start
          </label>
          <TextInput
            id={startId}
            type="datetime-local"
            value={startInput}
            onChange={(e) => handleStartChange(e.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={endId} className="text-xs font-medium text-muted">
            End
          </label>
          <TextInput
            id={endId}
            type="datetime-local"
            value={endInput}
            onChange={(e) => handleEndChange(e.target.value)}
            required
          />
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={durationId} className="text-xs font-medium text-muted">
          Duration (minutes)
        </label>
        <TextInput
          id={durationId}
          type="number"
          min={1}
          step={1}
          value={durationMinutes}
          onChange={(e) => handleDurationChange(e.target.value)}
          required
        />
      </div>

      {completions && completions.length > 0 && mode !== 'complete' && (
        <div className="flex flex-col gap-1">
          <label htmlFor={completionSelectId} className="text-xs font-medium text-muted">
            Completion
          </label>
          <Select
            id={completionSelectId}
            value={completionId}
            onValueChange={setCompletionId}
            options={[
              { value: '', label: 'Unlinked (work in progress)' },
              ...completions.map((c) => ({
                value: c.id,
                label: formatDateTime(c.completedAt),
              })),
            ]}
          />
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor={noteId} className="text-xs font-medium text-muted">
          Note (optional)
        </label>
        <TextArea
          id={noteId}
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What did you work on?"
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        {mode === 'complete' && onSkip && (
          <Button type="button" variant="secondary" onClick={() => void onSkip()} disabled={busy}>
            Skip &amp; mark done
          </Button>
        )}
        <Button type="submit" disabled={busy}>
          {mode === 'complete' ? 'Save & mark done' : mode === 'edit' ? 'Save changes' : 'Save log'}
        </Button>
      </div>
    </form>
  );
}

export function TimeLogDialog({
  open,
  mode,
  initial,
  completions,
  busy = false,
  onSave,
  onSkip,
  onClose,
}: {
  open: boolean;
  mode: 'create' | 'edit' | 'complete';
  initial?: TimeLogInitialValues;
  completions?: TaskCompletionEntry[];
  busy?: boolean;
  onSave: (values: TimeLogSubmitValues) => void | Promise<void>;
  /** Only used in `complete` mode ("Skip & mark done"). */
  onSkip?: () => void | Promise<void>;
  onClose: () => void;
}) {
  const title =
    mode === 'edit' ? 'Edit time log' : mode === 'complete' ? 'Log time & mark done' : 'Log time';

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={title}
    >
      {open && (
        <TimeLogForm
          mode={mode}
          initial={initial}
          completions={completions}
          busy={busy}
          onSave={onSave}
          onSkip={onSkip}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}
