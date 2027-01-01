import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { fakeApi, seededQueryClient } from '../../fixtures.ts';
import { AskDateDialog, askHints } from './AskDateDialog.tsx';

// today 2026-12-30 (a Wednesday); every 7 days from Fri\u00a025\u00a0Dec, due that day
const routine = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Water the plants',
  repeatRule: 'FREQ=DAILY;INTERVAL=7',
  repeatStart: '2026-12-25',
  dueDate: '2026-12-25',
  completionsCount: 0,
};

function renderDialog(
  task: Parameters<typeof AskDateDialog>[0]['task'] = routine,
  api = fakeApi(),
) {
  const onConfirm = vi.fn();
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <AskDateDialog task={task} onClose={() => {}} onConfirm={onConfirm} />
    </AppProviders>,
  );
  return { onConfirm, dialog: screen.getByRole('dialog', { name: 'Next due date' }) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 30, 12));
});
afterEach(() => vi.useRealTimers());

describe('askHints', () => {
  it('by schedule after the due date; from completion one step from completedOn', () => {
    expect(askHints(routine, '2026-12-30')).toEqual({
      schedule: '2027-01-01',
      completion: '2027-01-06',
      ends: false,
    });
  });
  it('ends when COUNT is reached or UNTIL has passed', () => {
    expect(
      askHints(
        { ...routine, repeatRule: 'FREQ=DAILY;INTERVAL=7;COUNT=3', completionsCount: 2 },
        '2026-12-30',
      )?.ends,
    ).toBe(true);
    expect(
      askHints({ ...routine, repeatRule: 'FREQ=DAILY;INTERVAL=7;UNTIL=20261231' }, '2026-12-30')
        ?.ends,
    ).toBe(true);
  });
});

describe('AskDateDialog', () => {
  it('four choices with their dates; By schedule is the default; the label is for screen readers', () => {
    const { dialog } = renderDialog();
    const radios = within(dialog).getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')!.textContent)).toEqual([
      'By schedule · Fri\u00a01\u00a0Jan\u00a02027',
      'From completion · Wed\u00a06\u00a0Jan\u00a02027',
      'Pick a date',
      'No date',
    ]);
    expect(within(dialog).getByRole('radio', { name: /By schedule/ })).toBeChecked();
    // the title says "Next due date" once visibly; the group's legend is sr-only
    expect(within(dialog).getByRole('group', { name: 'Next due date' })).toBeInTheDocument();
    expect(dialog.querySelector('legend')).toHaveClass('sr-only');
  });

  it('identical dates of two choices are both shown', () => {
    // from completion on the due date itself: both give the same date
    vi.setSystemTime(new Date(2026, 11, 25, 12));
    const { dialog } = renderDialog();
    expect(within(dialog).getByTestId('hint-schedule')).toHaveTextContent('Fri 1 Jan 2027');
    expect(within(dialog).getByTestId('hint-completion')).toHaveTextContent('Fri 1 Jan 2027');
  });

  it('By schedule omits nextDueDate', async () => {
    const { dialog, onConfirm } = renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith(undefined);
  });

  it('From completion sends its date', () => {
    const { dialog, onConfirm } = renderDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: /From completion/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith('2027-01-06');
  });

  it('Pick a date opens the date picker in a floating popover and sends the picked date', async () => {
    const { dialog, onConfirm } = renderDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: /Pick a date/ }));
    expect(within(dialog).getByRole('button', { name: 'Complete' })).toBeDisabled();
    const field = within(dialog).getByRole('textbox', { name: 'Next due date' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open calendar' }));
    expect(dialog.querySelector('[data-date-inline]')).toBeNull();
    const popover = document.querySelector<HTMLElement>('[data-date-popover]');
    expect(popover).not.toBeNull();
    await userEvent.click(
      within(popover!).getByRole('button', { name: 'Monday, January 4, 2027' }),
    );
    expect(field).toHaveAttribute('data-value', '2027-01-04');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith('2027-01-04');
  });

  it('No date sends null', () => {
    const { dialog, onConfirm } = renderDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: /No date/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith(null);
  });

  it('a completion that ends the routine says so instead of the dates', () => {
    const { dialog } = renderDialog({
      ...routine,
      repeatRule: 'FREQ=DAILY;INTERVAL=7;COUNT=3',
      completionsCount: 2,
    });
    expect(within(dialog).getByTestId('hint-schedule')).toHaveTextContent('ends the routine');
    expect(within(dialog).getByTestId('hint-completion')).toHaveTextContent('ends the routine');
  });

  it('a list row (no repeatStart, no completionsCount) whose task read never answers: From completion still sends its date', () => {
    const request = vi.fn(() => new Promise<never>(() => {}));
    const { dialog, onConfirm } = renderDialog(
      {
        id: routine.id,
        title: routine.title,
        repeatRule: routine.repeatRule,
        dueDate: routine.dueDate,
      },
      fakeApi({ request }),
    );
    expect(request).toHaveBeenCalled();
    // by schedule needs repeatStart: unknown yet, still allowed (nextDueDate omitted)
    expect(within(dialog).getByTestId('hint-schedule')).toHaveTextContent('…');
    const fromCompletion = within(dialog).getByRole('radio', { name: /From completion/ });
    expect(fromCompletion).toBeEnabled();
    expect(within(dialog).getByTestId('hint-completion')).toHaveTextContent('Wed 6 Jan 2027');
    fireEvent.click(fromCompletion);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith('2027-01-06');
    expect(onConfirm).not.toHaveBeenCalledWith(null);
  });

  it('without a valid rule From completion is disabled, never null', () => {
    const { dialog, onConfirm } = renderDialog({
      id: routine.id,
      title: 'x',
      repeatRule: 'nonsense',
    });
    const fromCompletion = within(dialog).getByRole('radio', { name: /From completion/ });
    expect(fromCompletion).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith(undefined);
  });

  it('COUNT with completionsCount not loaded yet: the hints wait ("…"); From completion still sends its date', () => {
    const { dialog, onConfirm } = renderDialog(
      { ...routine, repeatRule: 'FREQ=DAILY;INTERVAL=7;COUNT=3', completionsCount: undefined },
      fakeApi({ request: () => new Promise<never>(() => {}) }),
    );
    expect(within(dialog).getByTestId('hint-schedule')).toHaveTextContent('…');
    expect(within(dialog).getByTestId('hint-completion')).toHaveTextContent('…');
    fireEvent.click(within(dialog).getByRole('radio', { name: /From completion/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    expect(onConfirm).toHaveBeenCalledWith('2027-01-06');
  });

  it('no COUNT: the dates show at once without completionsCount; a passed UNTIL ends it', () => {
    const { dialog } = renderDialog(
      { ...routine, completionsCount: undefined },
      fakeApi({ request: () => new Promise<never>(() => {}) }),
    );
    expect(within(dialog).getByTestId('hint-schedule')).toHaveTextContent('Fri 1 Jan 2027');
    expect(within(dialog).getByTestId('hint-completion')).toHaveTextContent('Wed 6 Jan 2027');
    expect(
      askHints(
        {
          ...routine,
          repeatRule: 'FREQ=DAILY;INTERVAL=7;UNTIL=20261231',
          completionsCount: undefined,
        },
        '2026-12-30',
      )?.ends,
    ).toBe(true);
  });
});
