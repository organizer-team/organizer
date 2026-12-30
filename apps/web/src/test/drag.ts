import { fireEvent } from '@testing-library/react';
import { vi } from 'vitest';

// Pointer drags of the SortableList / SortableColumns in jsdom, which has no layout: a fake layout
// (getBoundingClientRect) from the DOM order, and pointer events with coordinates.

/** Each item is 90 px high in a 100 px slot; columns are 500 px wide, 20 px apart. */
export const SLOT = 100;
export const COL_W = 500;
const COL_GAP = 20;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

const itemsIn = (el: Element) => el.querySelectorAll(':scope > [data-sort-id]').length;

/**
 * A fake layout: `two` columns side by side (column c at x = c × 520), or `one` stacked (the right
 * group starts 20 px under the left group's end, where the divider is). A single list is column 0.
 */
export function mockLayout(layout: 'one' | 'two' = 'two') {
  const columnOf = (el: Element) =>
    Number(el.closest('[data-column]')?.getAttribute('data-column') ?? 0);
  const columnTop = (el: Element, c: number) => {
    if (layout === 'two' || c === 0) return 0;
    const first = el.closest('[role="list"]')?.querySelector('[data-column="0"]');
    return (first ? Math.max(itemsIn(first), 1) : 1) * SLOT + COL_GAP;
  };
  const columnLeft = (c: number) => (layout === 'two' ? c * (COL_W + COL_GAP) : 0);
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this.hasAttribute('data-sort-id')) {
      const c = columnOf(this);
      const siblings = [...(this.parentElement?.querySelectorAll(':scope > [data-sort-id]') ?? [])];
      const i = siblings.indexOf(this);
      return rect(columnLeft(c), columnTop(this, c) + i * SLOT, COL_W, SLOT - 10);
    }
    if (this.hasAttribute('data-column') || (this.tagName === 'UL' && itemsIn(this) > 0)) {
      const c = columnOf(this);
      return rect(columnLeft(c), columnTop(this, c), COL_W, Math.max(itemsIn(this), 1) * SLOT);
    }
    if (this.getAttribute('role') === 'list') return rect(0, 0, 2 * COL_W + COL_GAP, 1200);
    return rect(0, 0, 0, 0);
  });
}

/** The centre of slot `index` of column `col` (two columns side by side). */
export function at(col: number, index: number, layout: 'one' | 'two' = 'two', leftCount = 1) {
  const top = layout === 'two' || col === 0 ? 0 : Math.max(leftCount, 1) * SLOT + COL_GAP;
  return {
    x: (layout === 'two' ? col * (COL_W + COL_GAP) : 0) + COL_W / 2,
    y: top + index * SLOT + SLOT / 2,
  };
}

/** Presses the handle and moves the pointer through `points`; the drag stays open. */
export function startDrag(handle: Element, points: { x: number; y: number }[]) {
  const first = points[0] ?? { x: 0, y: 0 };
  fireEvent.pointerDown(handle, {
    button: 0,
    pointerId: 1,
    clientX: first.x,
    clientY: first.y,
  });
  for (const p of points.slice(1))
    fireEvent.pointerMove(window, { pointerId: 1, clientX: p.x, clientY: p.y });
}

export function release(point: { x: number; y: number }) {
  fireEvent.pointerUp(window, { pointerId: 1, clientX: point.x, clientY: point.y });
}

/** The ids (data-sort-id) in each column, in DOM order. */
export function columnIds(root: Element): string[][] {
  const cols = [...root.querySelectorAll('[data-column]')];
  const of = (el: Element) =>
    [...el.querySelectorAll(':scope > [data-sort-id]')].map((i) => i.getAttribute('data-sort-id'));
  return (cols.length ? cols : [root]).map(of) as string[][];
}
