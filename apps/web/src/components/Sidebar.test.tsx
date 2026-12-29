import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { sampleSpaces } from '../fixtures.ts';
import { LAST_SPACE_KEY } from '../lib/last-space.ts';
import { Sidebar } from './Sidebar.tsx';
import { TooltipProvider } from './ui/tooltip.tsx';

const S = sampleSpaces[1]!.id;
const counts = { inbox: 4, inboxReady: 0, projects: 4, areas: 5, tasks: 8 };

function renderSidebar(collapsed = false, shown: Partial<Record<string, number>> = counts) {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={[`/s/${S}/inbox`]}>
        <Sidebar spaceId={S} spaces={sampleSpaces} collapsed={collapsed} counts={shown} />
      </MemoryRouter>
    </TooltipProvider>,
  );
}

describe('Sidebar counts (Sidebar.dc.html)', () => {
  it('shows the counts of Inbox, Projects, Areas and Tasks right of the entries', () => {
    renderSidebar();
    expect(screen.getByTestId('count-inbox')).toHaveTextContent('4');
    expect(screen.getByTestId('count-projects')).toHaveTextContent('4');
    expect(screen.getByTestId('count-areas')).toHaveTextContent('5');
    expect(screen.getByTestId('count-tasks')).toHaveTextContent('8');
    expect(screen.queryByTestId('count-agenda')).toBeNull();
    expect(screen.queryByTestId('count-resources')).toBeNull();
    // the link's name stays the entry's title
    expect(screen.getByRole('link', { name: 'Inbox' })).toContainElement(
      screen.getByTestId('count-inbox'),
    );
    // screen readers hear the count as the link's description
    expect(screen.getByRole('link', { name: 'Inbox' })).toHaveAccessibleDescription('4 items');
    expect(screen.getByRole('link', { name: 'Tasks' })).toHaveAccessibleDescription('8 open tasks');
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveAccessibleDescription(
      '4 active projects',
    );
  });

  it('hides the counts in the rail', () => {
    renderSidebar(true);
    expect(screen.queryByTestId('count-inbox')).toBeNull();
    expect(screen.getByRole('link', { name: 'Inbox' })).not.toHaveAccessibleDescription();
  });

  it('hides a count of 0 and its description, keeps the others', () => {
    renderSidebar(false, { inbox: 0, inboxReady: 0, projects: 0, areas: 2, tasks: 0 });
    expect(screen.queryByTestId('count-inbox')).toBeNull();
    expect(screen.queryByTestId('count-projects')).toBeNull();
    expect(screen.queryByTestId('count-tasks')).toBeNull();
    expect(screen.getByTestId('count-areas')).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: 'Inbox' })).not.toHaveAccessibleDescription();
    expect(screen.getByRole('link', { name: 'Inbox' })).not.toHaveAttribute('aria-describedby');
    expect(screen.getByRole('link', { name: 'Areas' })).toHaveAccessibleDescription(
      '2 active areas',
    );
  });
});

describe('Space switcher (WSpaces.dc.html)', () => {
  it('"(personal)" after the personal space and the Deleted spaces count', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    render(
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/s/${S}/inbox`]}>
          <Sidebar spaceId={S} spaces={sampleSpaces} deletedSpacesCount={2} />
        </MemoryRouter>
      </TooltipProvider>,
    );
    screen.getByRole('button', { name: /Space:/ }).focus();
    await userEvent.keyboard('{Enter}');
    const personal = sampleSpaces.find((s) => s.isPersonal)!;
    const personalRow = (await screen.findByText(personal.name, { selector: 'span' })).closest(
      'span',
    )!;
    expect(personalRow).toHaveTextContent(`${personal.name} (personal)`);
    expect(screen.getByText('Deleted spaces').parentElement).toHaveTextContent('Deleted spaces2');
  });

  it('the switcher records the chosen space itself', async () => {
    localStorage.removeItem(LAST_SPACE_KEY);
    render(
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/s/${S}/inbox`]}>
          <Sidebar spaceId={S} spaces={sampleSpaces} />
        </MemoryRouter>
      </TooltipProvider>,
    );
    screen.getByRole('button', { name: /Space:/ }).focus();
    await userEvent.keyboard('{Enter}');
    const other = sampleSpaces.find((s) => s.id !== S)!;
    await userEvent.click(
      await screen.findByRole('menuitemradio', { name: new RegExp(other.name) }),
    );
    expect(localStorage.getItem(LAST_SPACE_KEY)).toBe(other.id);
  });
});
