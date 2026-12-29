import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

/** How many whole chips fit in `available` px, given their widths, the gap and the "+N" box. */
export function fitChipCount(
  widths: number[],
  gap: number,
  available: number,
  moreWidth: number,
): number {
  const total = widths.reduce((s, w, i) => s + w + (i > 0 ? gap : 0), 0);
  if (total <= available) return widths.length;
  // the rest goes into "+N", which takes its own room (and one gap) after the chips
  const room = available - moreWidth - gap;
  let used = 0;
  let n = 0;
  for (const w of widths) {
    const next = used + (n > 0 ? gap : 0) + w;
    if (next > room) break;
    used = next;
    n += 1;
  }
  return n;
}

type Fit = 'measure' | 'all' | number;

/**
 * Link chips of a list row (2026-12-29). Wrapping (two-line rows, `flex-wrap` on the chips): all
 * of them. Not wrapping (one-line rows): as many WHOLE chips as fit, then "+N" in its own box that
 * is never clipped; none fits: only "+N". Measured with a ResizeObserver on the cell (its width
 * comes from the row's grid, not from the chips, so hiding chips does not change it). Chips that
 * do not fit stay for assistive tech (`sr-only`) and show again while focused (a link inside).
 */
export function FitChips({
  chips,
  label,
  className,
  listClassName,
  moreClassName,
}: {
  /** `text`: the chip's label; a change (a rename) measures again. */
  chips: { key: string; node: ReactNode; text?: string }[];
  /** A list (`ul`, `li` per chip) with this name; else plain spans. */
  label?: string;
  /** The cell (a grid item): placement and alignment. */
  className?: string;
  /** The chips' own box: wrapping (`flex-wrap` / `flex-nowrap` by layout). */
  listClassName?: string;
  moreClassName?: string;
}) {
  const cell = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement | null>(null);
  const more = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<Fit>('measure');
  // the fitted chips' width: the chips' box takes exactly that, so "+N" follows the last chip
  const [fittedWidth, setFittedWidth] = useState(0);
  const keys = chips.map((c) => `${c.key}\u0000${c.text ?? ''}`).join('\u0001');
  const [seenKeys, setSeenKeys] = useState(keys);
  if (seenKeys !== keys) {
    setSeenKeys(keys);
    setFit('measure');
  }

  // measuring: every chip is shown (clipped); count what fits, then show that
  useLayoutEffect(() => {
    if (fit !== 'measure') return;
    const box = list.current;
    const c = cell.current;
    if (!box || !c) return;
    const style = getComputedStyle(box);
    if (style.flexWrap === 'wrap') {
      setFit('all');
      return;
    }
    const gap = parseFloat(style.columnGap) || 0;
    const widths = Array.from(box.children).map((el) => (el as HTMLElement).offsetWidth);
    const n = fitChipCount(widths, gap, c.clientWidth, more.current?.offsetWidth ?? 0);
    setFittedWidth(widths.slice(0, n).reduce((s, w, i) => s + w + (i > 0 ? gap : 0), 0));
    setFit(n >= chips.length ? 'all' : n);
  }, [fit, chips.length]);

  // a new width of the cell or of the list (the row's container: a window resize, the sidebar,
  // a rotation, a layout switch): measure again
  useLayoutEffect(() => {
    const c = cell.current;
    if (!c || typeof ResizeObserver === 'undefined') return;
    const listEl = c.closest('li')?.parentElement ?? null;
    const targets = [c, ...(listEl ? [listEl] : [])];
    const last = new Map(targets.map((t) => [t, t.clientWidth]));
    const ro = new ResizeObserver(() => {
      let changed = false;
      for (const t of targets)
        if (t.clientWidth !== last.get(t)) {
          last.set(t, t.clientWidth);
          changed = true;
        }
      if (changed) setFit('measure');
    });
    for (const t of targets) ro.observe(t);
    return () => ro.disconnect();
  }, []);

  const hidden = (i: number) => typeof fit === 'number' && i >= fit;
  const Item = label ? 'li' : 'span';
  const items = chips.map((c, i) => (
    <Item
      key={c.key}
      data-chip=""
      data-collapsed={hidden(i) || undefined}
      className={cn('flex shrink-0', hidden(i) && 'sr-only focus-within:not-sr-only')}
    >
      {c.node}
    </Item>
  ));
  // not wrapping, the caller adds `contain: inline-size` (in `listClassName`): the chips then do not
  // count toward the cell's intrinsic width (the row's grid sizes the cell; hiding chips must not
  // change it); wrapping, the chips keep their natural width
  const boxClass = cn('flex min-w-0 flex-1 items-center gap-1 overflow-hidden', listClassName);
  const rest = typeof fit === 'number' ? chips.length - fit : 0;
  // fitted: at most the fitted chips' width, but shrinkable to 0 (with `contain: inline-size` the
  // box adds nothing to the cell's minimum, which stays "+N"), so a list that narrows later takes
  // the room from the chips, never from the title
  const boxStyle =
    typeof fit === 'number'
      ? { flexGrow: 1, flexShrink: 1, flexBasis: 0, maxWidth: fittedWidth, minWidth: 0 }
      : undefined;
  return (
    <div
      ref={cell}
      data-part="chips"
      // "measure" while the widths are read, then "all" or the number shown (tests wait on it)
      data-fit={String(fit)}
      // no min-w-0: the cell's smallest width is "+N" (the chips' box shrinks to 0), so "+N" is
      // never clipped
      className={cn('relative flex items-center gap-1', className)}
    >
      {label ? (
        <ul
          ref={(el) => void (list.current = el)}
          aria-label={label}
          className={boxClass}
          style={boxStyle}
        >
          {items}
        </ul>
      ) : (
        <span ref={(el) => void (list.current = el)} className={boxClass} style={boxStyle}>
          {items}
        </span>
      )}
      {/* "+N": its own box after the chips (the collapsed ones are still read out above). While
          measuring it is laid out invisibly, so the cell keeps its size. */}
      {(fit === 'measure' || rest > 0) && (
        <span
          ref={more}
          aria-hidden="true"
          data-part="more-chips"
          className={cn('shrink-0', moreClassName, fit === 'measure' && 'invisible')}
        >
          +{rest > 0 ? rest : chips.length}
        </span>
      )}
    </div>
  );
}
