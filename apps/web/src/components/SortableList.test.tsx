import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { at, columnIds, mockLayout, release, startDrag } from '../test/drag.ts';
import { SortableColumns, SortableList, type Placement } from './SortableList.tsx';

interface Card {
  id: string;
  column: number;
}

afterEach(() => vi.restoreAllMocks());

/** Columns that apply every move locally (like the optimistic update), and record it. */
function Columns({
  initial,
  layout = 'two',
  manual = true,
  onMove = () => undefined,
}: {
  initial: Card[];
  layout?: 'one' | 'two';
  manual?: boolean;
  onMove?: (id: string, to: Placement) => void;
}) {
  const [cards, setCards] = useState(initial);
  return (
    <SortableColumns
      aria-label="Cards"
      items={cards}
      getId={(c) => c.id}
      getLabel={(c) => c.id}
      columnOf={manual ? (c) => c.column : undefined}
      enabled
      layout={layout}
      onMove={(id, to) => {
        onMove(id, to);
        setCards((all) => {
          const moving = { ...all.find((c) => c.id === id)!, column: to.col };
          const rest = all.filter((c) => c.id !== id);
          const inCol = rest.filter((c) => c.column === to.col);
          const after = inCol[to.index];
          const i = after ? rest.indexOf(after) : rest.length;
          rest.splice(i, 0, moving);
          return [...rest.filter((c) => c.column === 0), ...rest.filter((c) => c.column === 1)];
        });
      }}
      renderItem={(c, handle) => (
        <article>
          {handle}
          <h2>{c.id}</h2>
        </article>
      )}
    />
  );
}

const cards = (left: string[], right: string[]): Card[] => [
  ...left.map((id) => ({ id, column: 0 })),
  ...right.map((id) => ({ id, column: 1 })),
];

const toClient = (p: { x: number; y: number }) => ({ clientX: p.x, clientY: p.y });
const list = () => screen.getByRole('list', { name: 'Cards' });
const handle = (id: string) => screen.getByRole('button', { name: `Reorder ${id}` });
const placeholder = () => list().querySelector('[data-placeholder="true"]');

