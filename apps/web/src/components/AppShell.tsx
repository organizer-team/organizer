import * as Dialog from '@radix-ui/react-dialog';
import { Menu } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useReducedMotion } from '../lib/breakpoint.ts';
import { pushLayer } from '../lib/layers.ts';
import { pressedOnToast } from '../lib/toast.ts';
import {
  useCollapseShortcut,
  useLayout,
  useSidebarCollapsed,
  type Layout,
} from '../lib/sidebar.ts';
import { Sidebar, type SidebarProps } from './Sidebar.tsx';
import { TopBarSlotProvider, useTopBarSlotState } from './TopBarSlot.tsx';
import { dragStyle, useDragToClose } from './ui/bottom-sheet.tsx';
import { Button } from './ui/button.tsx';

export interface AppShellProps {
  spaceId: string;
  children: ReactNode;
  /** Forces a layout (Storybook); by default it follows the window width. */
  layout?: Layout;
  /** Opens the drawer initially (Storybook). */
  defaultDrawerOpen?: boolean;
  /** Spaces, user and create action for the sidebar. */
  data?: Pick<
    SidebarProps,
    | 'spaces'
    | 'user'
    | 'onCreateSpace'
    | 'live'
    | 'onCapture'
    | 'onNewTask'
    | 'onNewEvent'
    | 'onNewDocument'
    | 'onNewProject'
    | 'onNewArea'
    | 'onNewFolder'
    | 'onSearch'
    | 'counts'
    | 'deletedSpacesCount'
  >;
  /** Shown above the main area (the connection banner). */
  banner?: ReactNode;
}

