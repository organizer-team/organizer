import { GripVertical } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

/**
 * A list reordered by drag and drop (manual order, decision 1). With `enabled`, every row gets a drag
 * handle: drag a row (HTML5 drag and drop) onto another, or focus the handle and press ArrowUp /
 * ArrowDown (Home / End: first / last). `onMove(id, toIndex)` gets the index in the list without the
 * moved row; the change is announced in a live region and focus stays on the moved row's handle.
 */
export interface SortableListProps<T> {
  items: T[];
  getId: (item: T) => string;
  getLabel: (item: T) => string;
  enabled: boolean;
  onMove: (id: string, toIndex: number) => void;
  renderItem: (item: T, handle: ReactNode) => ReactNode;
  className?: string;
  'aria-label'?: string;
}

export function SortableList<T>({
  items,
  getId,
  getLabel,
  enabled,
  onMove,
  renderItem,
  className,
  'aria-label': ariaLabel,
}: SortableListProps<T>) {
  const helpId = useId();
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const focusAfter = useRef<string | null>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    const id = focusAfter.current;
    if (id === null) return;
    focusAfter.current = null;
    handles.current.get(id)?.focus();
  });

  const move = (id: string, from: number, to: number) => {
    if (to === from || to < 0 || to >= items.length) return;
    const item = items[from];
    focusAfter.current = id;
    onMove(id, to);
    if (item) setAnnouncement(`Moved ${getLabel(item)} to position ${to + 1} of ${items.length}`);
  };

  return (
    <>
      <ul aria-label={ariaLabel} className={className}>
        {items.map((item, index) => {
          const id = getId(item);
          const name = getLabel(item);
          const handle = enabled ? (
            <Button
              variant="ghost"
              size="icon"
              type="button"
              ref={(el) => {
                if (el) handles.current.set(id, el);
                else handles.current.delete(id);
              }}
              aria-label={`Reorder ${name}`}
              aria-roledescription="drag handle"
              aria-describedby={helpId}
              // above a row's stretched link (whole-row tap)
              className="relative z-10 cursor-grab rounded p-1 text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring"
              onKeyDown={(e) => {
                const to =
                  e.key === 'ArrowUp'
                    ? index - 1
                    : e.key === 'ArrowDown'
                      ? index + 1
                      : e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? items.length - 1
                          : null;
                if (to === null) return;
                e.preventDefault();
                move(id, index, to);
              }}
            >
              <GripVertical aria-hidden="true" className="size-4" />
            </Button>
          ) : null;
          return (
            <li
              key={id}
              data-id={id}
              draggable={enabled}
              onDragStart={(e) => {
                if (!enabled) return;
                setDragId(id);
                e.dataTransfer?.setData('text/plain', id);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                if (!enabled || dragId === null) return;
                e.preventDefault();
                setOverId(id);
              }}
              onDragLeave={() => setOverId((o) => (o === id ? null : o))}
              onDrop={(e) => {
                if (!enabled || dragId === null) return;
                e.preventDefault();
                const from = items.findIndex((i) => getId(i) === dragId);
                if (from >= 0) move(dragId, from, index);
                setDragId(null);
                setOverId(null);
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
              className={cn(
                'list-none',
                dragId === id && 'opacity-50',
                overId === id && dragId !== id && 'outline-2 outline-focus-ring',
              )}
            >
              {renderItem(item, handle)}
            </li>
          );
        })}
      </ul>
      {enabled && (
        <span id={helpId} className="sr-only">
          Press the arrow keys to move, Home or End to move to the start or end.
        </span>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}

/** The cursor list's "load more": loads when scrolled into view (and by click). */
export function LoadMore({
  hasMore,
  loading,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const load = useRef(onLoad);
  useEffect(() => {
    load.current = onLoad;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) load.current();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore]);
  if (!hasMore) return null;
  return (
    <Button
      variant="link"
      size="sm"
      ref={ref}
      type="button"
      disabled={loading}
      onClick={onLoad}
      className="mx-auto mt-4 block text-sm text-primary underline-offset-4 hover:underline disabled:opacity-50"
    >
      {loading ? 'Loading…' : 'Load more'}
    </Button>
  );
}
