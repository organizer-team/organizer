import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, fakeSession, seededQueryClient } from '../fixtures.ts';
import { mockMatchMedia } from '../test-media.ts';
import { SettingsPage } from './SettingsPage.tsx';

describe('Settings', () => {
  it('Week starts on: saved on the profile (PATCH /api/me preferences.weekStart)', async () => {
    mockMatchMedia();
    const fake = fakeApi();
    const updateMe = vi.fn(fake.updateMe);
    render(
      <AppProviders
        api={{ ...fake, updateMe }}
        session={fakeSession()}
        queryClient={seededQueryClient()}
      >
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </AppProviders>,
    );
    const group = await screen.findByRole('group', { name: 'Week starts on' });
    expect(screen.getByRole('radio', { name: 'Monday' })).toBeChecked();
    expect(group).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Sunday' }));
    await waitFor(() =>
      expect(updateMe).toHaveBeenCalledWith({ preferences: { weekStart: 'sunday' } }),
    );
    expect(screen.getByRole('radio', { name: 'Sunday' })).toBeChecked();
  });

  it('shows the app version', async () => {
    mockMatchMedia();
    render(
      <AppProviders api={fakeApi()} session={fakeSession()} queryClient={seededQueryClient()}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </AppProviders>,
    );
    expect(await screen.findByText('Version dev')).toBeInTheDocument();
  });
});
