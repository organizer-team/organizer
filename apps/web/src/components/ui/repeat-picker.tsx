import { Repeat } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../lib/utils.ts';

export interface RepeatPickerProps {
  value: string | null;
  onChange: (rrule: string | null) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}

type RepeatPreset = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

const PRESET_TO_RRULE: Record<Exclude<RepeatPreset, 'none' | 'custom'>, string> = {
  daily: 'FREQ=DAILY',
  weekly: 'FREQ=WEEKLY',
  monthly: 'FREQ=MONTHLY',
  yearly: 'FREQ=YEARLY',
};

function detectPreset(value: string | null): RepeatPreset {
  if (!value) return 'none';
  const norm = value.trim().toUpperCase();
  if (norm === 'FREQ=DAILY') return 'daily';
  if (norm === 'FREQ=WEEKLY') return 'weekly';
  if (norm === 'FREQ=MONTHLY') return 'monthly';
  if (norm === 'FREQ=YEARLY') return 'yearly';
  return 'custom';
}

export function summarizeRrule(value: string | null): string {
  if (!value) return 'Does not repeat';
  const preset = detectPreset(value);
  switch (preset) {
    case 'daily':
      return 'Every day';
    case 'weekly':
      return 'Every week';
    case 'monthly':
      return 'Every month';
    case 'yearly':
      return 'Every year';
    default:
      return `Custom (${value})`;
  }
}

export function RepeatPicker({
  value,
  onChange,
  disabled = false,
  label = 'Repeat',
  className,
}: RepeatPickerProps) {
  const detected = detectPreset(value);
  const [customMode, setCustomMode] = useState(detected === 'custom');
  const [customDraft, setCustomDraft] = useState(value ?? 'FREQ=WEEKLY;INTERVAL=2');

  const activePreset: RepeatPreset = customMode ? 'custom' : detected;

  const handleSelect = (next: RepeatPreset) => {
    if (next === 'none') {
      setCustomMode(false);
      onChange(null);
    } else if (next === 'custom') {
      setCustomMode(true);
      onChange(customDraft.trim() || 'FREQ=WEEKLY;INTERVAL=2');
    } else {
      setCustomMode(false);
      onChange(PRESET_TO_RRULE[next]);
    }
  };

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex items-center gap-2">
        <Repeat className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <select
          aria-label={label}
          disabled={disabled}
          value={activePreset}
          onChange={(e) => handleSelect(e.target.value as RepeatPreset)}
          className="h-9 rounded-lg border border-border-card bg-surface-raised px-2.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
        >
          <option value="none">None</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
          <option value="yearly">Yearly</option>
          <option value="custom">Custom RRULE…</option>
        </select>
        <span className="text-xs text-muted">{summarizeRrule(value)}</span>
      </div>

      {activePreset === 'custom' && (
        <input
          type="text"
          disabled={disabled}
          aria-label="Custom RRULE"
          value={customDraft}
          onChange={(e) => {
            setCustomDraft(e.target.value);
            onChange(e.target.value.trim() || null);
          }}
          placeholder="FREQ=WEEKLY;BYDAY=MO,WE,FR"
          className="h-9 rounded-lg border border-border-card bg-surface-raised px-3 font-mono text-xs text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
        />
      )}
    </div>
  );
}
