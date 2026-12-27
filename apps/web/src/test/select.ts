import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** Opens a `Select` (components/ui/select.tsx) and chooses the option with that name. */
export async function chooseOption(combobox: HTMLElement, name: string | RegExp): Promise<void> {
  await userEvent.click(combobox);
  await userEvent.click(within(listboxOf(combobox)).getByRole('option', { name }));
}

/** The listbox a `Select` controls (hidden while closed). */
export function listboxOf(combobox: HTMLElement): HTMLElement {
  const id = combobox.getAttribute('aria-controls');
  const list = id ? document.getElementById(id) : null;
  if (!list) throw new Error('no listbox for this combobox');
  return list;
}
