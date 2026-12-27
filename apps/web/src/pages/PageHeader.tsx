import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="font-heading text-3xl font-semibold text-heading">{children}</h1>;
}

/**
 * The page's header band (mockup `Main`): title, optional subtitle and actions, a divider under it.
 * It is the first element of a `Page` container, so the actions end at the content's right edge and
 * the divider spans the container only (the negative top margin assumes the main area's padding).
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  before,
  children,
  className,
  subtitleInline = false,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** Above the title (breadcrumbs). */
  before?: ReactNode;
  /** Under the title row, inside the band (badges). */
  children?: ReactNode;
  className?: string;
  /** The subtitle on the title's line, after it (WAgenda: the date). */
  subtitleInline?: boolean;
}) {
  return (
    <header className={cn('-mt-8 mb-5 border-b border-border pt-7 pb-5', className)}>
      {before}
      <div className="flex flex-wrap items-center gap-4">
        <div
          className={cn(
            'min-w-60 flex-1',
            subtitleInline && 'flex flex-wrap items-baseline gap-x-3',
          )}
        >
          <PageTitle>{title}</PageTitle>
          {subtitle && (
            <p className={cn('text-sm text-muted', !subtitleInline && 'mt-1')}>{subtitle}</p>
          )}
        </div>
        {actions && (
          <div data-testid="page-header-actions" className="flex flex-wrap items-center gap-2">
            {actions}
          </div>
        )}
      </div>
      {children}
    </header>
  );
}
