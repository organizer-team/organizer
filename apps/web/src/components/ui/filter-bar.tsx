import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

export interface ActiveFilterChip {
  id: string;
  label: string;
  value?: string;
  onRemove?: () => void;
}

export interface FilterBarProps {
  filters: ActiveFilterChip[];
  onClearAll?: () => void;
  children?: ReactNode;
  className?: string;
}

export function FilterBar({ filters, onClearAll, children, className }: FilterBarProps) {
  return (
    <div
      role="region"
      aria-label="Filters"
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      {children}
      {filters.map((filter) => (
        <span
          key={filter.id}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/40 bg-primary-soft px-2.5 text-xs font-medium text-on-primary-soft"
        >
          <span>
            {filter.label}
            {filter.value ? `: ${filter.value}` : ''}
          </span>
          {filter.onRemove && (
            <button
              type="button"
              aria-label={`Remove ${filter.label} filter`}
              onClick={filter.onRemove}
              className="inline-flex size-4 items-center justify-center rounded-full hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-focus-ring"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
      {filters.length > 0 && onClearAll && (
        <Button type="button" variant="ghost" size="sm" onClick={onClearAll}>
          Clear filters
        </Button>
      )}
    </div>
  );
}
