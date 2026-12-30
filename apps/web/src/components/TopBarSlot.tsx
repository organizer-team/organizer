import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useNarrow } from '../lib/breakpoint.ts';

// The narrow top bar's title slot (2026-12-30): a page may put its own title there (the document
// page's breadcrumb) below 600 px; while it does, the bar hides the app name.

interface TopBarSlot {
  el: HTMLElement | null;
  claim: () => () => void;
}

const SlotContext = createContext<TopBarSlot | null>(null);

/** AppShell's side: the slot element, and whether a page fills it. */
export function useTopBarSlotState() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims((n) => n + 1);
    return () => setClaims((n) => n - 1);
  }, []);
  const value = useMemo<TopBarSlot>(() => ({ el, claim }), [el, claim]);
  return { value, setEl, filled: claims > 0 };
}

export function TopBarSlotProvider({
  value,
  children,
}: {
  value: TopBarSlot | null;
  children: ReactNode;
}) {
  return <SlotContext.Provider value={value}>{children}</SlotContext.Provider>;
}

/** True when the page's title goes into the top bar: a narrow top bar exists and the screen is below 600 px. */
export function useInTopBar(): boolean {
  const slot = useContext(SlotContext);
  const narrow = useNarrow();
  return narrow && slot?.el != null;
}

/** Renders its children into the top bar's title slot (only when `useInTopBar()`). */
export function TopBarPortal({ children }: { children: ReactNode }) {
  const slot = useContext(SlotContext);
  const active = useInTopBar();
  const claim = slot?.claim;
  useLayoutEffect(() => (active && claim ? claim() : undefined), [active, claim]);
  if (!active || !slot?.el) return null;
  return createPortal(children, slot.el);
}
