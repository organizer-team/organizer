import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

/**
 * A popover anchored under its field inside the task or event sheet (Tasks.dc.html showRepeat /
 * showLink): a non-modal dialog; focus moves into it on open and back to the anchor on close; a
 * pointer press outside it (and outside the anchor) closes it. Esc is handled by the sheet.
 */
export function AnchoredPopover({
  label,
  anchor,
  onClose,
  children,
}: {
  label: string;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>(
      'input:not([disabled]), button:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    (first ?? el)?.focus();
    const button = anchor.current;
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (el?.contains(t) || button?.contains(t)) return;
      // dialogs and menus in portals (the date picker, a confirm) are not "outside"
      if (!el?.closest('[role="dialog"][aria-modal="true"]')?.contains(t)) return;
      close.current();
    };
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      // focus back to the field's button when it is still there
      if (button?.isConnected) button.focus();
    };
  }, [anchor]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      // its own controls keep the framed look inside an item panel (styles.css)
      data-popover=""
      tabIndex={-1}
      className="absolute inset-x-0 top-full z-[60] mt-2 flex flex-col gap-3 rounded-[14px] border border-border bg-surface-raised p-4 text-ink shadow-[0_16px_40px_color-mix(in_srgb,var(--ink)_18%,transparent)] focus:outline-none"
    >
      {children}
    </div>
  );
}
