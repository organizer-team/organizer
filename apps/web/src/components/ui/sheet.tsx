import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { LayerContext } from './layer.tsx';
import { createPortal } from 'react-dom';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The focusable elements inside `root`, in DOM order (hidden ones skipped). */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.closest('[hidden]') && el.getAttribute('aria-hidden') !== 'true',
  );
}

/** Keeps Tab and Shift+Tab inside `root` (keys from portals outside it are theirs). */
export function trapTab(e: KeyboardEvent<HTMLElement>, root: HTMLElement | null) {
  if (e.key !== 'Tab' || !root) return;
  if (!(e.target instanceof Node) || !root.contains(e.target)) return;
  const all = focusables(root);
  if (all.length === 0) {
    e.preventDefault();
    root.focus();
    return;
  }
  const first = all[0]!;
  const last = all[all.length - 1]!;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === root)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

/**
 * The full-height overlay sheet of the task and event cards (Tasks.dc.html showPanel): a scrim over
 * the screen and a sheet on the right (460 px; full width below 768 px). A modal dialog: focus stays
 * inside (Tab trap), a click on the scrim asks to close. The caller handles Esc in `onKeyDown`.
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
  children,
}: {
  label: string;
  sheetRef: RefObject<HTMLElement | null>;
  onRequestClose: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  /** The top bar (close button, …). */
  header: ReactNode;
  /** Above the scrolling body, below the header (the Inbox panel's type tabs). */
  top?: ReactNode;
  /** Below the scrolling body (the Inbox panel's Ready). */
  footer?: ReactNode;
  /** An item panel (task, event, Inbox): its fields are bare (`[data-panel-fields]` in styles.css). */
  panelFields?: boolean;
  children: ReactNode;
}) {
  // the page under the sheet does not scroll while it is open
  const prevOverflow = useRef<string>('');
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  // one stable ref callback: the sheet's own ref and the layer floating lists go into
  const setRoot = useCallback(
    (el: HTMLDivElement | null) => {
      (sheetRef as RefObject<HTMLDivElement | null>).current = el;
      setLayer(el);
    },
    [sheetRef],
  );
  useEffect(() => {
    prevOverflow.current = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow.current;
    };
  }, []);
  return createPortal(
    <>
      <div
        aria-hidden="true"
        data-testid="sheet-scrim"
        className="fixed inset-0 z-40 bg-ink/20"
        onClick={onRequestClose}
      />
      <div
        ref={setRoot}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-sheet=""
        tabIndex={-1}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (!e.defaultPrevented) trapTab(e, sheetRef.current);
        }}
        className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-border bg-surface-raised text-ink shadow-[-12px_0_32px_color-mix(in_srgb,var(--ink)_12%,transparent)] focus:outline-none md:w-[460px]"
      >
        <div className="flex min-h-[61px] items-center gap-2 border-b border-border px-5 py-3.5 text-[13px] text-muted">
          {header}
        </div>
        <LayerContext.Provider value={layer}>
          {top}
          <div
            data-panel-fields={panelFields ? '' : undefined}
            className="relative flex flex-1 flex-col gap-[18px] overflow-y-auto p-5"
          >
            {children}
          </div>
          {footer}
        </LayerContext.Provider>
      </div>
    </>,
    document.body,
  );
}
