import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

/**
 * Page widths, the one place they are set. At 1440 px the main area is 1440 − 248 (sidebar) − 2 × 48
 * (padding) = 1096 px wide, so `wide` fills it there exactly and stops growing beyond.
 * - `wide` (1100): every regular in-shell page (Inbox, Agenda, Tasks, Projects, Areas, project and
 *   area pages, Resources, Archive, Trash, Search, Settings, Space settings, Deleted spaces), so the
 *   title and the content start at the same x on all of them. Narrow content (settings cards, forms)
 *   is narrower inside the container, left-aligned, and never moves the header.
 * - `document` (760): the document page's readable text width (its own top bar).
 * - `full`: no cap (Calendar: the grid uses every pixel).
 */
export const pageWidths = {
  document: 'max-w-[760px]',
  wide: 'max-w-[1100px]',
  full: 'max-w-none',
} as const;

export type PageWidth = keyof typeof pageWidths;

/**
 * The page container shared by the page header and the content: centred in the main area (equal
 * margins on wide windows; the main area's padding is the minimum), filling it below its width.
 */
export function Page({
  width,
  children,
  className,
}: {
  width: PageWidth;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-testid="page-container"
      data-width={width}
      className={cn('mx-auto w-full min-w-0', pageWidths[width], className)}
    >
      {children}
    </div>
  );
}
