import type { RepeatMode } from '@organizer/shared';
import { WEEKDAYS } from '@organizer/rules';
import { ChevronLeft } from 'lucide-react';
import { useId, useState } from 'react';
import { formatDate, formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import {
  describeRule,
  draftFromTask,
  modeLabels,
  monthlyLabels,
  previewDates,
  ruleFromDraft,
  weekdayLabels,
  type CustomUnit,
  type EndKind,
  type Frequency,
  type RepeatDraft,
} from '../../lib/repeat.ts';
import { Button } from '../ui/button.tsx';

const frequencies: { value: Frequency; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
  { value: 'custom', label: 'Custom' },
];
const units: CustomUnit[] = ['days', 'weeks', 'months', 'years'];
const modes: RepeatMode[] = ['by_schedule', 'from_completion', 'ask'];

export interface RepeatResult {
  /** Absent: the rule is unchanged (only the mode is sent). */
  repeatRule?: string | null;
  repeatMode: RepeatMode;
  /**
   * The rule's start: the anchor (the due date, else today) for a new pattern; the stored start when
   * only the end changed (the API rewrites an absent start to the due date whenever the rule changes);
   * absent when the rule is removed or unchanged.
   */
  repeatStart?: string;
}

/** The rule without its end (`UNTIL`, `COUNT`), parts sorted: the same pattern compares equal. */
export function rulePattern(rule: string): string {
  return rule
    .split(';')
    .filter((p) => !p.startsWith('UNTIL=') && !p.startsWith('COUNT='))
    .sort()
    .join(';');
}

/** What "Done" sends for the draft's rule against the stored one. */
export function repeatChange(
  stored: { repeatRule: string | null; repeatStart: string | null },
  rule: string | null,
  mode: RepeatMode,
  anchor: string,
): RepeatResult {
  if (!rule) return { repeatRule: null, repeatMode: mode };
  if (stored.repeatRule === rule) return { repeatMode: mode };
  if (stored.repeatRule && rulePattern(stored.repeatRule) === rulePattern(rule))
    return stored.repeatStart
      ? { repeatRule: rule, repeatMode: mode, repeatStart: stored.repeatStart }
      : { repeatRule: rule, repeatMode: mode };
  return { repeatRule: rule, repeatMode: mode, repeatStart: anchor };
}

const field = 'h-9 rounded-lg border border-border-strong bg-surface-raised px-3 text-sm text-ink';

/**
 * The repeat editor inside the task panel (TK-09–TK-11): frequency, the next due counted By schedule /
 * From completion / Ask me, the end, and a preview of the next 3 due dates (`@organizer/rules`, the
 * device's local date). "Done" returns the whole rule (one PATCH); "Back" discards the draft.
 */
export function RepeatEditor({
  task,
  existingStart = null,
  onDone,
  onBack,
  today = todayLocal(),
  kind = 'task',
  timedUntil = false,
  popover = false,
}: {
  /** Inside an anchored popover (the sheet): no "‹ Back" bar; "Cancel" next to "Done". */
  popover?: boolean;
  task: { repeatRule: string | null; repeatMode: RepeatMode; dueDate: string | null };
  /**
   * `event`: event semantics (EV-05): no completion modes, the preview shows the next occurrences
   * from the event's start date (`dueDate`).
   */
  kind?: 'task' | 'event';
  /** Events with a time: the end date is written as a local date-time (`…T235959`). */
  timedUntil?: boolean;
  /** The stored `repeatStart` (kept when only the end of the rule changes). */
  existingStart?: string | null;
  onDone: (r: RepeatResult) => void;
  onBack: () => void;
  today?: string;
}) {
  const id = useId();
  const anchor = task.dueDate ?? today;
  const [draft, setDraft] = useState<RepeatDraft>(() => draftFromTask(task, anchor));
  const set = (change: Partial<RepeatDraft>) => setDraft((d) => ({ ...d, ...change }));
  const isEvent = kind === 'event';
  const mode = isEvent ? 'by_schedule' : draft.mode;
  const rule = ruleFromDraft(draft, anchor, timedUntil);
  const preview = rule ? previewDates(rule, anchor, today, 3, mode) : [];
  const monthly = monthlyLabels(anchor);
  const weekly =
    draft.frequency === 'weekly' || (draft.frequency === 'custom' && draft.unit === 'weeks');
  const isMonthly =
    draft.frequency === 'monthly' || (draft.frequency === 'custom' && draft.unit === 'months');
  const invalid =
    (weekly && draft.weekdays.length === 0) ||
    (draft.end === 'date' && (draft.until === '' || draft.until < anchor)) ||
    (draft.end === 'count' && !(draft.count >= 1 && draft.count <= 1000)) ||
    (draft.frequency === 'custom' && !(draft.interval >= 1 && draft.interval <= 999));

  return (
    <section
      aria-label="Repeat"
      className={popover ? 'flex flex-col gap-4' : 'flex flex-col gap-5'}
    >
      {popover ? (
        <h3 className="text-[15px] font-semibold">Repeat</h3>
      ) : (
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ChevronLeft aria-hidden="true" />
            Back
          </Button>
          <h2 className="font-heading text-lg font-semibold text-heading">Repeat</h2>
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Frequency</legend>
        <div className="flex flex-wrap gap-1">
          {frequencies.map((f) => (
            <label
              key={f.value}
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1 text-sm has-[:checked]:border-border-strong has-[:checked]:bg-surface"
            >
              <input
                type="radio"
                name={`${id}-freq`}
                checked={draft.frequency === f.value}
                onChange={() => set({ frequency: f.value })}
              />
              {f.label}
            </label>
          ))}
        </div>
      </fieldset>

      {draft.frequency === 'custom' && (
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor={`${id}-interval`}>Every</label>
          <input
            id={`${id}-interval`}
            type="number"
            min={1}
            max={999}
            value={draft.interval}
            onChange={(e) => set({ interval: Number(e.target.value) })}
            className={`${field} w-20`}
          />
          <label htmlFor={`${id}-unit`} className="sr-only">
            Unit
          </label>
          <select
            id={`${id}-unit`}
            value={draft.unit}
            onChange={(e) => set({ unit: e.target.value as CustomUnit })}
            className={field}
          >
            {units.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </div>
      )}

      {weekly && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">On</legend>
          <div className="flex flex-wrap gap-1">
            {WEEKDAYS.map((d) => (
              <label
                key={d}
                className="flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-sm"
              >
                <input
                  type="checkbox"
                  checked={draft.weekdays.includes(d)}
                  onChange={(e) =>
                    set({
                      weekdays: e.target.checked
                        ? [...draft.weekdays, d]
                        : draft.weekdays.filter((x) => x !== d),
                    })
                  }
                />
                {weekdayLabels[d]}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {isMonthly && (
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1 font-medium">Day of the month</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name={`${id}-monthly`}
              checked={draft.monthlyBy === 'day'}
              onChange={() => set({ monthlyBy: 'day' })}
            />
            {monthly.day}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name={`${id}-monthly`}
              checked={draft.monthlyBy === 'nth'}
              onChange={() => set({ monthlyBy: 'nth' })}
            />
            {monthly.nth}
          </label>
        </fieldset>
      )}

      {draft.frequency !== 'none' && (
        <>
          {!isEvent && (
            <fieldset className="flex flex-col gap-1 text-sm">
              <legend className="mb-1 font-medium">After you mark it Done, next due date</legend>
              {modes.map((m) => (
                <label key={m} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`${id}-mode`}
                    checked={draft.mode === m}
                    onChange={() => set({ mode: m })}
                  />
                  {modeLabels[m]}
                </label>
              ))}
            </fieldset>
          )}

          <fieldset className="flex flex-col gap-1 text-sm">
            <legend className="mb-1 font-medium">Ends</legend>
            {(['never', 'date', 'count'] as EndKind[]).map((e) => (
              <div key={e} className="flex items-center gap-2">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`${id}-end`}
                    checked={draft.end === e}
                    onChange={() => set({ end: e })}
                  />
                  {e === 'never'
                    ? 'Never'
                    : e === 'date'
                      ? 'On date'
                      : draft.end === 'count'
                        ? 'After'
                        : 'After N times'}
                </label>
                {e === 'date' && draft.end === 'date' && (
                  <input
                    type="date"
                    aria-label="End date"
                    value={draft.until}
                    min={anchor}
                    onChange={(ev) => set({ until: ev.target.value })}
                    className={field}
                  />
                )}
                {e === 'count' && draft.end === 'count' && (
                  <>
                    <input
                      type="number"
                      aria-label="Number of times"
                      min={1}
                      max={1000}
                      value={draft.count}
                      onChange={(ev) => set({ count: Number(ev.target.value) })}
                      className={`${field} w-20`}
                    />
                    <span>times</span>
                  </>
                )}
              </div>
            ))}
          </fieldset>

          <section aria-label={isEvent ? 'Next dates' : 'Next due dates'} className="text-sm">
            {rule && (
              // TaskRepeat.dc.html: "Every week on Mon and Thu · next due Thu 24 Dec"
              <p
                data-testid="repeat-summary"
                className="mb-2 rounded-lg bg-primary-soft px-3 py-2 text-on-primary-soft"
              >
                <span className="font-semibold">{describeRule(rule)}</span>
                {mode !== 'ask' && preview[0] && (
                  <>
                    {' · '}
                    {isEvent ? 'next' : 'next due'} {formatWeekdayDate(preview[0])}
                  </>
                )}
              </p>
            )}
            <h3 className="mb-1 font-medium">{isEvent ? 'Next dates' : 'Next due dates'}</h3>
            {mode === 'ask' ? (
              <p className="text-muted">You’ll pick each next date</p>
            ) : preview.length === 0 ? (
              <p className="text-muted">No upcoming dates.</p>
            ) : (
              <ol className="flex flex-col gap-0.5 text-ink">
                {preview.map((d) => (
                  <li key={d}>
                    <time dateTime={d}>{formatDate(d)}</time>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}

      <div className="flex justify-end gap-2">
        {popover && (
          <Button variant="outline" onClick={onBack}>
            Cancel
          </Button>
        )}
        <Button
          disabled={invalid}
          onClick={() =>
            onDone(
              repeatChange(
                { repeatRule: task.repeatRule, repeatStart: existingStart },
                rule,
                draft.mode,
                anchor,
              ),
            )
          }
        >
          {popover ? 'Save' : 'Done'}
        </Button>
      </div>
    </section>
  );
}
