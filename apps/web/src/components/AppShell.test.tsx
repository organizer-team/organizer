import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { mockMatchMedia } from '../test-media.ts';
import { AppShell } from './AppShell.tsx';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';

describe('AppShell', () => {
  beforeEach(() => {
    localStorage.clear();
    mockMatchMedia();
  });

  it('toggles sidebar collapse with Cmd+\\ on wide layout', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/inbox`]}>
        <AppProviders>
          <AppShell spaceId={SPACE_ID} layout="wide">
            <div>Main content</div>
          </AppShell>
        </AppProviders>
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();

    await user.keyboard('{Meta>}\\{/Meta}');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    });

    await user.keyboard('{Control>}\\{/Control}');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
    });
  });

  it('opens CommandPalette with Cmd+K and closes on Escape', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/inbox`]}>
        <AppProviders>
          <AppShell spaceId={SPACE_ID} layout="wide">
            <div>Main content</div>
          </AppShell>
        </AppProviders>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();

    await user.keyboard('{Meta>}k{/Meta}');
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
    });
  });

  it('opens and closes the mobile drawer on narrow layout', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/inbox`]}>
        <AppProviders>
          <AppShell spaceId={SPACE_ID} layout="narrow">
            <div>Main content</div>
          </AppShell>
        </AppProviders>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('navigation', { name: 'Sidebar' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    expect(await screen.findByRole('navigation', { name: 'Sidebar' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('navigation', { name: 'Sidebar' })).not.toBeInTheDocument();
    });
  });
});