describe('SortableColumns', () => {
  it('shows two columns by the stored column, each in its order', () => {
    render(<Columns initial={cards(['A', 'B'], ['C'])} />);
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
    expect(list()).toHaveAttribute('data-layout', 'two');
    expect(within(list()).getAllByRole('listitem')).toHaveLength(3);
  });

  it('a drag into the other column: the placeholder is at the target before the drop, no frame', () => {
    mockLayout('two');
    const moves: [string, Placement][] = [];
    render(
      <Columns initial={cards(['A', 'B'], ['C', 'D'])} onMove={(id, to) => moves.push([id, to])} />,
    );
    // A's handle → between C and D of the right column
    startDrag(handle('A'), [at(0, 0), at(0, 0.3), at(1, 0.8)]);
    expect(columnIds(list())).toEqual([['B'], ['C', 'A', 'D']]);
    expect(placeholder()).toHaveAttribute('data-sort-id', 'A');
    expect(placeholder()).toHaveClass('opacity-40');
    // no outline frame on any item; the lifted copy is outside the list, hidden from assistive tech
    for (const li of within(list()).getAllByRole('listitem'))
      expect(li.className).not.toMatch(/outline/);
    const overlay = document.querySelector('[data-drag-overlay]');
    expect(overlay).toHaveAttribute('aria-hidden', 'true');
    expect(list().contains(overlay)).toBe(false);
    expect(moves).toEqual([]);
    act(() => release(at(1, 0.8)));
    expect(moves).toEqual([['A', { col: 1, index: 1 }]]);
    expect(columnIds(list())).toEqual([['B'], ['C', 'A', 'D']]);
    expect(placeholder()).toBeNull();
    expect(document.querySelector('[data-drag-overlay]')).toBeNull();
  });

  it('an empty column shows a drop zone while dragging and accepts the drop', () => {
    mockLayout('two');
    const moves: [string, Placement][] = [];
    render(<Columns initial={cards(['A', 'B'], [])} onMove={(id, to) => moves.push([id, to])} />);
    const right = list().querySelector('[data-column="1"]')!;
    expect(right).not.toHaveAttribute('data-drop-zone');
    startDrag(handle('B'), [at(0, 1), at(0, 1.2)]);
    expect(right).toHaveAttribute('data-drop-zone');
    expect(right).toHaveClass('border-dashed');
    fireEvent.pointerMove(window, { pointerId: 1, ...toClient(at(1, 0)) });
    expect(columnIds(list())).toEqual([['A'], ['B']]);
    act(() => release(at(1, 0)));
    expect(moves).toEqual([['B', { col: 1, index: 0 }]]);
  });

  it('a move inside the column reorders it', () => {
    mockLayout('two');
    const moves: [string, Placement][] = [];
    render(
      <Columns initial={cards(['A', 'B', 'C'], ['D'])} onMove={(id, to) => moves.push([id, to])} />,
    );
    startDrag(handle('A'), [at(0, 0), at(0, 1), at(0, 1.8)]);
    expect(columnIds(list())).toEqual([['B', 'A', 'C'], ['D']]);
    act(() => release(at(0, 1.8)));
    expect(moves).toEqual([['A', { col: 0, index: 1 }]]);
  });

  it('Esc restores the original order and moves nothing', () => {
    mockLayout('two');
    const onMove = vi.fn();
    render(<Columns initial={cards(['A', 'B'], ['C'])} onMove={onMove} />);
    startDrag(handle('A'), [at(0, 0), at(0, 0.3), at(1, 1)]);
    expect(columnIds(list())).toEqual([['B'], ['C', 'A']]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
    expect(placeholder()).toBeNull();
    release(at(1, 1));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('a release outside the list restores the order', () => {
    mockLayout('two');
    const onMove = vi.fn();
    render(<Columns initial={cards(['A', 'B'], ['C'])} onMove={onMove} />);
    startDrag(handle('A'), [at(0, 0), at(0, 1.5), { x: 3000, y: 3000 }]);
    // outside: the placeholder is back at its own place
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
    act(() => release({ x: 3000, y: 3000 }));
    expect(onMove).not.toHaveBeenCalled();
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
  });

  it('a drop whose move is not started (onMove false) restores the order at once', () => {
    mockLayout('two');
    render(
      <SortableColumns
        aria-label="Cards"
        items={cards(['A', 'B'], ['C'])}
        getId={(c) => c.id}
        getLabel={(c) => c.id}
        columnOf={(c) => c.column}
        enabled
        layout="two"
        onMove={() => false}
        renderItem={(c, h) => (
          <article>
            {h}
            <h2>{c.id}</h2>
          </article>
        )}
      />,
    );
    startDrag(handle('A'), [at(0, 0), at(0, 0.3), at(1, 1)]);
    act(() => release(at(1, 1)));
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
    handle('A').focus();
    fireEvent.keyDown(handle('A'), { key: 'ArrowRight' });
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
    expect(placeholder()).toBeNull();
  });

  it('a click on the handle (no movement) is not a drag', () => {
    mockLayout('two');
    const onMove = vi.fn();
    render(<Columns initial={cards(['A', 'B'], ['C'])} onMove={onMove} />);
    startDrag(handle('A'), [at(0, 0), { x: at(0, 0).x + 2, y: at(0, 0).y + 1 }]);
    expect(placeholder()).toBeNull();
    release(at(0, 0));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('keyboard: ArrowRight / ArrowLeft move to the other column, announced, focus kept', async () => {
    const moves: [string, Placement][] = [];
    render(
      <Columns initial={cards(['A', 'B'], ['C'])} onMove={(id, to) => moves.push([id, to])} />,
    );
    handle('B').focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(moves).toEqual([['B', { col: 1, index: 1 }]]);
    expect(columnIds(list())).toEqual([['A'], ['C', 'B']]);
    // the keyboard move shows the same placeholder while the others slide
    expect(list().querySelector('[data-sort-id="B"]')).toHaveAttribute('data-placeholder', 'true');
    expect(handle('B')).toHaveFocus();
    expect(screen.getByText('Moved B to the right column, position 2 of 2')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowLeft}');
    expect(moves[1]).toEqual(['B', { col: 0, index: 1 }]);
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
    // two columns side by side: Up at the top does not change the column
    handle('C').focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(moves).toHaveLength(2);
  });

  it('other sorts: laid out alternately (nothing measured), no handles', () => {
    render(<Columns manual={false} initial={cards(['A', 'B', 'C', 'D', 'E'], [])} />);
    expect(columnIds(list())).toEqual([
      ['A', 'C', 'E'],
      ['B', 'D'],
    ]);
    expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
  });
});

describe('SortableColumns in one column (below 600 px)', () => {
  it('the left group, the thin divider, then the right group; a drag across the divider', () => {
    mockLayout('one');
    const moves: [string, Placement][] = [];
    render(
      <Columns
        layout="one"
        initial={cards(['A', 'B'], ['C'])}
        onMove={(id, to) => moves.push([id, to])}
      />,
    );
    expect(list()).toHaveAttribute('data-layout', 'one');
    const divider = list().querySelector('[data-part="column-divider"]')!;
    expect(divider).not.toHaveClass('hidden');
    expect(divider).toHaveAttribute('aria-hidden', 'true');
    // DOM order: left group, divider, right group
    const left = list().querySelector('[data-column="0"]')!;
    const right = list().querySelector('[data-column="1"]')!;
    expect(left.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divider.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A below the divider, above C: into the right group, first
    startDrag(handle('A'), [at(0, 0, 'one'), at(0, 0.3, 'one'), at(1, -0.3, 'one', 2)]);
    expect(columnIds(list())).toEqual([['B'], ['A', 'C']]);
    expect(placeholder()).toHaveAttribute('data-sort-id', 'A');
    act(() => release(at(1, -0.3, 'one', 2)));
    expect(moves).toEqual([['A', { col: 1, index: 0 }]]);
  });

  it('the divider stays a drop target when a group is empty', () => {
    mockLayout('one');
    const moves: [string, Placement][] = [];
    render(
      <Columns
        layout="one"
        initial={cards([], ['A', 'B'])}
        onMove={(id, to) => moves.push([id, to])}
      />,
    );
    // right above the divider: the (empty) left group
    startDrag(handle('B'), [at(1, 1, 'one', 0), at(1, 0.8, 'one', 0), { x: 250, y: 90 }]);
    expect(columnIds(list())).toEqual([['B'], ['A']]);
    act(() => release({ x: 250, y: 90 }));
    expect(moves).toEqual([['B', { col: 0, index: 0 }]]);
  });

  it('keyboard: Up / Down past the divider change the column', async () => {
    const moves: [string, Placement][] = [];
    render(
      <Columns
        layout="one"
        initial={cards(['A', 'B'], ['C'])}
        onMove={(id, to) => moves.push([id, to])}
      />,
    );
    handle('B').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(moves).toEqual([['B', { col: 1, index: 0 }]]);
    expect(columnIds(list())).toEqual([['A'], ['B', 'C']]);
    await userEvent.keyboard('{ArrowUp}');
    expect(moves[1]).toEqual(['B', { col: 0, index: 1 }]);
    expect(columnIds(list())).toEqual([['A', 'B'], ['C']]);
  });

  it('other sorts in one column: every card in the sort order, no divider', () => {
    render(<Columns layout="one" manual={false} initial={cards(['A', 'B', 'C'], [])} />);
    expect(columnIds(list())).toEqual([['A', 'B', 'C'], []]);
    expect(list().querySelector('[data-part="column-divider"]')).toHaveClass('hidden');
  });
});

describe('SortableList (one list)', () => {
  function Rows({ onMove }: { onMove: (id: string, i: number) => void }) {
    const [ids, setIds] = useState(['A', 'B', 'C']);
    return (
      <SortableList
        aria-label="Rows"
        items={ids}
        getId={(i) => i}
        getLabel={(i) => i}
        enabled
        onMove={(id, i) => {
          onMove(id, i);
          setIds((all) => {
            const rest = all.filter((x) => x !== id);
            rest.splice(i, 0, id);
            return rest;
          });
        }}
        renderItem={(i, h) => (
          <div>
            {h}
            {i}
          </div>
        )}
      />
    );
  }

  it('a pointer drag reflows live with the placeholder and moves on release', () => {
    mockLayout('two');
    const onMove = vi.fn();
    render(<Rows onMove={onMove} />);
    const rows = screen.getByRole('list', { name: 'Rows' });
    startDrag(handle('C'), [at(0, 2), at(0, 1.9), at(0, -0.3)]);
    expect(columnIds(rows)).toEqual([['C', 'A', 'B']]);
    expect(rows.querySelector('[data-placeholder="true"]')).toHaveAttribute('data-sort-id', 'C');
    expect(onMove).not.toHaveBeenCalled();
    act(() => release(at(0, -0.3)));
    expect(onMove).toHaveBeenCalledWith('C', 0);
    expect(columnIds(rows)).toEqual([['C', 'A', 'B']]);
  });

  it('keyboard: ArrowDown moves, Left / Right do nothing in one list', async () => {
    const onMove = vi.fn();
    render(<Rows onMove={onMove} />);
    handle('A').focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onMove).not.toHaveBeenCalled();
    await userEvent.keyboard('{ArrowDown}');
    expect(onMove).toHaveBeenCalledWith('A', 1);
    expect(screen.getByText('Moved A to position 2 of 3')).toBeInTheDocument();
  });
});
