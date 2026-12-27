import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="font-heading text-3xl font-semibold text-heading">{children}</h1>;
}

/**
 * The page's header band (mockup `Main`): title, optional subtitle and actions, a divider under it.
 * The actions sit at the right end of the title row, vertically centred on the title; a subtitle
 * (unless inline) goes under that row.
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
  titleEditor,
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
  /**
   * An inline-edit field shown instead of the visible title (a project or area page); the h1 stays
   * for the outline, visually hidden.
   */
  titleEditor?: ReactNode;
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
          {titleEditor ? (
            <>
              <h1 className="sr-only">{title}</h1>
              {titleEditor}
            </>
          ) : (
            <PageTitle>{title}</PageTitle>
          )}
          {subtitle && subtitleInline && <p className="text-sm text-muted">{subtitle}</p>}
        </div>
        {actions && (
          <div data-testid="page-header-actions" className="flex flex-wrap items-center gap-2">
            {actions}
          </div>
        )}
      </div>
      {/* under the title row, so the actions stay centred on the title */}
      {subtitle && !subtitleInline && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      {children}
    </header>
  );
}
