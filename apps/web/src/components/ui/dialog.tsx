import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useState, type ReactNode } from 'react';
import { LayerContext } from './layer.tsx';
import { cn } from '../../lib/utils.ts';

/** A centred modal dialog (Radix: focus trap, Escape, aria-modal). */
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
  /** False: Escape and outside clicks do not close it (it needs an explicit action). */
  dismissible?: boolean;
  className?: string;
}) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const block = dismissible ? undefined : (e: Event) => e.preventDefault();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-ink/50" />
        <DialogPrimitive.Content
          ref={setLayer}
          onEscapeKeyDown={block}
          onPointerDownOutside={block}
          onInteractOutside={block}
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-border-card bg-surface-raised p-6 text-ink shadow-xl focus:outline-none',
            className,
          )}
        >
          <DialogPrimitive.Title className="font-heading text-xl font-semibold text-heading">
            {title}
          </DialogPrimitive.Title>
          {description ? (
            <DialogPrimitive.Description className="text-sm text-muted">
              {description}
            </DialogPrimitive.Description>
          ) : (
            <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
          )}
          <LayerContext.Provider value={layer}>{children}</LayerContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
