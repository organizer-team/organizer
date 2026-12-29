import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { MultiPicker, PICKER_CHIPS_MAX, PICKER_LIST_MAX } from './multi-picker.tsx';

const LONG = 'Learning Spanish and preparing for the B2 exam in June';
const names = ['Car', 'Family', 'Garden', 'Health', 'Home', LONG, 'Money', 'Travel', 'Work'];
const options = names.map((title, i) => ({ id: `a${i}`, title }));

function Harness({ initial = [] as string[] }) {
  const [selected, setSelected] = useState(initial);
  return (
    <MultiPicker
      label="Areas"
      placeholder="Search areas"
      options={options}
      selected={selected}
      onToggle={(id, on) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)))}
    />
  );
}

describe('MultiPicker (decision 6, P13Escalate, P13EscalateOverflow)', () => {
  it('chips with ✕, the input last; the list stays open for several picks', async () => {
    render(<Harness />);
    expect(screen.queryByRole('group', { name: 'Areas: choose' })).toBeNull();
    await userEvent.click(screen.getByLabelText('Areas'));
    const list = screen.getByRole('group', { name: 'Areas: choose' });
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Home' }));
    await userEvent.click(within(list).getByRole('checkbox', { name: 'Money' }));
    // still open after two picks
    expect(screen.getByRole('group', { name: 'Areas: choose' })).toBeVisible();
    const field = document.querySelector('[data-picker-field]')!;
    const chips = [...field.querySelectorAll('[title]')].map((c) => c.textContent);
    expect(chips).toEqual(['Home', 'Money']);
    expect(field.lastElementChild).toBe(screen.getByLabelText('Areas'));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Home' }));
    expect(within(list).getByRole('checkbox', { name: 'Home' })).not.toBeChecked();
    // the search filters the list
    await userEvent.type(screen.getByLabelText('Areas'), 'ga');
    expect(
      within(list)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')?.textContent),
    ).toEqual(['Garden']);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Areas: choose' })).toBeNull();
  });

  it('overflow: chips truncate with the full name as title, the field and the list scroll inside', async () => {
    render(<Harness initial={options.map((o) => o.id)} />);
    const field = document.querySelector<HTMLElement>('[data-picker-field]')!;
    expect(field.style.maxHeight).toBe(`${PICKER_CHIPS_MAX}px`);
    expect(field).toHaveClass('overflow-y-auto');
    const long = screen.getByTitle(LONG);
    expect(long).toHaveClass('max-w-[200px]');
    expect(long.firstElementChild).toHaveClass('truncate');
    expect(screen.getByRole('button', { name: `Remove ${LONG}` })).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Areas'));
    const list = document.querySelector<HTMLElement>('[data-picker-list]')!;
    expect(list.style.maxHeight).toBe(`${PICKER_LIST_MAX}px`);
    expect(list).toHaveClass('overflow-y-auto');
  });

  it('opens upward when there is no room below the field', async () => {
    render(<Harness />);
    const field = document.querySelector<HTMLElement>('[data-picker-field]')!;
    field.getBoundingClientRect = () =>
      ({ top: window.innerHeight - 60, bottom: window.innerHeight - 20 }) as DOMRect;
    await userEvent.click(screen.getByLabelText('Areas'));
    const list = document.querySelector<HTMLElement>('[data-picker-list]')!;
    expect(list).toHaveAttribute('data-upward', 'true');
    // above the field in the order
    expect(list.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
