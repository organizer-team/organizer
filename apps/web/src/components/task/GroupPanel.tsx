import { ArrowDown, ArrowUp, ChevronDown, GripVertical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils.ts';
import { Button } from '../ui/button.tsx';

export type TaskGroupDimension = 'status' | 'assignee' | 'project' | 'area' | 'due';

export const GROUP_DIMENSIONS: TaskGroupDimension[] = [
  'status',
  'assignee',
  'project',
  'area',
  'due',
];

export const GROUP_LABELS: Record<TaskGroupDimension, string> = {
  status: 'Status',
  assignee: 'Assignee',
  project: 'Project',
  area: 'Area',
  due: 'Due date',
};

/** Short summary of the active grouping order for the button label ("Status", "Project › Status", "None"). */
export function groupSummary(order: TaskGroupDimension[]): string {
  if (order.length === 0) return 'None';
  return order.map((d) => GROUP_LABELS[d]).join(' › ');
}

/**
 * Interactive multi-level grouping list with a visual divider line separating active grouping
 * levels (above the divider, in priority order) from inactive dimensions (below the divider).
 * Supports drag-and-drop across chips and the divider, plus click and keyboard reordering.
 */
export function GroupPanelContent({
  value,
  onChange,
}: {
  value: TaskGroupDimension[];
  onChange: (next: TaskGroupDimension[]) => void;
}) {
  const [dragging, setDragging] = useState<TaskGroupDimension | null>(null);
  const inactive = GROUP_DIMENSIONS.filter((d) => !value.includes(d));

  const moveTo = (dim: TaskGroupDimension, active: boolean, index?: number) => {
    const nextActive = value.filter((d) => d !== dim);
    if (active) {
      const pos =
        index === undefined ? nextActive.length : Math.max(0, Math.min(index, nextActive.length));
      nextActive.splice(pos, 0, dim);
    }
    onChange(nextActive);
  };

  const step = (dim: TaskGroupDimension, delta: -1 | 1) => {
    const activeIdx = value.indexOf(dim);
    if (activeIdx !== -1) {
      if (delta === -1 && activeIdx > 0) {
        moveTo(dim, true, activeIdx - 1);
      } else if (delta === 1) {
        if (activeIdx < value.length - 1) moveTo(dim, true, activeIdx + 1);
        else moveTo(dim, false);
      }
    } else if (delta === -1) {
      moveTo(dim, true, value.length);
    }
  };

  const renderChip = (dim: TaskGroupDimension, active: boolean, idx: number) => (
    <div
      key={dim}
      data-group-chip={dim}
      data-group-active={active ? 'true' : 'false'}
      draggable
      onDragStart={(e) => {
        setDragging(dim);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', dim);
      }}
      onDragEnd={() => setDragging(null)}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const src = (dragging ?? e.dataTransfer.getData('text/plain')) as TaskGroupDimension;
        if (!GROUP_DIMENSIONS.includes(src) || src === dim) return;
        moveTo(src, active, active ? idx : undefined);
        setDragging(null);
      }}
      className={cn(
        'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm transition-colors',
        active
          ? 'border-primary/40 bg-plum-soft text-on-plum-soft'
          : 'border-border bg-surface text-muted',
        dragging === dim && 'opacity-50',
      )}
    >
      <GripVertical aria-hidden="true" className="size-3.5 shrink-0 cursor-grab text-muted" />
      <Button
        variant={null}
        size={null}
        type="button"
        className="flex-1 justify-start text-left font-medium focus:outline-none focus-visible:underline"
        aria-pressed={active}
        onClick={() => moveTo(dim, !active)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            step(dim, -1);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            step(dim, 1);
          }
        }}
      >
        {GROUP_LABELS[dim]}
      </Button>
      <div className="flex items-center gap-0.5">
        <Button
          variant={null}
          size={null}
          type="button"
          aria-label={`Move ${GROUP_LABELS[dim]} up`}
          disabled={active && idx === 0}
          onClick={() => step(dim, -1)}
          className="rounded p-0.5 text-muted hover:bg-surface-raised hover:text-ink disabled:opacity-30"
        >
          <ArrowUp aria-hidden="true" className="size-3.5" />
        </Button>
        <Button
          variant={null}
          size={null}
          type="button"
          aria-label={`Move ${GROUP_LABELS[dim]} down`}
          disabled={!active}
          onClick={() => step(dim, 1)}
          className="rounded p-0.5 text-muted hover:bg-surface-raised hover:text-ink disabled:opacity-30"
        >
          <ArrowDown aria-hidden="true" className="size-3.5" />
        </Button>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-2" data-group-panel="">
      <div
        role="group"
        aria-label="Active grouping levels"
        className="flex min-h-8 flex-col gap-1.5"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const src = (dragging ?? e.dataTransfer.getData('text/plain')) as TaskGroupDimension;
          if (!GROUP_DIMENSIONS.includes(src)) return;
          moveTo(src, true);
          setDragging(null);
        }}
      >
        {value.length === 0 ? (
          <p className="py-1 text-center text-xs text-muted">No grouping (flat list)</p>
        ) : (
          value.map((dim, idx) => renderChip(dim, true, idx))
        )}
      </div>

      <div
        role="separator"
        aria-orientation="horizontal"
        data-group-divider=""
        className="flex items-center gap-2 py-0.5 text-[11px] font-medium tracking-wide text-muted uppercase"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const src = (dragging ?? e.dataTransfer.getData('text/plain')) as TaskGroupDimension;
          if (!GROUP_DIMENSIONS.includes(src)) return;
          moveTo(src, false);
          setDragging(null);
        }}
      >
        <span className="h-px flex-1 bg-border-strong" />
        <span>Inactive</span>
        <span className="h-px flex-1 bg-border-strong" />
      </div>

      <div
        role="group"
        aria-label="Inactive grouping levels"
        className="flex min-h-8 flex-col gap-1.5"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const src = (dragging ?? e.dataTransfer.getData('text/plain')) as TaskGroupDimension;
          if (!GROUP_DIMENSIONS.includes(src)) return;
          moveTo(src, false);
          setDragging(null);
        }}
      >
        {inactive.map((dim, idx) => renderChip(dim, false, idx))}
      </div>
    </div>
  );
}

/** Desktop popover trigger for the interactive Group panel. */
export function GroupPopover({
  value,
  onChange,
}: {
  value: TaskGroupDimension[];
  onChange: (next: TaskGroupDimension[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <Button
        variant="secondary"
        size="sm"
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        Group: {groupSummary(value)}
        <ChevronDown aria-hidden="true" className="size-3.5" />
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="Group by"
          className="absolute left-0 z-30 mt-1.5 w-64 rounded-xl border border-border-strong bg-surface-raised p-3 shadow-lg"
        >
          <p className="mb-2 text-xs text-muted">
            Drag or click to group. Order sets nesting; move all below the line for a flat list.
          </p>
          <GroupPanelContent value={value} onChange={onChange} />
        </div>
      )}
    </div>
  );
}
