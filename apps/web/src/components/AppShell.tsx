import * as Dialog from '@radix-ui/react-dialog';
import { Menu } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useReducedMotion } from '../lib/breakpoint.ts';
import { pushLayer } from '../lib/layers.ts';
import {
  useCollapseShortcut,
  useLayout,
  useSidebarCollapsed,
  type Layout,
} from '../lib/sidebar.ts';
import { useAppStatus } from '../lib/status.ts';
import { pressedOnToast } from '../lib/toast.ts';
import { navEntries } from '../nav.ts';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { Sidebar, type SidebarProps } from './Sidebar.tsx';
import { TopBarSlotProvider, useTopBarSlotState } from './TopBarSlot.tsx';
import { dragStyle, useDragToClose } from './ui/bottom-sheet.tsx';
import { Button } from './ui/button.tsx';
import { CommandPalette, type CommandPaletteItem } from './ui/command-palette.tsx';

export interface AppShellProps {
  spaceId: string;
  children: ReactNode;
  /** Forces a layout (Storybook / tests); by default it follows the window width. */
  layout?: Layout;
  /** Opens the drawer initially (Storybook / tests). */
  defaultDrawerOpen?: boolean;
  /** Spaces, user and actions for the sidebar. */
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
    | 'onNewResource'
    | 'onSearch'
    | 'counts'
    | 'deletedSpacesCount'
    | 'calendars'
    | 'onToggleCalendar'
    | 'tasksLayerVisible'
    | 'onToggleTasksLayer'
  >;
  /** Extra commands for the built-in CommandPalette (Cmd/Ctrl+K). */
  commandItems?: CommandPaletteItem[];
  /** Shown above the main area (defaults to `<ConnectionBanner />`). */
  banner?: ReactNode;
}

/** Sidebar (expanded, rail or drawer), CommandPalette (Cmd+K), and the main area. */
export function AppShell({
  spaceId,
  children,
  layout,
  defaultDrawerOpen = false,
  data,
  commandItems,
  banner,
}: AppShellProps) {
  const navigate = useNavigate();
  const status = useAppStatus();
  const detected = useLayout();
  const current = layout ?? detected;
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const [drawerOpen, setDrawerOpen] = useState(defaultDrawerOpen);
  const [drawerEl, setDrawerEl] = useState<HTMLDivElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const reduced = useReducedMotion();
  const { value: topBarSlot, setEl: setTopBarEl, filled: topBarFilled } = useTopBarSlotState();

  const drawerDrag = useDragToClose({
    axis: 'x',
    sign: -1,
    share: 0.4,
    size: () => drawerEl?.getBoundingClientRect().width ?? 0,
    onClose: () => setDrawerOpen(false),
    open: drawerOpen,
  });

  useEffect(() => {
    if (!drawerOpen || !drawerEl) return;
    return pushLayer(drawerEl);
  }, [drawerOpen, drawerEl]);

  useCollapseShortcut(toggleCollapsed, current === 'wide');

  const defaultCommands = useMemo<CommandPaletteItem[]>(() => {
    const navCmds: CommandPaletteItem[] = navEntries.map((entry) => ({
      id: `nav-${entry.path}`,
      label: `Go to ${entry.title}`,
      group: 'Navigation',
      onSelect: () => void navigate(`/s/${spaceId}/${entry.path}`),
    }));
    const spaceCmds: CommandPaletteItem[] = (data?.spaces ?? [])
      .filter((s) => s.id !== spaceId)
      .map((s) => ({
        id: `space-${s.id}`,
        label: `Switch to ${s.name}`,
        group: 'Spaces',
        onSelect: () => void navigate(`/s/${s.id}/inbox`),
      }));
    return [...(commandItems ?? []), ...navCmds, ...spaceCmds];
  }, [commandItems, data?.spaces, navigate, spaceId]);

  const handleOpenSearch = () => {
    if (data?.onSearch) {
      data.onSearch();
    } else {
      setPaletteOpen(true);
    }
  };

  const sidebarData: SidebarProps = {
    ...data,
    spaceId,
    onSearch: handleOpenSearch,
  };

  const resolvedBanner =
    banner !== undefined ? banner : <ConnectionBanner connection={status.connection} />;

  const palette = !data?.onSearch ? (
    <CommandPalette
      open={paletteOpen}
      onOpenChange={setPaletteOpen}
      items={defaultCommands}
      enableShortcut
    />
  ) : null;

  const main = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {resolvedBanner}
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
                <Dialog.Content
                  ref={setDrawerEl}
                  aria-describedby={undefined}
                  data-drawer-content=""
                  {...drawerDrag.handlers}
                  onDragStart={(e) => e.preventDefault()}
                  onKeyDownCapture={drawerDrag.clearDrag}
                  onPointerDownOutside={(e) => {
                    if (pressedOnToast(e.target)) e.preventDefault();
                  }}
                  onInteractOutside={(e) => {
                    if (pressedOnToast(e.target)) e.preventDefault();
                  }}
                  onClickCapture={(e) => {
                    if (!drawerDrag.wasDragged()) return;
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  style={dragStyle('x', -1, drawerDrag.offset, drawerDrag.dragging, reduced)}
                  className="fixed inset-y-0 left-0 z-50 w-[85vw] touch-pan-y shadow-[12px_0_32px_color-mix(in_srgb,var(--ink)_18%,transparent)] focus:outline-none min-[600px]:w-[min(85vw,320px)] landscape:w-[min(85vw,320px)]"
                >
                  <Dialog.Title className="sr-only">Navigation</Dialog.Title>
                  <Sidebar {...sidebarData} inDrawer onNavigate={() => setDrawerOpen(false)} />
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
            {!topBarFilled && <span className="font-heading text-lg font-semibold">organizer</span>}
            <div
              ref={setTopBarEl}
              data-testid="top-bar-slot"
              className="flex min-w-0 flex-1 items-center overflow-hidden empty:hidden"
            />
          </header>
          {main}
          {palette}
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
            {...sidebarData}
            collapsed={shownRail}
            targetCollapsed={rail}
            onToggleCollapse={current === 'wide' ? toggleCollapsed : undefined}
          />
        )}
      </AnimatedSidebar>
      {main}
      {palette}
    </div>
  );
}

/** The expanded sidebar's and the rail's widths (px, `Sidebar`'s `w-[248px]` and `w-16`). */
export const SIDEBAR_WIDTH = 248;
export const RAIL_WIDTH = 64;
/** The collapse / expand slide (ms). */
export const SIDEBAR_SLIDE_MS = 220;

type Phase = 'idle' | 'collapsing' | 'expanding';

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
  useEffect(() => {
    if (phase === 'idle') return;
    const t = window.setTimeout(() => setPhase('idle'), SIDEBAR_SLIDE_MS + 80);
    return () => window.clearTimeout(t);
  }, [phase]);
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
