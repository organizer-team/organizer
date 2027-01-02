import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

export interface EntityCardProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  meta?: ReactNode;
  footer?: ReactNode;
  onClick?: () => void;
  className?: string;
}

export function EntityCard({
  title,
  description,
  icon,
  badge,
  meta,
  footer,
  onClick,
  className,
}: EntityCardProps) {
  return (
    <article
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-border-card bg-surface-raised p-4 text-ink transition-colors',
        onClick && 'hover:border-border-strong',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {icon && <span className="shrink-0 text-muted">{icon}</span>}
          {onClick ? (
            <button
              type="button"
              onClick={onClick}
              className="truncate text-left font-heading text-base font-semibold text-heading hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {title}
            </button>
          ) : (
            <h3 className="truncate font-heading text-base font-semibold text-heading">{title}</h3>
          )}
        </div>
        {badge && <div className="shrink-0">{badge}</div>}
      </div>
      {description && <p className="line-clamp-2 text-sm text-muted">{description}</p>}
      {meta && <div className="flex flex-wrap items-center gap-2 text-xs text-muted">{meta}</div>}
      {footer && (
        <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted">
          {footer}
        </div>
      )}
    </article>
  );
}
