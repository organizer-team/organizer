import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';
import { StatusPill, type StatusCategory } from './status-pill.tsx';

export interface EntityRowProps {
  icon?: ReactNode;
  roleBadge?: string;
  title: string;
  status?: { category: StatusCategory; label?: string };
  meta?: ReactNode;
  chips?: ReactNode;
  actions?: ReactNode;
  onClick?: () => void;
  selected?: boolean;
  className?: string;
}

export function EntityRow({
  icon,
  roleBadge,
  title,
  status,
  meta,
  chips,
  actions,
  onClick,
  selected = false,
  className,
}: EntityRowProps) {
  return (
    <div
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'group flex items-center gap-3 rounded-lg border border-transparent px-3 py-2 text-sm transition-colors',
        selected ? 'border-border-strong bg-primary-soft/50' : 'hover:bg-plum-soft/60',
        className,
      )}
    >
      {icon && <span className="shrink-0 text-muted">{icon}</span>}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {onClick ? (
          <button
            type="button"
            onClick={onClick}
            className="min-w-0 truncate text-left font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {title}
          </button>
        ) : (
          <span className="min-w-0 truncate font-medium text-ink">{title}</span>
        )}
        {roleBadge && (
          <span className="rounded bg-plum-soft px-1.5 py-0.5 text-[11px] font-medium text-on-plum-soft">
            {roleBadge}
          </span>
        )}
        {status && <StatusPill category={status.category} label={status.label} size="sm" />}
        {chips && <div className="flex flex-wrap items-center gap-1">{chips}</div>}
      </div>
      {meta && <div className="shrink-0 text-xs text-muted">{meta}</div>}
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}
