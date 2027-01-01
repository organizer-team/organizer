import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, fakeSession, seededQueryClient } from '../fixtures.ts';
import { mockMatchMedia } from '../test-media.ts';
import { SettingsIndex, SettingsPage } from './SettingsPage.tsx';

function renderAt(path: string, api = fakeApi()) {
  const router = createMemoryRouter(
    [
      { path: '/settings', element: <SettingsIndex /> },
      { path: '/settings/:section', element: <SettingsPage /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <AppProviders api={api} session={fakeSession()} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

describe('Settings', () => {
  it('Week starts on: saved on the profile (PATCH /api/me preferences.weekStart)', async () => {
    mockMatchMedia();
    const fake = fakeApi();
    const updateMe = vi.fn(fake.updateMe);
    renderAt('/settings/calendar', { ...fake, updateMe });
    const group = await screen.findByRole('group', { name: 'Week starts on' });
    expect(screen.getByRole('radio', { name: 'Monday' })).toBeChecked();
    expect(group).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Sunday' }));
    await waitFor(() =>
      expect(updateMe).toHaveBeenCalledWith({ preferences: { weekStart: 'sunday' } }),
    );
    expect(screen.getByRole('radio', { name: 'Sunday' })).toBeChecked();
  });

  it('Date format and Time format: saved on the profile (PATCH /api/me)', async () => {
    mockMatchMedia();
    const fake = fakeApi();
    const updateMe = vi.fn(fake.updateMe);
    renderAt('/settings/calendar', { ...fake, updateMe });
    expect(await screen.findByRole('group', { name: 'Date format' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'DMY (18 Dec)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '24-hour (14:05)' })).toBeChecked();

    await userEvent.click(screen.getByRole('radio', { name: 'ISO (2026-12-18)' }));
    await waitFor(() =>
      expect(updateMe).toHaveBeenCalledWith({ preferences: { dateFormat: 'iso' } }),
    );
    expect(screen.getByRole('radio', { name: 'ISO (2026-12-18)' })).toBeChecked();

    await userEvent.click(screen.getByRole('radio', { name: '12-hour (2:05 PM)' }));
    await waitFor(() =>
      expect(updateMe).toHaveBeenCalledWith({ preferences: { timeFormat: '12h' } }),
    );
    expect(screen.getByRole('radio', { name: '12-hour (2:05 PM)' })).toBeChecked();
  });

  it('shows the app version in About', async () => {
    mockMatchMedia();
    renderAt('/settings/about');
    expect(await screen.findByText(/^Organizer dev ·/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
  });

  it('/settings redirects to Profile on a wide screen; the section nav switches routes', async () => {
    mockMatchMedia({ width: 1440 });
    const router = renderAt('/settings');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/profile'));
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('link', { name: 'Appearance' }));
    expect(router.state.location.pathname).toBe('/settings/appearance');
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Profile' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Account' }));
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeInTheDocument();
  });

  it('below 768 px: the section list first, a section opens with ‹ Back', async () => {
    mockMatchMedia({ width: 400 });
    const router = renderAt('/settings');
    await userEvent.click(await screen.findByRole('link', { name: 'Appearance' }));
    expect(router.state.location.pathname).toBe('/settings/appearance');
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: '‹ Back' }));
    expect(router.state.location.pathname).toBe('/settings');
    expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeInTheDocument();
  });

  it('an unknown section goes to Profile', async () => {
    mockMatchMedia();
    const router = renderAt('/settings/nope');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/profile'));
  });
});
