import { endsWithCompletion, nextAfter, nextFromCompletion, parseRule } from '@organizer/rules';
import type { Task, TaskListEntry, TaskStatus } from '@organizer/shared';
import { useId, useState, type FormEvent } from 'react';
import { useTask } from '../../api/task.ts';
import { formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import { Button } from '../ui/button.tsx';
import { DatePicker } from '../ui/date-picker.tsx';
import { Modal } from '../ui/dialog.tsx';
import { Radio } from '../ui/field.tsx';

export const statusLabels: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

type AskTask = Pick<TaskListEntry, 'id' | 'title'> &
  Partial<Pick<Task, 'repeatRule' | 'repeatStart' | 'completionsCount' | 'dueDate'>>;

export type AskChoice = 'schedule' | 'completion' | 'pick' | 'none';

export type AskHints = {
  /**
   * The by_schedule date (null: this completion ends the routine); undefined while `repeatStart`
   * is not known (a list row before the task is read).
   */
  schedule: string | null | undefined;
  /** One rule step from `completedOn` (null: the rule has no date left). Needs only the rule. */
  completion: string | null;
  /** This completion ends the routine; undefined while `completionsCount` is not known. */
  ends: boolean | undefined;
};

/**
 * The dates the choices give, with the API's own code (`nextDue` in apps/api
 * content/routines.ts): by_schedule is the rule's next date after the due date (or `completedOn`)
 * anchored on `repeatStart`; from completion one rule step from `completedOn`; the routine ends
 * when COUNT is reached or the by_schedule date is null (UNTIL passed). Each part is computed as
 * soon as its inputs are known (a list row has the rule and the due date, not `repeatStart` or
 * `completionsCount`). Null without a valid rule.
 */
export function askHints(task: AskTask, completedOn: string): AskHints | null {
  if (!task.repeatRule) return null;
  const parsed = parseRule(task.repeatRule);
  if (!parsed.ok) return null;
  const scheduled =
    task.repeatStart === undefined
      ? undefined
      : nextAfter(
          parsed.rule,
          task.repeatStart ?? task.dueDate ?? completedOn,
          task.dueDate ?? completedOn,
        );
  // without COUNT only UNTIL ends it (a null by_schedule date): completionsCount is not needed
  const ends =
    scheduled === null
      ? true
      : parsed.rule.count === undefined
        ? false
        : task.completionsCount === undefined
          ? undefined
          : endsWithCompletion(parsed.rule, task.completionsCount);
  return {
    schedule: ends ? null : scheduled,
    completion: nextFromCompletion(parsed.rule, completedOn),
    ends,
  };
}

/**
 * Routine mode "Ask me" (TK-10, TK-11): before completing, the four choices as a radio list, each
 * with the date it gives (2026-12-30): By schedule (`nextDueDate` omitted, the default), From
 * completion (computed here, sent as the date), Pick a date (the date picker), No date (null).
 * A completion that ends the routine says "ends the routine" instead of the dates. `onConfirm`
 * gets `undefined` for By schedule.
 */
export function AskDateDialog({
  task,
  onClose,
  onConfirm,
}: {
  task: AskTask | null;
  onClose: () => void;
  onConfirm: (nextDueDate: string | null | undefined) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<AskChoice>('schedule');
  const [picked, setPicked] = useState('');
  // list rows have no repeatStart / completionsCount: the task itself (cached when the row read it)
  const partial =
    task !== null && (task.completionsCount === undefined || task.repeatStart === undefined);
  const full = useTask(task && partial ? task.id : '');
  const source: AskTask | null = task && (partial ? (full.data ?? task) : task);
  const completedOn = todayLocal();
  const hints = source ? askHints(source, completedOn) : null;
  const reset = () => {
    setChoice('schedule');
    setPicked('');
  };
  const close = () => {
    reset();
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const next =
      choice === 'schedule'
        ? undefined
        : choice === 'completion'
          ? hints!.completion
          : choice === 'pick'
            ? picked
            : null;
    reset();
    onConfirm(next);
  };
  // From completion only once its date is computed (never a silent null)
  const completionKnown = hints !== null;
  const ready =
    choice === 'pick' ? picked !== '' : choice === 'completion' ? completionKnown : true;
  const hint = (date: string | null | undefined) =>
    hints?.ends
      ? 'ends the routine'
      : date === undefined || hints === null || hints.ends === undefined
        ? '…'
        : date
          ? formatWeekdayDate(date)
          : 'no date';
  const options: { value: AskChoice; label: string; hint?: string; disabled?: boolean }[] = [
    { value: 'schedule', label: 'By schedule', hint: hint(hints?.schedule) },
    {
      value: 'completion',
      label: 'From completion',
      hint: hint(hints?.completion),
      disabled: !completionKnown,
    },
    { value: 'pick', label: 'Pick a date', hint: hints?.ends ? 'ends the routine' : undefined },
    { value: 'none', label: 'No date', hint: hints?.ends ? 'ends the routine' : undefined },
  ];
  return (
    <Modal
      open={task !== null}
      onOpenChange={(o) => !o && close()}
      title="Next due date"
      description={`When is “${task?.title ?? ''}” due next?`}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-1">
          {/* the title says it already: the legend is for screen readers only */}
          <legend className="sr-only">Next due date</legend>
          {options.map((o) => (
            <div key={o.value} className="flex flex-col">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <Radio
                  name={`${id}-choice`}
                  value={o.value}
                  checked={choice === o.value}
                  disabled={o.disabled}
                  onChange={() => setChoice(o.value)}
                />
                <span>
                  {o.label}
                  {o.hint && (
                    <span data-testid={`hint-${o.value}`} className="text-muted">
                      {' '}
                      · {o.hint}
                    </span>
                  )}
                </span>
              </label>
              {o.value === 'pick' && choice === 'pick' && (
                <DatePicker
                  aria-label="Next due date"
                  className="pl-7"
                  value={picked}
                  min={completedOn}
                  onValueChange={setPicked}
                />
              )}
            </div>
          ))}
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            Complete
          </Button>
        </div>
      </form>
    </Modal>
  );
}
