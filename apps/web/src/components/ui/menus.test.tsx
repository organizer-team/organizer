import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MoreHorizontal } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMatchMedia } from '../../test-media.ts';
import { ItemTypeMenuItems } from '../item/ItemMenu.tsx';
import { Button } from './button.tsx';
import { useState } from 'react';
import { Modal } from './dialog.tsx';
import { ActionMenu, ActionMenuItem } from './menus.tsx';

afterEach(() => vi.unstubAllGlobals());

const item = {
  type: 'task' as const,
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Call Anna',
  version: 1,
  home: 'tasks' as const,
  folderId: null,
};

function renderMenu() {
  const onChangeType = vi.fn();
  const onArchive = vi.fn();
  render(
    <ActionMenu
      label="Actions for Call Anna"
      trigger={
        <Button variant="ghost" size="icon" aria-label="Actions for Call Anna">
          <MoreHorizontal aria-hidden="true" />
        </Button>
      }
    >
      <ItemTypeMenuItems item={item} onChangeType={onChangeType} onEscalate={() => undefined} />
      <ActionMenuItem onSelect={onArchive}>Archive</ActionMenuItem>
    </ActionMenu>,
  );
  return { onChangeType, onArchive, trigger: screen.getByRole('button', { name: /Actions/ }) };
}

describe('ActionMenu with the Change type submenu', () => {
  it('wide: a dropdown with a flyout submenu', async () => {
    mockMatchMedia({ width: 1024 });
    const { onChangeType } = renderMenu();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Call Anna' }));
    const menu = await screen.findByRole('menu');
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Change type' }));
    const sub = await screen.findByRole('menu', { name: 'Change type' });
    expect(within(sub).getByText('It will move back to the Inbox')).toBeVisible();
    await userEvent.click(within(sub).getByRole('menuitem', { name: /Event/ }));
    expect(onChangeType).toHaveBeenCalledWith('event');
  });

  it('narrow: a bottom sheet; the submenu drills down in place with a Back button', async () => {
    mockMatchMedia({ width: 390 });
    const { onChangeType, trigger } = renderMenu();
    await userEvent.click(trigger);
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Call Anna' });
    expect(screen.queryByRole('menu')).toBeNull();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Change type' }));
    // the content is replaced, not a flyout
    const back = within(sheet).getByRole('button', { name: 'Back' });
    await waitFor(() => expect(back).toHaveFocus());
    expect(within(sheet).queryByRole('button', { name: 'Archive' })).toBeNull();
    const group = within(sheet).getByRole('group', { name: 'Change type' });
    expect(within(group).getByText('It will move back to the Inbox')).toBeVisible();
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([expect.stringContaining('Event'), 'Document', 'Inbox entry']);
    await userEvent.click(back);
    expect(within(sheet).getByRole('button', { name: 'Archive' })).toBeVisible();
    // focus returns to the submenu row that was used
    await waitFor(() =>
      expect(within(sheet).getByRole('button', { name: 'Change type' })).toHaveFocus(),
    );
    await userEvent.click(within(sheet).getByRole('button', { name: 'Change type' }));
    await userEvent.click(within(sheet).getByRole('button', { name: /^Document/ }));
    expect(onChangeType).toHaveBeenCalledWith('document');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('narrow: drilling keeps the sheet height; the header has a back arrow and the title', async () => {
    mockMatchMedia({ width: 390 });
    const { trigger } = renderMenu();
    await userEvent.click(trigger);
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Call Anna' });
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue({ height: 420, top: 424 } as DOMRect);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Change type' }));
    expect(sheet.style.getPropertyValue('--sheet-floor')).toBe('420px');
    // clamped to the maximum height on a short window
    expect(sheet.className).toContain('min-h-[min(var(--sheet-floor),calc(100dvh-3rem))]');
    const header = sheet.querySelector<HTMLElement>('[data-menu-sheet-header]')!;
    expect(within(header).getByRole('button', { name: 'Back' })).toBeVisible();
    expect(header).toHaveTextContent('Change type');
    await userEvent.click(within(header).getByRole('button', { name: 'Back' }));
    expect(within(sheet).getByRole('button', { name: 'Archive' })).toBeVisible();
    expect(sheet.querySelector('[data-menu-sheet-header]')).toBeNull();
  });

  it('narrow: a plain entry runs and closes the sheet; Escape closes it too', async () => {
    mockMatchMedia({ width: 390 });
    const { onArchive, trigger } = renderMenu();
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(trigger);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });
});

describe('a Modal opened from a ⋯ sheet entry', () => {
  it('390 px: Escape closes it and focus returns to the ⋯ trigger', async () => {
    mockMatchMedia({ width: 390 });
    function WithConfirm() {
      const [ask, setAsk] = useState(false);
      return (
        <>
          <ActionMenu
            label="Actions for Call Anna"
            trigger={
              <Button variant="ghost" size="icon" aria-label="Actions for Call Anna">
                <MoreHorizontal aria-hidden="true" />
              </Button>
            }
          >
            <ActionMenuItem onSelect={() => setAsk(true)}>Delete</ActionMenuItem>
          </ActionMenu>
          <Modal open={ask} onOpenChange={setAsk} title="Delete Call Anna?">
            <button type="button">Confirm</button>
          </Modal>
        </>
      );
    }
    render(<WithConfirm />);
    const trigger = screen.getByRole('button', { name: 'Actions for Call Anna' });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const modal = await screen.findByRole('dialog', { name: 'Delete Call Anna?' });
    await waitFor(() => expect(modal.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
