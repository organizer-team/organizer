import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RepeatEditor, repeatChange } from './RepeatEditor.tsx';
import { chooseOption } from '../../test/select.ts';

const task = { repeatRule: null, repeatMode: 'by_schedule' as const, dueDate: '2030-01-18' };

function setup(t: Parameters<typeof RepeatEditor>[0]['task'] = task) {
  const onDone = vi.fn();
  const onBack = vi.fn();
  render(<RepeatEditor task={t} onDone={onDone} onBack={onBack} today="2030-01-01" />);
  const preview = () =>
    within(screen.getByRole('region', { name: 'Next due dates' }))
      .queryAllByRole('listitem')
      .map((li) => li.textContent);
  return { onDone, onBack, preview };
}

describe('RepeatEditor', () => {
  it('Daily, By schedule: preview and the rule', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Daily' }));
    expect(preview()).toEqual([
      '18\u00a0Jan\u00a02030',
      '19\u00a0Jan\u00a02030',
      '20\u00a0Jan\u00a02030',
    ]);
    // the one-line summary (TaskRepeat.dc.html)
    expect(screen.getByTestId('repeat-summary')).toHaveTextContent(
      /^Daily · next due \S+ 18 Jan 2030$/,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith({
      repeatRule: 'FREQ=DAILY',
      repeatMode: 'by_schedule',
      repeatStart: '2030-01-18',
    });
  });

  it('Weekly: weekdays (none selected disables Done)', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Weekly' }));
    expect(screen.getByRole('checkbox', { name: 'Fri' })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Fri' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Mon' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Wed' }));
    expect(preview()).toEqual([
      '21\u00a0Jan\u00a02030',
      '23\u00a0Jan\u00a02030',
      '28\u00a0Jan\u00a02030',
    ]);
    await userEvent.click(screen.getByRole('radio', { name: 'From completion' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({
        repeatRule: 'FREQ=WEEKLY;BYDAY=MO,WE',
        repeatMode: 'from_completion',
      }),
    );
  });

  it('Monthly: on day 18 or on the third Friday', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
    expect(screen.getByRole('radio', { name: 'On day 18' })).toBeChecked();
    expect(preview()).toEqual([
      '18\u00a0Jan\u00a02030',
      '18\u00a0Feb\u00a02030',
      '18\u00a0Mar\u00a02030',
    ]);
    await userEvent.click(screen.getByRole('radio', { name: 'On the third Friday' }));
    expect(preview()).toEqual([
      '18\u00a0Jan\u00a02030',
      '15\u00a0Feb\u00a02030',
      '15\u00a0Mar\u00a02030',
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=MONTHLY;BYDAY=3FR' }),
    );
  });

  it('Yearly with Ask me', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Yearly' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Ask me' }));
    // Ask me: no dates, the caption instead
    expect(preview()).toEqual([]);
    expect(screen.getByText('You’ll pick each next date')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=YEARLY', repeatMode: 'ask' }),
    );
  });

  it('preview by mode: schedule dates, as if completed today, Ask me caption', async () => {
    const { preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    const every = screen.getByLabelText('Every');
    await userEvent.clear(every);
    await userEvent.type(every, '3');
    // By schedule: from the due date (Jan 18)
    expect(preview()).toEqual([
      '18\u00a0Jan\u00a02030',
      '21\u00a0Jan\u00a02030',
      '24\u00a0Jan\u00a02030',
    ]);
    // From completion: counted from today (Jan 1), one step at a time
    await userEvent.click(screen.getByRole('radio', { name: 'From completion' }));
    expect(preview()).toEqual([
      '4\u00a0Jan\u00a02030',
      '7\u00a0Jan\u00a02030',
      '10\u00a0Jan\u00a02030',
    ]);
    await userEvent.click(screen.getByRole('radio', { name: 'Ask me' }));
    expect(preview()).toEqual([]);
    expect(screen.getByText('You’ll pick each next date')).toBeInTheDocument();
  });

  it('event semantics: no completion modes, a timed end date as a local date-time', async () => {
    const onDone = vi.fn();
    render(
      <RepeatEditor
        kind="event"
        timedUntil
        task={{ repeatRule: null, repeatMode: 'by_schedule', dueDate: '2030-01-18' }}
        onDone={onDone}
        onBack={() => undefined}
        today="2030-01-01"
      />,
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Weekly' }));
    expect(screen.queryByRole('radio', { name: 'Ask me' })).toBeNull();
    expect(
      screen.queryByRole('group', { name: 'After you mark it Done, next due date' }),
    ).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Next dates' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['18\u00a0Jan\u00a02030', '25\u00a0Jan\u00a02030', '1\u00a0Feb\u00a02030']);
    await userEvent.click(screen.getByRole('radio', { name: 'On date' }));
    await userEvent.type(screen.getByLabelText('End date'), '2030-03-01{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=WEEKLY;BYDAY=FR;UNTIL=20300301T235959' }),
    );
  });

  it('Custom: every N units', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    const every = screen.getByLabelText('Every');
    await userEvent.clear(every);
    await userEvent.type(every, '3');
    await chooseOption(screen.getByLabelText('Unit'), 'days');
    expect(preview()).toEqual([
      '18\u00a0Jan\u00a02030',
      '21\u00a0Jan\u00a02030',
      '24\u00a0Jan\u00a02030',
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=DAILY;INTERVAL=3' }),
    );
  });

  it('Ends: after N times limits the preview; on a date adds UNTIL', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Daily' }));
    await userEvent.click(screen.getByRole('radio', { name: 'After N times' }));
    expect(screen.getByRole('radio', { name: 'After' })).toBeChecked();
    const n = screen.getByLabelText('Number of times');
    await userEvent.clear(n);
    await userEvent.type(n, '2');
    expect(preview()).toEqual(['18\u00a0Jan\u00a02030', '19\u00a0Jan\u00a02030']);
    await userEvent.click(screen.getByRole('radio', { name: 'On date' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('End date'), '2030-01-19{Enter}');
    expect(preview()).toEqual(['18\u00a0Jan\u00a02030', '19\u00a0Jan\u00a02030']);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=DAILY;UNTIL=20300119' }),
    );
  });

  it('Back discards: nothing is applied', async () => {
    const { onDone, onBack } = setup({ ...task, repeatRule: 'FREQ=DAILY' });
    expect(screen.getByRole('radio', { name: 'Daily' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'None' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('repeatChange', () => {
  const stored = { repeatRule: 'FREQ=WEEKLY;BYDAY=MO', repeatStart: '2029-12-31' };
  it('unchanged rule: only the mode', () => {
    expect(repeatChange(stored, 'FREQ=WEEKLY;BYDAY=MO', 'ask', '2030-01-18')).toEqual({
      repeatMode: 'ask',
    });
  });
  it('only the end changed: the stored start is kept', () => {
    expect(
      repeatChange(stored, 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', 'by_schedule', '2030-01-18'),
    ).toEqual({
      repeatRule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      repeatMode: 'by_schedule',
      repeatStart: '2029-12-31',
    });
  });
  it('a new pattern starts at the anchor; None removes the rule', () => {
    expect(repeatChange(stored, 'FREQ=DAILY', 'by_schedule', '2030-01-18')).toEqual({
      repeatRule: 'FREQ=DAILY',
      repeatMode: 'by_schedule',
      repeatStart: '2030-01-18',
    });
    expect(repeatChange(stored, null, 'by_schedule', '2030-01-18')).toEqual({
      repeatRule: null,
      repeatMode: 'by_schedule',
    });
  });
});
