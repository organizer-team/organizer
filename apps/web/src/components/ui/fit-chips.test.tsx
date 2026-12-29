import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FitChips, fitChipCount } from './fit-chips.tsx';

describe('fitChipCount', () => {
  it('all chips when they fit', () => {
    expect(fitChipCount([50, 50], 4, 104, 30)).toBe(2);
  });
  it('whole chips only, leaving room for "+N" and its gap', () => {
    // 60 + 4 + 60 = 124 > 130 - 30 - 4 = 96: one chip
    expect(fitChipCount([60, 60, 60], 4, 130, 30)).toBe(1);
    expect(fitChipCount([60, 60, 60], 4, 160, 30)).toBe(2);
  });
  it('none fits: only "+N"', () => {
    expect(fitChipCount([120, 60], 4, 100, 30)).toBe(0);
  });
});

describe('FitChips', () => {
  afterEach(() => vi.restoreAllMocks());
  const chips = ['Alpha', 'Beta', 'Gamma', 'Delta'].map((t) => ({
    key: t,
    node: <span>{t}</span>,
  }));

  /** A one-line layout: each chip 80 px, gap 4, the cell `cell` px, "+N" 30 px. */
  function layout(cell: number, wrap = 'nowrap') {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.part === 'more-chips') return 30;
      return this.hasAttribute('data-chip') ? 80 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.part === 'chips' ? cell : 0;
    });
    const real = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      const s = real(el);
      return new Proxy(s, {
        get: (t, k) =>
          k === 'flexWrap' ? wrap : k === 'columnGap' ? '4px' : (Reflect.get(t, k) as unknown),
      });
    });
  }

  it('shows the whole chips that fit, then "+N"; the rest stay for assistive tech', () => {
    layout(150); // room for chips: 150 - 30 - 4 = 116, so one 80 px chip and "+3"
    render(<FitChips label="Links" chips={chips} />);
    const list = screen.getByRole('list', { name: 'Links' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).not.toHaveClass('sr-only');
    for (const i of [1, 2, 3]) expect(items[i]).toHaveClass('sr-only', 'focus-within:not-sr-only');
    const more = document.querySelector('[data-part="more-chips"]')!;
    expect(more).toHaveTextContent('+3');
    expect(more).not.toHaveClass('invisible');
    // "+N" is outside the clipping box
    expect(list).not.toContainElement(more as HTMLElement);
  });

  it('no chip fits: only "+N"', () => {
    layout(60);
    render(<FitChips label="Links" chips={chips} />);
    expect(document.querySelector('[data-part="more-chips"]')).toHaveTextContent('+4');
    expect(screen.getAllByRole('listitem').every((li) => li.classList.contains('sr-only'))).toBe(
      true,
    );
  });

  it('all fit, or the chips wrap (two-line rows): all shown, no "+N"', () => {
    layout(400);
    const { unmount } = render(<FitChips label="Links" chips={chips} />);
    expect(document.querySelector('[data-part="more-chips"]')).toBeNull();
    unmount();
    vi.restoreAllMocks();
    layout(100, 'wrap');
    render(<FitChips label="Links" chips={chips} />);
    expect(document.querySelector('[data-part="more-chips"]')).toBeNull();
    expect(screen.getAllByRole('listitem').some((li) => li.classList.contains('sr-only'))).toBe(
      false,
    );
  });

  it('measures again when a chip is renamed', () => {
    layout(200); // room 166: two 80 px chips
    const named = (first: string) =>
      chips.map((c, i) =>
        i === 0 ? { key: c.key, text: first, node: <span>{first}</span> } : { ...c, text: c.key },
      );
    const { rerender } = render(<FitChips label="Links" chips={named('Alpha')} />);
    expect(document.querySelector('[data-part="more-chips"]')).toHaveTextContent('+2');
    // the renamed first chip is now 170 px: none fits any more
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.part === 'more-chips') return 30;
      if (!this.hasAttribute('data-chip')) return 0;
      return this.textContent === 'Alpha, renamed to something long' ? 170 : 80;
    });
    rerender(<FitChips label="Links" chips={named('Alpha, renamed to something long')} />);
    expect(document.querySelector('[data-part="more-chips"]')).toHaveTextContent('+4');
  });

  it('fitted: the chips box shrinks with the cell (max width, not a fixed one)', () => {
    layout(150);
    render(<FitChips label="Links" chips={chips} />);
    const list = screen.getByRole('list', { name: 'Links' });
    expect(list.style.maxWidth).toBe('80px');
    expect(list.style.minWidth).toBe('0px');
    expect(list.style.width).toBe('');
    expect(list.style.flexGrow).toBe('1');
    expect(list.style.flexShrink).toBe('1');
  });
});
