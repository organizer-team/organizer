import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { showToast } from '../../lib/toast.ts';
import { Toaster } from '../Toaster.tsx';
import { BottomSheet } from './bottom-sheet.tsx';

/** A sheet with a trigger; `guard` returning false keeps it open (a dirty form's guard). */
function Harness({ guard }: { guard?: () => boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => {
        if (!o && guard && !guard()) return;
        setOpen(o);
      }}
      trigger={<button type="button">Open sheet</button>}
      title="Move"
    >
      <p data-testid="content">Inside</p>
      <button type="button">Choose</button>
    </BottomSheet>
  );
}

async function openSheet() {
  await userEvent.click(screen.getByRole('button', { name: 'Open sheet' }));
  return screen.findByRole('dialog', { name: 'Move' });
}

const handleArea = (sheet: HTMLElement) => sheet.querySelector<HTMLElement>('[data-swipe-handle]')!;

/** A drag on `el` from y 100 by `dy`, `ms` long in total (performance.now is mocked). */
function drag(el: HTMLElement, dy: number, ms: number) {
  let t = 1000;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => t);
  fireEvent.pointerDown(el, { clientY: 100, pointerId: 1, button: 0 });
  t += ms / 2;
  fireEvent.pointerMove(el, { clientY: 100 + dy / 2, pointerId: 1 });
  t += ms / 2;
  fireEvent.pointerMove(el, { clientY: 100 + dy, pointerId: 1 });
  fireEvent.pointerUp(el, { clientY: 100 + dy, pointerId: 1 });
  now.mockRestore();
}

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: reduce && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('BottomSheet', () => {
  it('has a grab handle that is a "Close" button at the top, 44 px tall', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    const handle = screen.getByRole('button', { name: 'Close' });
    expect(handleArea(sheet)).toContainElement(handle);
    expect(handle).toHaveClass('h-11');
    expect(sheet).toHaveAttribute('data-sheet-content');
  });

  // jsdom has no layout: the classes here, the heights in e2e/overlays.spec.ts
  it('is as tall as its content, at most nearly the full height; the body scrolls', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    expect(sheet).toHaveClass(
      'max-h-[calc(100dvh-3rem)]',
      'min-[600px]:max-h-[calc(100dvh-1.5rem)]',
    );
    expect(sheet.className).not.toMatch(/(^|\s)(min-\[600px\]:)?h-\[/);
    const body = sheet.querySelector('[data-sheet-body]')!;
    expect(body).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(body).toContainElement(screen.getByTestId('content'));
  });

  it('a slow drag of the handle under 30 % of its height follows the pointer and snaps back', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    const area = handleArea(sheet);
    let t = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    fireEvent.pointerDown(area, { clientY: 100, pointerId: 1, button: 0 });
    t += 500;
    fireEvent.pointerMove(area, { clientY: 200, pointerId: 1 });
    expect(sheet.style.transform).toBe('translateY(100px)');
    t += 500;
    fireEvent.pointerUp(area, { clientY: 200, pointerId: 1 });
    expect(sheet.style.transform).toBe('');
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument();
  });

  it('a drag past 30 % of its height closes it; focus returns to the trigger', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    // jsdom has no layout: the height is the window's (768 px), 30 % = 230 px
    drag(handleArea(sheet), 300, 2000);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Open sheet' })).toHaveFocus();
  });

  it('a short sheet: the release distance is 30 % of its height but at least 120 px', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    // a 200 px sheet: 30 % is 60 px, so 120 px applies
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue({ height: 200 } as DOMRect);
    drag(handleArea(sheet), 100, 2000);
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument();
    drag(handleArea(sheet), 130, 2000);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a tall sheet: 30 % of its height applies when it is above 120 px', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue({ height: 600 } as DOMRect);
    drag(handleArea(sheet), 170, 2000);
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument();
    drag(handleArea(sheet), 190, 2000);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a fast downward flick closes it even under the distance', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    drag(handleArea(sheet), 60, 40); // 1.5 px/ms
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a drag that starts in the content does not move the sheet', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    const content = screen.getByTestId('content');
    fireEvent.pointerDown(content, { clientY: 100, pointerId: 1, button: 0 });
    fireEvent.pointerMove(content, { clientY: 400, pointerId: 1 });
    expect(sheet.style.transform).toBe('');
    fireEvent.pointerUp(content, { clientY: 400, pointerId: 1 });
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument();
  });

  it('Escape closes it and focus returns to the trigger', async () => {
    render(<Harness />);
    await openSheet();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Open sheet' })).toHaveFocus();
  });

  it('a tap on the scrim closes it', async () => {
    render(<Harness />);
    await openSheet();
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Enter on the handle closes it', async () => {
    render(<Harness />);
    await openSheet();
    act(() => screen.getByRole('button', { name: 'Close' }).focus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('focus is trapped inside while open', async () => {
    render(<Harness />);
    const sheet = await openSheet();
    for (let i = 0; i < 5; i++) {
      await userEvent.tab();
      expect(sheet).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it('a guard that refuses (unsaved input) keeps it open after a drag, Escape or the handle', async () => {
    const guard = vi.fn(() => false);
    render(<Harness guard={guard} />);
    const sheet = await openSheet();
    drag(handleArea(sheet), 300, 2000);
    await waitFor(() => expect(sheet.style.transform).toBe(''));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(guard).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument();
  });

  it('snaps back with a transform transition; with reduced motion without one', async () => {
    mockReducedMotion(false);
    const { unmount } = render(<Harness />);
    let sheet = await openSheet();
    drag(handleArea(sheet), 50, 2000);
    expect(sheet.style.transition).toContain('transform');
    unmount();

    mockReducedMotion(true);
    render(<Harness />);
    sheet = await openSheet();
    drag(handleArea(sheet), 50, 2000);
    expect(sheet.style.transition).toBe('');
    expect(sheet.style.transform).toBe('');
  });

  it('a toast shown while it is open is inside it: announced and reachable with Tab', async () => {
    const undo = vi.fn();
    render(
      <>
        <Harness />
        <Toaster />
      </>,
    );
    const sheet = await openSheet();
    act(() => {
      showToast('Task updated', { action: { label: 'Undo', onClick: undo } });
    });
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Task updated');
    expect(sheet).toContainElement(status);
    const button = screen.getByRole('button', { name: 'Undo' });
    let reached = false;
    for (let i = 0; i < 6 && !reached; i++) {
      await userEvent.tab();
      reached = document.activeElement === button;
    }
    expect(reached).toBe(true);
    await userEvent.keyboard('{Enter}');
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument();
    // closed: back on the page
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
