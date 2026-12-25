import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RepeatEditor, repeatChange } from './RepeatEditor.tsx';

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
    expect(preview()).toEqual(['Jan 18, 2030', 'Jan 19, 2030', 'Jan 20, 2030']);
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
    expect(preview()).toEqual(['Jan 21, 2030', 'Jan 23, 2030', 'Jan 28, 2030']);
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
    expect(preview()).toEqual(['Jan 18, 2030', 'Feb 18, 2030', 'Mar 18, 2030']);
    await userEvent.click(screen.getByRole('radio', { name: 'On the third Friday' }));
    expect(preview()).toEqual(['Jan 18, 2030', 'Feb 15, 2030', 'Mar 15, 2030']);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=MONTHLY;BYDAY=3FR' }),
    );
  });

  it('Yearly with Ask me', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Yearly' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Ask me' }));
    expect(preview()).toEqual(['Jan 18, 2030', 'Jan 18, 2031', 'Jan 18, 2032']);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=YEARLY', repeatMode: 'ask' }),
    );
  });

  it('Custom: every N units', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    const every = screen.getByLabelText('Every');
    await userEvent.clear(every);
    await userEvent.type(every, '3');
    await userEvent.selectOptions(screen.getByLabelText('Unit'), 'days');
    expect(preview()).toEqual(['Jan 18, 2030', 'Jan 21, 2030', 'Jan 24, 2030']);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ repeatRule: 'FREQ=DAILY;INTERVAL=3' }),
    );
  });

  it('Ends: after N times limits the preview; on a date adds UNTIL', async () => {
    const { onDone, preview } = setup();
    await userEvent.click(screen.getByRole('radio', { name: 'Daily' }));
    await userEvent.click(screen.getByRole('radio', { name: 'After' }));
    const n = screen.getByLabelText('Number of times');
    await userEvent.clear(n);
    await userEvent.type(n, '2');
    expect(preview()).toEqual(['Jan 18, 2030', 'Jan 19, 2030']);
    await userEvent.click(screen.getByRole('radio', { name: 'On date' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('End date'), '2030-01-19');
    expect(preview()).toEqual(['Jan 18, 2030', 'Jan 19, 2030']);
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
