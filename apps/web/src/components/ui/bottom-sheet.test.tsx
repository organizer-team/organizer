import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { showToast } from '../../lib/toast.ts';
import { Toaster } from '../Toaster.tsx';
import { BottomSheet } from './bottom-sheet.tsx';
import { Modal } from './dialog.tsx';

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

/** A sheet with a button that opens a second sheet from inside it. */
function Stacked() {
  const [lower, setLower] = useState(false);
  const [upper, setUpper] = useState(false);
  const [count, setCount] = useState(0);
  return (
    <BottomSheet
      open={lower}
      onOpenChange={setLower}
      trigger={<button type="button">Open panel</button>}
      title="Panel"
      data-testid="lower"
    >
      <button type="button" onClick={() => setCount((c) => c + 1)}>
        Count {count}
      </button>
      <BottomSheet
        open={upper}
        onOpenChange={setUpper}
        trigger={<button type="button">More</button>}
        title="Actions"
        data-testid="upper"
      >
        <button type="button">Archive</button>
      </BottomSheet>
    </BottomSheet>
  );
}

describe('a sheet opened from a sheet (2026-12-30)', () => {
  afterEach(() => vi.restoreAllMocks());

  async function openBoth() {
    const innerHeight = window.innerHeight;
    // the lower sheet's top edge 200 px below the top of the viewport
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this.dataset.testid === 'lower' ? 200 : innerHeight - 150;
      return { top, bottom: innerHeight, height: innerHeight - top } as DOMRect;
    });
    await userEvent.click(screen.getByRole('button', { name: 'Open panel' }));
    const lower = await screen.findByRole('dialog', { name: 'Panel' });
    await userEvent.click(screen.getByRole('button', { name: 'Count 0' }));
    const more = screen.getByRole('button', { name: 'More' });
    await userEvent.click(more);
    const upper = await screen.findByRole('dialog', { name: 'Actions' });
    return { lower, upper, more, innerHeight };
  }

  it('the top sheet is at least as tall as the lower one; the lower one stays with its state, handle hidden', async () => {
    render(<Stacked />);
    const { lower, upper, innerHeight } = await openBoth();
    // top edge at or above the lower one's: min-height = viewport - lower top
    await waitFor(() =>
      expect(upper.style.getPropertyValue('--sheet-floor')).toBe(`${innerHeight - 200}px`),
    );
    expect(upper.className).toContain('min-h-[min(var(--sheet-floor),calc(100dvh-3rem))]');
    expect(lower).toBeInTheDocument();
    expect(lower).toHaveAttribute('data-sheet-covered');
    expect(handleArea(lower)).toHaveClass('invisible');
    expect(handleArea(upper)).not.toHaveClass('invisible');
    expect(upper).not.toHaveAttribute('data-sheet-covered');
    // the lower sheet keeps its state
    expect(lower).toHaveTextContent('Count 1');
    // the lower one alone has no cover height
    expect(lower.style.getPropertyValue('--sheet-floor')).toBe('');
  });

  it('Escape closes only the top; focus returns to its opener; the lower handle is back', async () => {
    render(<Stacked />);
    const { lower, upper, more } = await openBoth();
    await waitFor(() => expect(upper.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Actions' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Panel' })).toBe(lower);
    await waitFor(() => expect(more).toHaveFocus());
    expect(handleArea(lower)).not.toHaveClass('invisible');
    expect(lower).not.toHaveAttribute('data-sheet-covered');
  });

  it('the handle and the scrim close only the top', async () => {
    render(<Stacked />);
    const { upper } = await openBoth();
    const handle = upper.querySelector<HTMLElement>('[data-sheet-handle]')!;
    fireEvent.pointerDown(handle, { clientY: 10, pointerId: 1, button: 0 });
    fireEvent.pointerUp(handle, { clientY: 10, pointerId: 1 });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Actions' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Panel' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await screen.findByRole('dialog', { name: 'Actions' });
    const scrims = screen.getAllByTestId('sheet-scrim');
    expect(scrims).toHaveLength(2);
    fireEvent.pointerDown(scrims.at(-1)!, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(scrims.at(-1)!, { button: 0, pointerId: 1 });
    fireEvent.click(scrims.at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Actions' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Panel' })).toBeInTheDocument();
  });
});

