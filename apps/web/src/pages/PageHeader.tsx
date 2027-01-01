import type { ReactNode } from 'react';
import { TopBarPortal, useInTopBar } from '../components/TopBarSlot.tsx';
import { cn } from '../lib/utils.ts';

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="font-heading text-3xl font-semibold text-heading">{children}</h1>;
}

/** A page's title or breadcrumb rendered inside the narrow (< 600 px) top bar. */
export function TopBarTitle({ children }: { children: ReactNode }) {
  return (
    <TopBarPortal>
      <span className="min-w-0 flex-1 truncate font-heading text-lg font-semibold text-sidebar-ink">
        {children}
      </span>
    </TopBarPortal>
  );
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
  const inTopBar = useInTopBar();
  const hideVisibleTitle = inTopBar && !titleEditor;
  const topBarContent = inTopBar ? (
    before ? (
      <TopBarPortal>
        <div className="flex min-w-0 flex-1 items-center overflow-hidden text-sm [&>a]:mb-0 [&>a]:min-h-0 [&>a]:truncate [&>nav]:mb-0 [&>nav]:flex [&>nav]:min-w-0 [&>nav]:flex-nowrap [&>nav]:items-center [&>nav]:gap-1 [&>nav]:overflow-hidden [&>nav]:truncate [&>nav>*]:shrink-0 [&>nav>*:last-child]:min-w-0 [&>nav>*:last-child]:shrink [&>nav>*:last-child]:truncate">
          {before}
        </div>
      </TopBarPortal>
    ) : (
      <TopBarTitle>{title}</TopBarTitle>
    )
  ) : null;

  const hasBody = Boolean(titleEditor || subtitle || actions || children);

  if (hideVisibleTitle && !hasBody) {
    return (
      <>
        {topBarContent}
        <h1 className="sr-only">{title}</h1>
      </>
    );
  }

  return (
    <header
      className={cn(
        '-mt-8 mb-5 border-b border-border pt-7 pb-5',
        hideVisibleTitle && 'pt-5 pb-4',
        className,
      )}
    >
      {inTopBar ? topBarContent : before}
      {hideVisibleTitle ? (
        <>
          <h1 className="sr-only">{title}</h1>
          {(actions || (subtitle && subtitleInline)) && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              {subtitle && subtitleInline && <p className="text-sm text-muted">{subtitle}</p>}
              {actions && (
                <div
                  data-testid="page-header-actions"
                  className="flex flex-wrap items-center gap-2"
                >
                  {actions}
                </div>
              )}
            </div>
          )}
          {subtitle && !subtitleInline && (
            <p className={cn('text-sm text-muted', actions && 'mt-2')}>{subtitle}</p>
          )}
        </>
      ) : (
        <>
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
        </>
      )}
      {children}
    </header>
  );
}
