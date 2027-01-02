import { Maximize2 } from 'lucide-react';
import { useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/utils.ts';
import { BottomSheet } from './bottom-sheet.tsx';
import { Button, IconButton } from './button.tsx';

/**
 * The item panels (task, event, Inbox) and the Agenda's Filters below 1280 px, as the shared
 * bottom sheet (2026-12-29; they were a sheet on the right): full width below 600 px, centred at
 * most 640 px wide from 600 px, as tall as their content (up to nearly full height). Focus is trapped (Radix); the scrim, the handle and a drag
 * ask to close through `onRequestClose` (the panel's own guard applies). With `onKeyDown` the
 * caller handles Escape itself (sub views, portals): Radix's own Escape (a capture listener that
 * marks the key handled first) is held back and the key reaches `onKeyDown` with `escapeIsOurs`.
 */
export function Sheet({
  label,
  sheetRef,
  onRequestClose,
  onKeyDown,
  header,
  top,
  footer,
  panelFields = false,
  minHeightClass,
  widthClass,
  onExpand,
  expandLabel = 'Open full page',
  docked = false,
  closing = false,
  closeLabel,
  children,
}: {
  label: string;
  sheetRef: RefObject<HTMLElement | null>;
  onRequestClose: () => void;
  /**
   * `escapeIsOurs`: an Escape Radix held back for this sheet (Radix marks the key handled in its
   * capture listener first, so `defaultPrevented` is already true for it).
   */
  onKeyDown?: (e: KeyboardEvent<HTMLElement>, escapeIsOurs: boolean) => void;
  /** The top bar (actions, status, …). */
  header: ReactNode;
  /** Above the scrolling body, below the header (the Inbox panel's type tabs). */
  top?: ReactNode;
  /** Below the scrolling body (the Inbox panel's Ready). */
  footer?: ReactNode;
  /** Render a bottom-right Close button in the sheet footer with this accessible label. */
  closeLabel?: string;
  /** An item panel (task, event, Inbox): its fields are bare (`[data-panel-fields]` in styles.css). */
  panelFields?: boolean;
  /**
   * An item panel's minimum height (about its filled layout, never above the sheet's own maximum),
   * so it does not jump while its content loads (2026-12-30). A literal Tailwind class.
   */
  minHeightClass?: string;
  /** Optional width override (defaults to 460–560 px range: `max-w-[540px]`). */
  widthClass?: string;
  /** Optional callback for expanding the sheet into a full page. */
  onExpand?: () => void;
  /** Accessible label for the expand button when `onExpand` is provided. */
  expandLabel?: string;
  /**
   * Docked on the right of the screen (the Calendar from 1024 px, 2026-12-30): a non-modal panel
   * in the page's flow, no scrim and no focus trap, so the screen next to it stays usable.
   */
  docked?: boolean;
  /** Docked panel only: triggers the close animation before unmount. */
  closing?: boolean;
  children: ReactNode;
}) {
  // the Escape Radix held back for `onKeyDown`
  const heldEscape = useRef<Event | null>(null);
  const body = panelFields ? (
    <div data-panel-fields="" className="contents">
      {children}
    </div>
  ) : (
    children
  );
  const sheetFooter =
    footer || closeLabel ? (
      <div className="shrink-0">
        {footer}
        {closeLabel && (
          <div className="flex items-center justify-end border-t border-border px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] max-[600px]:px-edge">
            <Button variant="secondary" size="sm" aria-label={closeLabel} onClick={onRequestClose}>
              Close
            </Button>
          </div>
        )}
      </div>
    ) : undefined;
  const headerContent = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2">{header}</div>
      {onExpand && (
        <IconButton aria-label={expandLabel} onClick={onExpand} className="shrink-0">
          <Maximize2 aria-hidden="true" />
        </IconButton>
      )}
    </>
  );
  if (docked)
    return (
      <section
        ref={sheetRef as RefObject<HTMLElement | null>}
        role="dialog"
        aria-modal="false"
        aria-label={label}
        tabIndex={-1}
        data-sheet=""
        data-docked-panel=""
        data-state={closing ? 'closed' : 'open'}
        onKeyDown={(e) => {
          if (onKeyDown) onKeyDown(e, e.key === 'Escape');
          else if (e.key === 'Escape') onRequestClose();
        }}
        className={cn(
          'sticky top-4 flex max-h-[calc(100dvh-2rem)] shrink-0 flex-col self-start overflow-hidden rounded-xl border border-border-card bg-surface-raised text-ink shadow-lg focus:outline-none',
          widthClass ?? 'w-[480px] max-w-[560px]',
        )}
      >
        <div className="flex min-h-[52px] items-center gap-2 border-b border-border px-5 pb-2 pt-2 text-[13px] text-muted">
          {headerContent}
        </div>
        {top}
        <div
          data-sheet-body=""
          className="relative flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto p-5"
        >
          {body}
        </div>
        {sheetFooter}
      </section>
    );
  return (
    <BottomSheet
      open
      onOpenChange={(o) => {
        if (!o) onRequestClose();
      }}
      title={label}
      hideTitle
      data-sheet=""
      className={cn(widthClass ?? 'max-w-[540px]', minHeightClass)}
      contentRef={sheetRef as RefObject<HTMLDivElement | null>}
      // the panels focus themselves (the sheet, or the empty panel's title)
      onOpenAutoFocus={(e) => e.preventDefault()}
      onEscapeKeyDown={
        onKeyDown
          ? (e) => {
              e.preventDefault();
              heldEscape.current = e;
            }
          : undefined
      }
      onKeyDown={
        onKeyDown
          ? (e) => {
              const ours = e.key === 'Escape' && e.nativeEvent === heldEscape.current;
              if (ours) heldEscape.current = null;
              onKeyDown(e, ours);
            }
          : undefined
      }
      header={
        <div className="flex min-h-[52px] items-center gap-2 border-b border-border px-5 pb-2 text-[13px] text-muted max-[600px]:px-edge">
          {headerContent}
        </div>
      }
      top={top}
      footer={sheetFooter}
      bodyClassName="relative gap-[18px] p-5 max-[600px]:px-edge"
    >
      {body}
    </BottomSheet>
  );
}
