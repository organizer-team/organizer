import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SignOutButton } from './SignOutButton.tsx';

describe('SignOutButton', () => {
  it('shows "Signing out…" and is disabled while the sign-out runs; works again after a failure', async () => {
    let fail!: (e: Error) => void;
    let calls = 0;
    render(
      <SignOutButton
        onSignOut={() => {
          calls += 1;
          return new Promise((_, reject) => (fail = reject));
        }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    const pending = screen.getByRole('button', { name: 'Signing out…' });
    expect(pending).toBeDisabled();
    await userEvent.click(pending);
    expect(calls).toBe(1);
    fail(new Error('redirect failed'));
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeEnabled();
  });
});
