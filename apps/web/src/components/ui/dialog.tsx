import type { ReactNode } from 'react';
import { BottomSheet } from './bottom-sheet.tsx';
import { cn } from '../../lib/utils.ts';

/**
 * A modal dialog: the shared bottom sheet (2026-12-29; full width below 600 px, centred at most
 * 640 px wide from 600 px), with the title as its heading. Radix: focus trap, Escape, scrim.
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  dismissible = true,
  className,
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** False: Escape, the scrim and the handle do not close it (it needs an explicit action). */
  dismissible?: boolean;
  className?: string;
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => onOpenChange?.(o)}
      title={title}
      titleClassName="px-6 pb-2 font-heading text-xl font-semibold text-heading text-wrap whitespace-normal max-[600px]:px-edge"
      description={description ?? title}
      hideDescription={!description}
      dismissible={dismissible}
      bodyClassName={cn('gap-4 px-6 pt-2 pb-6 max-[600px]:px-edge', className)}
    >
      {children}
    </BottomSheet>
  );
}