describe('more stacked sheets (2026-12-30)', () => {
  afterEach(() => vi.restoreAllMocks());

  it("a pointer press on the covered sheet's handle closes nothing", async () => {
    render(<Stacked />);
    await userEvent.click(screen.getByRole('button', { name: 'Open panel' }));
    const lower = await screen.findByRole('dialog', { name: 'Panel' });
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await screen.findByRole('dialog', { name: 'Actions' });
    const handle = lower.querySelector<HTMLElement>('[data-sheet-handle]')!;
    fireEvent.pointerDown(handle, { clientY: 10, pointerId: 1, button: 0 });
    fireEvent.pointerUp(handle, { clientY: 10, pointerId: 1 });
    await act(async () => undefined);
    expect(screen.getByRole('dialog', { name: 'Actions' })).toBeInTheDocument();
    // the covered one is hidden from assistive tech while the top one is open
    expect(lower).toHaveAttribute('data-state', 'open');
    expect(lower).toBeInTheDocument();
  });

  it('a trigger-less Modal opened from a button in a sheet returns focus to that button', async () => {
    function WithModal() {
      const [ask, setAsk] = useState(false);
      return (
        <BottomSheet open onOpenChange={() => undefined} title="Panel">
          <button type="button" onClick={() => setAsk(true)}>
            Delete
          </button>
          <Modal open={ask} onOpenChange={setAsk} title="Delete it?">
            <button type="button">Confirm</button>
          </Modal>
        </BottomSheet>
      );
    }
    render(<WithModal />);
    const del = await screen.findByRole('button', { name: 'Delete' });
    await userEvent.click(del);
    const modal = await screen.findByRole('dialog', { name: 'Delete it?' });
    await waitFor(() => expect(modal.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete it?' })).toBeNull());
    await waitFor(() => expect(del).toHaveFocus());
  });

  it('nested sheets mounted open in one commit stack by nesting (the inner one on top)', async () => {
    render(
      <BottomSheet open onOpenChange={() => undefined} title="Outer" data-testid="outer">
        <BottomSheet open onOpenChange={() => undefined} title="Inner" data-testid="inner">
          <p>Inner</p>
        </BottomSheet>
      </BottomSheet>,
    );
    const outer = await screen.findByTestId('outer');
    const inner = await screen.findByTestId('inner');
    await waitFor(() => expect(outer).toHaveAttribute('data-sheet-covered'));
    expect(inner).not.toHaveAttribute('data-sheet-covered');
  });

  it("a caller's min-h-* class never drops the cover floor", async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 200,
      height: 500,
    } as DOMRect);
    render(
      <BottomSheet open onOpenChange={() => undefined} title="Outer">
        <BottomSheet
          open
          onOpenChange={() => undefined}
          title="Inner"
          className="min-h-[min(36rem,calc(100dvh-3rem))]"
          data-testid="inner"
        >
          <p>Inner</p>
        </BottomSheet>
      </BottomSheet>,
    );
    const inner = await screen.findByTestId('inner');
    await waitFor(() => expect(inner.style.getPropertyValue('--sheet-floor')).not.toBe(''));
    expect(inner.className).toContain('min-h-[min(var(--sheet-floor),calc(100dvh-3rem))]');
    expect(inner.className).not.toContain('min-h-[min(36rem');
  });

  it('a sheet opened later outside any sheet goes on top of a nested one', async () => {
    function Later() {
      const [late, setLate] = useState(false);
      return (
        <>
          <BottomSheet open onOpenChange={() => undefined} title="Outer" data-testid="outer">
            <BottomSheet open onOpenChange={() => undefined} title="Inner" data-testid="inner">
              <button type="button" onClick={() => setLate(true)}>
                Late
              </button>
            </BottomSheet>
          </BottomSheet>
          <BottomSheet open={late} onOpenChange={setLate} title="Session" data-testid="session">
            <p>Session</p>
          </BottomSheet>
        </>
      );
    }
    render(<Later />);
    const inner = await screen.findByTestId('inner');
    fireEvent.click(screen.getByRole('button', { name: 'Late' }));
    const session = await screen.findByTestId('session');
    await waitFor(() => expect(inner).toHaveAttribute('data-sheet-covered'));
    expect(session).not.toHaveAttribute('data-sheet-covered');
    expect(screen.getByTestId('outer')).toHaveAttribute('data-sheet-covered');
  });
});

describe('the on-screen keyboard (2026-12-30)', () => {
  function fakeViewport(height: number) {
    const target = new EventTarget();
    const vv = Object.assign(target, { height, offsetTop: 0, offsetLeft: 0, scale: 1, width: 390 });
    vi.stubGlobal('visualViewport', vv);
    return {
      shrink(h: number, offsetTop = 0) {
        vv.height = h;
        vv.offsetTop = offsetTop;
        act(() => {
          vv.dispatchEvent(new Event('resize'));
        });
      },
    };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('sits on top of the keyboard and fits the visual viewport; the focused field scrolls into the body', async () => {
    const vp = fakeViewport(window.innerHeight);
    render(<Harness />);
    const sheet = await openSheet();
    expect(sheet.style.bottom).toBe('');
    expect(sheet).not.toHaveAttribute('data-keyboard');
    const body = sheet.querySelector<HTMLElement>('[data-sheet-body]')!;
    const choose = screen.getByRole('button', { name: 'Choose' });
    // the body is 100 px tall, scrolled to the top; the button lies at 300–340 px
    body.getBoundingClientRect = () => ({ top: 100, bottom: 200 }) as DOMRect;
    choose.getBoundingClientRect = () => ({ top: 300, bottom: 340 }) as DOMRect;
    choose.focus();
    vp.shrink(window.innerHeight - 300);
    expect(sheet).toHaveAttribute('data-keyboard');
    expect(sheet.style.bottom).toBe('300px');
    expect(sheet.style.maxHeight).toBe(`calc(${window.innerHeight - 300}px - 1.5rem)`);
    expect(sheet.style.minHeight).toBe('0px');
    expect(body.scrollTop).toBe(148);
    vp.shrink(window.innerHeight);
    expect(sheet.style.bottom).toBe('');
  });

  it('iOS: the visual viewport scrolled down (offsetTop): bottom = innerHeight - offsetTop - height', async () => {
    const vp = fakeViewport(window.innerHeight);
    render(<Harness />);
    const sheet = await openSheet();
    vp.shrink(window.innerHeight - 400, 100);
    expect(sheet.style.bottom).toBe('300px');
    expect(sheet.style.maxHeight).toBe(`calc(${window.innerHeight - 400}px - 1.5rem)`);
  });

  it('a sheet opened while the keyboard is up fits at once; closing all sheets forgets the inset', async () => {
    fakeViewport(window.innerHeight - 300);
    const first = render(<Harness />);
    const sheet = await openSheet();
    expect(sheet.style.bottom).toBe('300px');
    first.unmount();
    vi.stubGlobal('visualViewport', undefined);
    render(<Harness />);
    expect((await openSheet()).style.bottom).toBe('');
  });
});