/** Sidebar (expanded, rail or drawer, NV-01, NV-09) and the main area. */
export function AppShell({
  spaceId,
  children,
  layout,
  defaultDrawerOpen = false,
  data,
  banner,
}: AppShellProps) {
  const detected = useLayout();
  const current = layout ?? detected;
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const [drawerOpen, setDrawerOpen] = useState(defaultDrawerOpen);
  const [drawerEl, setDrawerEl] = useState<HTMLDivElement | null>(null);
  const reduced = useReducedMotion();
  const { value: topBarSlot, setEl: setTopBarEl, filled: topBarFilled } = useTopBarSlotState();
  // the drawer follows a drag to the left; past 40 % of its width or on a fast flick it closes
  const drawerDrag = useDragToClose({
    axis: 'x',
    sign: -1,
    share: 0.4,
    size: () => drawerEl?.getBoundingClientRect().width ?? 0,
    onClose: () => setDrawerOpen(false),
    open: drawerOpen,
  });
  // the Toaster renders in the open drawer (lib/layers.ts)
  useEffect(() => {
    if (!drawerOpen || !drawerEl) return;
    return pushLayer(drawerEl);
  }, [drawerOpen, drawerEl]);
  // Only the wide layout shows the stored choice; elsewhere the shortcut would flip it unseen.
  useCollapseShortcut(toggleCollapsed, current === 'wide');

  // The window never scrolls: the shell is exactly the viewport (`h-dvh`, overflow hidden) and only
  // `main` (and the sidebar's own list) scrolls. `main` is `relative` so that absolutely positioned
  // descendants (the `sr-only` labels and hints of the pages) take it as their containing block;
  // without it they were placed against the initial containing block at their static position deep
  // in the scrolled content and stretched the document, so the window scrolled too (2026-12-29).
  // Below 600 px one edge spacing on every side: the drawer's content inset (`--spacing-edge` in
  // styles.css, also the drawer's padding), so the page lines up with the open drawer
  // (2026-12-29); at the bottom plus the safe-area inset.
  const main = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {banner}
      <main
        id="main"
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-8 md:px-12 max-[600px]:px-edge max-[600px]:pt-edge max-[600px]:pb-[calc(var(--spacing-edge)+env(safe-area-inset-bottom))]"
      >
        {children}
      </main>
    </div>
  );

  if (current === 'narrow') {
    return (
      <TopBarSlotProvider value={topBarSlot}>
        <div className="flex h-dvh flex-col overflow-hidden bg-surface text-ink">
          <header className="flex shrink-0 items-center gap-2.5 border-b border-border bg-sidebar-field px-6 py-2 text-sidebar-ink max-[600px]:px-edge">
            <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
              <Dialog.Trigger asChild>
                <Button
                  variant="ghost"
                  size={null}
                  aria-label="Open navigation"
                  // the 18 px icon (not the 44 px box) on the edge: the box overlaps the inset by
                  // its own 13 px of padding; the app name keeps its gap after the box
                  className="size-11 max-[600px]:-ml-[13px] text-sidebar-ink hover:bg-sidebar-card focus-visible:outline-sidebar-focus-ring [&_svg]:size-[18px]"
                >
                  <Menu aria-hidden="true" />
                </Button>
              </Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Overlay
                  data-testid="drawer-backdrop"
                  data-overlay-scrim=""
                  className="fixed inset-0 z-40 bg-scrim"
                />
                {/* portrait phones: 85 % of the width; landscape and from 600 px (tablets) the
                  usual width, never more than 85 % (2026-12-29). Slides in from the left; a drag
                  to the left closes it (vertical moves scroll its list). */}
                <Dialog.Content
                  ref={setDrawerEl}
                  aria-describedby={undefined}
                  data-drawer-content=""
                  {...drawerDrag.handlers}
                  // a mouse drag over a link would start the browser's link drag (and cancel ours)
                  onDragStart={(e) => e.preventDefault()}
                  onKeyDownCapture={drawerDrag.clearDrag}
                  // a tap on a toast (its Undo) is not a tap outside the drawer
                  onPointerDownOutside={(e) => {
                    if (pressedOnToast(e.target)) e.preventDefault();
                  }}
                  onInteractOutside={(e) => {
                    if (pressedOnToast(e.target)) e.preventDefault();
                  }}
                  onClickCapture={(e) => {
                    // the click that ends a drag does not open a link
                    if (!drawerDrag.wasDragged()) return;
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  style={dragStyle('x', -1, drawerDrag.offset, drawerDrag.dragging, reduced)}
                  className="fixed inset-y-0 left-0 z-50 w-[85vw] touch-pan-y shadow-[12px_0_32px_color-mix(in_srgb,var(--ink)_18%,transparent)] focus:outline-none min-[600px]:w-[min(85vw,320px)] landscape:w-[min(85vw,320px)]"
                >
                  <Dialog.Title className="sr-only">Navigation</Dialog.Title>
                  <Sidebar
                    {...data}
                    spaceId={spaceId}
                    inDrawer
                    onNavigate={() => setDrawerOpen(false)}
                  />
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
            {/* a page's own title (the document breadcrumb, below 600 px) replaces the app name */}
            {!topBarFilled && <span className="font-heading text-lg font-semibold">organizer</span>}
            <div
              ref={setTopBarEl}
              data-testid="top-bar-slot"
              className="flex min-w-0 flex-1 items-center overflow-hidden empty:hidden"
            />
          </header>
          {main}
        </div>
      </TopBarSlotProvider>
    );
  }

  const rail = current === 'medium' || collapsed;
  return (
    <div className="flex h-dvh overflow-hidden bg-surface text-ink">
      <AnimatedSidebar rail={rail} reduced={reduced || current !== 'wide'}>
        {(shownRail) => (
          <Sidebar
            {...data}
            spaceId={spaceId}
            collapsed={shownRail}
            targetCollapsed={rail}
            onToggleCollapse={current === 'wide' ? toggleCollapsed : undefined}
          />
        )}
      </AnimatedSidebar>
      {main}
    </div>
  );
}

/** The expanded sidebar's and the rail's widths (px, `Sidebar`'s `w-[248px]` and `w-16`). */
export const SIDEBAR_WIDTH = 248;
export const RAIL_WIDTH = 64;
/** The collapse / expand slide (ms, 2026-12-30). */
export const SIDEBAR_SLIDE_MS = 220;

type Phase = 'idle' | 'collapsing' | 'expanding';

/**
 * The wide sidebar's Collapse / Expand (2026-12-30): its box slides between the two widths and the
 * main area (flex-1) follows in the same transition. Collapsing keeps the expanded sidebar while
 * the box narrows (clipped, labels fading out; icons keep their place), then shows the rail;
 * expanding shows the expanded sidebar at once (labels fading in) while the box widens. Reduced
 * motion (or another layout): no animation.
 */
function AnimatedSidebar({
  rail,
  reduced,
  children,
}: {
  rail: boolean;
  reduced: boolean;
  children: (shownRail: boolean) => ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [prevRail, setPrevRail] = useState(rail);
  if (prevRail !== rail) {
    setPrevRail(rail);
    setPhase(reduced ? 'idle' : rail ? 'collapsing' : 'expanding');
  }
  // the end of the slide (transitionend, with a timer as a fallback when it never fires)
  useEffect(() => {
    if (phase === 'idle') return;
    const t = window.setTimeout(() => setPhase('idle'), SIDEBAR_SLIDE_MS + 80);
    return () => window.clearTimeout(t);
  }, [phase]);
  // expanding: the labels start hidden and fade in from the next frame
  const [fadeIn, setFadeIn] = useState(false);
  useEffect(() => {
    if (phase !== 'expanding') return;
    const id = requestAnimationFrame(() => setFadeIn(true));
    return () => {
      cancelAnimationFrame(id);
      setFadeIn(false);
    };
  }, [phase]);
  const shownRail = rail && phase !== 'collapsing';
  const labels = phase === 'collapsing' || (phase === 'expanding' && !fadeIn) ? 'hidden' : 'shown';
  return (
    <div
      data-sidebar-box=""
      data-sidebar-phase={phase}
      data-sidebar-labels={labels}
      className="shrink-0 overflow-hidden"
      style={{
        width: rail ? RAIL_WIDTH : SIDEBAR_WIDTH,
        transition: reduced ? undefined : `width ${SIDEBAR_SLIDE_MS}ms ease-in-out`,
      }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'width') setPhase('idle');
      }}
    >
      {children(shownRail)}
    </div>
  );
}
