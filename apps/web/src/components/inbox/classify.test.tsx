import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { batchText, reasonText } from '../../api/inbox.ts';
import { batchTypeHint, CaptureDialog, ReadyButton } from './classify.tsx';

describe('CaptureDialog (CCCapture)', () => {
  it('Enter in the title saves Title and Text; empty cannot be saved', async () => {
    const onSave = vi.fn();
    render(<CaptureDialog open spaceName="Home" onSave={onSave} onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Capture' })).toBeVisible();
    expect(screen.getByText('to Inbox · Home')).toBeVisible();
    expect(screen.getByText('No type needed · choose it later in the Inbox')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save · Enter' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/^Text/), 'Call before Friday');
    await userEvent.type(screen.getByLabelText('Title'), ' Book the van {Enter}');
    expect(onSave).toHaveBeenCalledWith({ title: 'Book the van', text: 'Call before Friday' });
  });
});

describe('CaptureDialog save outcome', () => {
  it('a failed save keeps Title and Text; a successful one clears them', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    render(<CaptureDialog open spaceName="Home" onSave={onSave} onClose={() => {}} />);
    await userEvent.type(screen.getByLabelText(/^Text/), 'More');
    await userEvent.type(screen.getByLabelText('Title'), 'Van{Enter}');
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Title')).toHaveValue('Van');
    expect(screen.getByLabelText(/^Text/)).toHaveValue('More');
    await userEvent.type(screen.getByLabelText('Title'), '{Enter}');
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue(''));
    expect(screen.getByLabelText(/^Text/)).toHaveValue('');
  });
});

describe('ReadyButton', () => {
  it('task acts at once, document opens the picker, inbox entry disabled with the hint', async () => {
    const onReady = vi.fn();
    const onChoosePlace = vi.fn();
    const { rerender } = render(
      <ReadyButton type="task" title="T" onReady={onReady} onChoosePlace={onChoosePlace} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ready: T' }));
    expect(onReady).toHaveBeenCalledTimes(1);
    rerender(
      <ReadyButton type="document" title="T" onReady={onReady} onChoosePlace={onChoosePlace} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ready: T' }));
    expect(onChoosePlace).toHaveBeenCalledTimes(1);
    rerender(
      <ReadyButton type="inbox" title="T" onReady={onReady} onChoosePlace={onChoosePlace} />,
    );
    expect(screen.getByRole('button', { name: 'Ready: T' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Ready: T' })).toHaveAttribute(
      'title',
      'Choose a type first',
    );
  });
});

describe('texts', () => {
  it('batch Type hints count what changes', () => {
    expect(batchTypeHint('task', ['inbox', 'task', 'document'])).toBe(
      '2 become tasks · 1 is already a task',
    );
    expect(batchTypeHint('event', ['inbox'])).toBe('1 becomes an event');
    expect(batchTypeHint('inbox', ['inbox', 'inbox'])).toBe('2 are already inbox entries');
  });

  it('toasts and reasons', () => {
    const ref = (type: 'task' | 'event') => ({
      type,
      id: 'x',
      title: 'Dentist',
      version: 1,
      home: 'inbox' as const,
      folderId: null,
    });
    expect(batchText({ op: 'ready' }, [ref('event')])).toBe('Moved “Dentist” to Calendar');
    expect(batchText({ op: 'ready' }, [ref('task'), ref('event')])).toBe('Filed 2 items');
    expect(batchText({ op: 'type', kind: 'event' }, [ref('task')])).toBe(
      '“Dentist” is an event now',
    );
    expect(reasonText('not_classified')).toBe('Choose a type first');
  });
});
