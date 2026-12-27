import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

/**
 * Page widths, the one place they are set. At 1440 px the main area is 1440 − 248 (sidebar) − 2 × 48
 * (padding) = 1096 px wide, so `wide` fills it there exactly as before and stops growing beyond.
 * - `narrow` (672): single-column forms (space settings, deleted spaces).
 * - `document` (760): the document page's readable text width.
 * - `regular` (864): single-column lists (Inbox, Archive, Trash, Search).
 * - `medium` (932): profile and settings (180 px section list + 32 px gap + 720 px cards).
 * - `wide` (1100): two columns or a side panel (Agenda, Projects, Areas, project and area pages,
 *   Tasks, Resources).
 * - `full`: no cap (Calendar: the grid uses every pixel).
 */
export const pageWidths = {
  narrow: 'max-w-[672px]',
  document: 'max-w-[760px]',
  regular: 'max-w-[864px]',
  medium: 'max-w-[932px]',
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
