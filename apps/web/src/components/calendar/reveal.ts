import { useEffect } from 'react';

const MARGIN = 8;

/** The scrollable ancestors of `el`, nearest first (the grid, the page's main, the document). */
function scrollers(el: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) out.push(p);
  }
  const doc = document.scrollingElement as HTMLElement | null;
  if (doc && !out.includes(doc)) out.push(doc);
  return out;
}

/**
 * Scrolls so `el` (the draft frame, the edited event's block) is in view (2026-12-30): inside each
 * scrollable ancestor, nearest first; below 1024 px also above the bottom sheet's top edge (the
 * sheet's height from the bottom of the window, not its animated position).
 */
export function revealInGrid(el: HTMLElement) {
  const sheet = document.querySelector<HTMLElement>('[data-sheet-content]');
  const limit = window.innerHeight - (sheet?.offsetHeight ?? 0);
  scrollers(el).forEach((s, i) => {
    const box =
      s === document.scrollingElement
        ? { top: 0, bottom: window.innerHeight }
        : s.getBoundingClientRect();
    // the grid itself: into its own view; the page around it: also above the sheet
    const top = Math.max(box.top, 0) + MARGIN;
    const bottom = (i === 0 ? box.bottom : Math.min(box.bottom, limit)) - MARGIN;
    const r = el.getBoundingClientRect();
    if (r.top < top) s.scrollTop -= top - r.top;
    else if (r.bottom > bottom) {
      // never so far that its top leaves the view (a frame taller than the room shows its start)
      const by = Math.min(r.bottom - bottom, r.top - top);
      if (by > 0) s.scrollTop += by;
    }
  });
}

/**
 * While a calendar drag runs no page text is selected (2026-12-30): `data-calendar-dragging` on
 * the body (styles.css: `user-select: none`, text inputs excepted).
 */
export function useNoTextSelection(active: boolean) {
  useEffect(() => {
    if (!active) return;
    document.body.setAttribute('data-calendar-dragging', '');
    window.getSelection?.()?.removeAllRanges();
    return () => document.body.removeAttribute('data-calendar-dragging');
  }, [active]);
}
