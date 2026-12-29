import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearToasts,
  setToastLifetime,
  setToastNavigator,
  showToast,
  showUpdateFailed,
  TOAST_MS,
} from '../lib/toast.ts';
import { Toaster } from './Toaster.tsx';

// the app's lifetime here (test-setup.ts turns auto-dismiss off for every other test)
beforeEach(() => setToastLifetime(TOAST_MS));
afterEach(() => {
  clearToasts();
  vi.useRealTimers();
  setToastLifetime(null);
});

describe('Toaster', () => {
  it('with no lifetime (setToastLifetime(null)) a toast stays until dismissed', () => {
    vi.useFakeTimers();
    setToastLifetime(null);
    render(<Toaster />);
    act(() => void showToast('Kept'));
    act(() => vi.advanceTimersByTime(TOAST_MS * 10));
    expect(screen.getByText('Kept')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Kept')).toBeNull();
  });

  it('Undo runs the action and closes the toast; without a click it is gone after 5 s', () => {
    vi.useFakeTimers();
    render(<Toaster />);
    const undo = vi.fn();
    act(
      () => void showToast('Project moved to Trash', { action: { label: 'Undo', onClick: undo } }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Project moved to Trash')).toBeNull();

    act(() => void showToast('Project archived', { action: { label: 'Undo', onClick: undo } }));
    act(() => vi.advanceTimersByTime(TOAST_MS - 1));
    expect(screen.getByText('Project archived')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText('Project archived')).toBeNull();
    expect(TOAST_MS).toBe(5000);
  });

  it('Undo and Open: Open follows the registered navigator and closes the toast (PR 13)', () => {
    const go = vi.fn();
    setToastNavigator(go);
    render(<Toaster />);
    act(
      () =>
        void showToast('“Dentist” is an event now and moved to the Inbox', {
          open: '/s/s1/inbox/items/i1',
          action: { label: 'Undo', onClick: () => undefined },
        }),
    );
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(go).toHaveBeenCalledWith('/s/s1/inbox/items/i1');
    expect(screen.queryByText(/is an event now/)).toBeNull();
    setToastNavigator(null);
    // no path: no Open
    act(() => void showToast('Version saved'));
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
  });

  it('the failure toast', () => {
    render(<Toaster />);
    act(() => void showUpdateFailed());
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t update. Try again');
    expect(screen.getByRole('status')).not.toHaveTextContent('Couldn’t update');
  });
});
