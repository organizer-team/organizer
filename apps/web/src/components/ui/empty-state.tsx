import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-xl border border-dashed border-border-strong bg-surface-raised/50 px-6 py-10 text-center',
        className,
      )}
    >
      {icon && (
        <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-plum-soft text-on-plum-soft">
          {icon}
        </div>
      )}
      <h3 className="font-heading text-base font-semibold text-heading">{title}</h3>
      {description && <p className="mt-1 max-w-sm text-sm text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export interface SkeletonProps {
  variant?: 'text' | 'rect' | 'circle';
  className?: string;
}

export function Skeleton({ variant = 'text', className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'animate-pulse bg-plum-soft',
        variant === 'text' && 'h-4 w-full rounded',
        variant === 'rect' && 'h-24 w-full rounded-lg',
        variant === 'circle' && 'size-8 rounded-full',
        className,
      )}
    />
  );
}
