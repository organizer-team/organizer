import { ArrowLeft, ArrowRight, ChevronDown, GripVertical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils.ts';
import { Button, pillClass } from '../ui/button.tsx';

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
        pillClass(active),
        'gap-1 pr-2 pl-2 transition-colors',
        dragging === dim && 'opacity-50',
      )}
    >
      <GripVertical aria-hidden="true" className="size-3 shrink-0 cursor-grab opacity-60" />
      <Button
        variant={null}
        size={null}
        type="button"
        className="text-left text-[13px] font-medium focus:outline-none focus-visible:underline"
        aria-pressed={active}
        onClick={() => moveTo(dim, !active)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
            e.preventDefault();
            step(dim, -1);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
            e.preventDefault();
            step(dim, 1);
          }
        }}
      >
        {GROUP_LABELS[dim]}
      </Button>
      {active && (
        <span className="ml-0.5 inline-flex items-center gap-0.5">
          <Button
            variant={null}
            size={null}
            type="button"
            aria-label={`Move ${GROUP_LABELS[dim]} up`}
            disabled={idx === 0}
            onClick={() => step(dim, -1)}
            className="rounded-full p-0.5 opacity-70 hover:bg-surface-raised hover:opacity-100 disabled:opacity-25"
          >
            <ArrowLeft aria-hidden="true" className="size-3" />
          </Button>
          <Button
            variant={null}
            size={null}
            type="button"
            aria-label={`Move ${GROUP_LABELS[dim]} down`}
            onClick={() => step(dim, 1)}
            className="rounded-full p-0.5 opacity-70 hover:bg-surface-raised hover:opacity-100"
          >
            <ArrowRight aria-hidden="true" className="size-3" />
          </Button>
        </span>
      )}
    </div>
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-group-panel="">
      <div
        role="group"
        aria-label="Active grouping levels"
        className="flex flex-wrap items-center gap-1.5"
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
          <span className="px-1 text-xs text-muted">None</span>
        ) : (
          value.map((dim, idx) => renderChip(dim, true, idx))
        )}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Inactive grouping levels divider"
        data-group-divider=""
        className="mx-0.5 h-5 w-px shrink-0 bg-border-strong"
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
      />

      <div
        role="group"
        aria-label="Inactive grouping levels"
        className="flex flex-wrap items-center gap-1.5"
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
          className="absolute left-0 z-30 mt-1.5 w-80 rounded-xl border border-border-strong bg-surface-raised p-3 shadow-lg"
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
