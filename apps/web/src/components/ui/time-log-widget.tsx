import { Clock, Play, Plus, Square, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { cn } from '../../lib/utils.ts';
import { Button, IconButton } from './button.tsx';

export interface TimeLogEntry {
  id: string;
  durationMinutes: number;
  note?: string;
  loggedAt?: string;
}

export interface TimeLogWidgetProps {
  entries: TimeLogEntry[];
  running?: boolean;
  elapsedSeconds?: number;
  disabled?: boolean;
  onStart?: () => void;
  onStop?: () => void;
  onAddManual?: (minutes: number, note: string) => void;
  onDeleteEntry?: (id: string) => void;
  className?: string;
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function formatTimer(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function TimeLogWidget({
  entries,
  running,
  elapsedSeconds = 0,
  disabled = false,
  onStart,
  onStop,
  onAddManual,
  onDeleteEntry,
  className,
}: TimeLogWidgetProps) {
  const [internalRunning, setInternalRunning] = useState(false);
  const [minutesInput, setMinutesInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  const isRunning = running ?? internalRunning;
  const totalMinutes = entries.reduce((sum, e) => sum + e.durationMinutes, 0);

  const handleToggleTimer = () => {
    if (disabled) return;
    if (isRunning) {
      if (running === undefined) setInternalRunning(false);
      onStop?.();
    } else {
      if (running === undefined) setInternalRunning(true);
      onStart?.();
    }
  };

  const handleManualSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    const mins = Number.parseInt(minutesInput, 10);
    if (!Number.isFinite(mins) || mins <= 0) return;
    onAddManual?.(mins, noteInput.trim());
    setMinutesInput('');
    setNoteInput('');
  };

  return (
    <section
      aria-label="Time log"
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-border-card bg-surface-raised p-4 text-ink',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock className="size-4 text-muted" aria-hidden="true" />
          <span className="text-sm font-semibold text-heading">Time log</span>
          <span className="rounded-full bg-plum-soft px-2 py-0.5 text-xs font-medium text-on-plum-soft">
            Total: {formatDuration(totalMinutes)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isRunning && (
            <span className="font-mono text-xs font-medium text-primary">
              {formatTimer(elapsedSeconds)}
            </span>
          )}
          <Button
            type="button"
            variant={isRunning ? 'danger' : 'primary'}
            size="sm"
            disabled={disabled}
            onClick={handleToggleTimer}
          >
            {isRunning ? (
              <>
                <Square className="size-3.5" aria-hidden="true" />
                <span>Stop timer</span>
              </>
            ) : (
              <>
                <Play className="size-3.5" aria-hidden="true" />
                <span>Start timer</span>
              </>
            )}
          </Button>
        </div>
      </div>

      {onAddManual && (
        <form onSubmit={handleManualSubmit} className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={1}
            step={1}
            aria-label="Duration in minutes"
            placeholder="Minutes"
            disabled={disabled}
            value={minutesInput}
            onChange={(e) => setMinutesInput(e.target.value)}
            className="h-8 w-24 rounded-lg border border-border-card bg-surface px-2.5 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50"
          />
          <input
            type="text"
            aria-label="Time log note"
            placeholder="Note (optional)"
            disabled={disabled}
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            className="h-8 min-w-[140px] flex-1 rounded-lg border border-border-card bg-surface px-2.5 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50"
          />
          <Button type="submit" variant="secondary" size="sm" disabled={disabled}>
            <Plus className="size-3.5" aria-hidden="true" />
            <span>Log</span>
          </Button>
        </form>
      )}

      {entries.length > 0 && (
        <ul className="m-0 divide-y divide-border p-0">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex list-none items-center justify-between gap-2 py-2 text-sm"
            >
              <div className="min-w-0 flex-1">
                <span className="font-medium text-ink">
                  {formatDuration(entry.durationMinutes)}
                </span>
                {entry.note && <span className="ml-2 text-muted">{entry.note}</span>}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {entry.loggedAt && <span className="text-xs text-muted">{entry.loggedAt}</span>}
                {onDeleteEntry && (
                  <IconButton
                    aria-label={`Delete ${formatDuration(entry.durationMinutes)} entry`}
                    onClick={() => onDeleteEntry(entry.id)}
                    className="size-7 text-muted hover:text-danger"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </IconButton>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
