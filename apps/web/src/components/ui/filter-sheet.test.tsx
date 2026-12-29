import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { SWIPE_CLOSE_PX } from './bottom-sheet.tsx';
import { activeFilters, FilterBar, showResults, type FilterSection } from './filter-sheet.tsx';

/** A small screen: sort, two quick filters and a Project filter, all in state. */
function Screen({ results = 'Show 3 tasks' }: { results?: string }) {
  const [sort, setSort] = useState('due');
  const [overdue, setOverdue] = useState(true);
  const [today, setToday] = useState(false);
  const [projects, setProjects] = useState<string[]>(['p1']);
  const sections: FilterSection[] = [
    {
      kind: 'choice',
      id: 'sort',
      label: 'Sort by',
      options: [
        { value: 'due', label: 'Due date' },
        { value: 'title', label: 'Title' },
      ],
      value: sort,
      onChange: setSort,
    },
    {
      kind: 'toggles',
      id: 'quick',
      label: 'Quick filters',
      items: [
        { id: 'overdue', label: 'Overdue', on: overdue, onChange: setOverdue },
        { id: 'today', label: 'Today', on: today, onChange: setToday },
      ],
    },
    {
      kind: 'multi',
      id: 'project',
      label: 'Project',
      options: [
        { value: 'p1', label: 'Move' },
        { value: 'p2', label: 'Kitchen' },
      ],
      selected: projects,
      onChange: setProjects,
    },
  ];
  return (
    <>
      <p data-testid="sort">{sort}</p>
      <FilterBar
        sections={sections}
        resultLabel={results}
        onReset={() => {
          setOverdue(false);
          setToday(false);
          setProjects([]);
        }}
      />
    </>
  );
}

// hidden: true: behind the open (modal) sheet the page is aria-hidden
const filtersButton = () => screen.getByRole('button', { name: /^Filters/, hidden: true });

describe('FilterBar', () => {
  it('the button counts the active filters; the chips list them and ✕ removes one', async () => {
    render(<Screen />);
    expect(filtersButton()).toHaveTextContent('Filters · 2');
    const chips = screen.getByRole('list', { name: 'Active filters' });
    expect(
      within(chips)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Overdue', 'Project: Move']);
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Overdue' }));
    expect(filtersButton()).toHaveTextContent('Filters · 1');
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Project: Move' }));
    expect(filtersButton()).toHaveTextContent(/^Filters$/);
    // no row when none is active
    expect(screen.queryByRole('list', { name: 'Active filters' })).toBeNull();
  });

  it('the sheet has every control; picks apply at once; Reset clears; "Show N" closes', async () => {
    render(<Screen />);
    await userEvent.click(filtersButton());
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Title' }));
    expect(screen.getByTestId('sort')).toHaveTextContent('title');
    // sort is not a filter: no chip for it
    expect(filtersButton()).toHaveTextContent('Filters · 2');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Today' }));
    expect(within(sheet).getByRole('button', { name: 'Today' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(filtersButton()).toHaveTextContent('Filters · 3');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Reset' }));
    expect(filtersButton()).toHaveTextContent(/^Filters$/);
    expect(within(sheet).getByRole('button', { name: 'Reset' })).toBeDisabled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Show 3 tasks' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(filtersButton()).toHaveFocus();
  });

  it('Escape closes the sheet and focus returns to the Filters button', async () => {
    render(<Screen />);
    await userEvent.click(filtersButton());
    await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(filtersButton()).toHaveFocus();
  });

  it('a tap outside (the scrim) closes it and focus returns', async () => {
    render(<Screen />);
    await userEvent.click(filtersButton());
    await screen.findByRole('dialog', { name: 'Filters' });
    const scrim = document.querySelector<HTMLElement>('[data-sheet-overlay]')!;
    await userEvent.click(scrim);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(filtersButton()).toHaveFocus();
  });

  it('a toggle pill shows its count; its chip does not', async () => {
    function Counted() {
      const [on, setOn] = useState(true);
      return (
        <FilterBar
          resultLabel="Show results"
          sections={[
            {
              kind: 'toggles',
              id: 'quick',
              label: 'Quick filters',
              items: [{ id: 'overdue', label: 'Overdue', on, onChange: setOn, count: 3 }],
            },
          ]}
        />
      );
    }
    render(<Counted />);
    expect(screen.getByRole('button', { name: 'Remove filter: Overdue' })).toHaveTextContent(
      /^Overdue$/,
    );
    await userEvent.click(filtersButton());
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    expect(within(sheet).getByRole('button', { name: 'Overdue · 3' })).toBeInTheDocument();
  });

  it('a swipe down past the threshold closes it; a short drag does not', async () => {
    render(<Screen />);
    await userEvent.click(filtersButton());
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    const handle = sheet.querySelector<HTMLElement>('[data-swipe-handle]')!;
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 130, pointerId: 1 });
    expect(sheet.style.transform).toBe('translateY(30px)');
    fireEvent.pointerUp(handle, { clientY: 130, pointerId: 1 });
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    expect(sheet.style.transform).toBe('');
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 100 + SWIPE_CLOSE_PX + 20, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 100 + SWIPE_CLOSE_PX + 20, pointerId: 1 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(filtersButton()).toHaveFocus();
  });
});

describe('activeFilters and showResults', () => {
  it('a choice with a default makes a chip only when it differs; its ✕ restores the default', () => {
    const changes: string[] = [];
    const chips = activeFilters([
      {
        kind: 'choice',
        id: 'space',
        label: 'Space',
        options: [
          { value: 'space', label: 'Home' },
          { value: 'all', label: 'All my spaces' },
        ],
        value: 'all',
        defaultValue: 'space',
        onChange: (v) => changes.push(v),
      },
    ]);
    expect(chips.map((c) => c.label)).toEqual(['Space: All my spaces']);
    chips[0]!.onRemove();
    expect(changes).toEqual(['space']);
  });

  it('"Show N tasks" when the whole result is known, else "Show results"', () => {
    expect(showResults(1, ['task', 'tasks'])).toBe('Show 1 task');
    expect(showResults(12, ['task', 'tasks'])).toBe('Show 12 tasks');
    expect(showResults(12, ['task', 'tasks'], false)).toBe('Show results');
    expect(showResults(undefined, ['task', 'tasks'])).toBe('Show results');
  });
});
