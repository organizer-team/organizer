import * as Dialog from '@radix-ui/react-dialog';
import { Menu } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  useCollapseShortcut,
  useLayout,
  useSidebarCollapsed,
  type Layout,
} from '../lib/sidebar.ts';
import { Sidebar, type SidebarProps } from './Sidebar.tsx';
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
  // Only the wide layout shows the stored choice; elsewhere the shortcut would flip it unseen.
  useCollapseShortcut(toggleCollapsed, current === 'wide');

  // The window never scrolls: the shell is exactly the viewport (`h-dvh`, overflow hidden) and only
  // `main` (and the sidebar's own list) scrolls. `main` is `relative` so that absolutely positioned
  // descendants (the `sr-only` labels and hints of the pages) take it as their containing block;
  // without it they were placed against the initial containing block at their static position deep
  // in the scrolled content and stretched the document, so the window scrolled too (2026-12-29).
  // Below 600 px one edge spacing (2 = 8 px, the top bar's vertical padding) on every side.
  const main = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {banner}
      <main
        id="main"
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-8 md:px-12 max-[600px]:px-2 max-[600px]:pt-2"
      >
        {children}
      </main>
    </div>
  );

  if (current === 'narrow') {
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-surface text-ink">
        <header className="flex shrink-0 items-center gap-2.5 border-b border-border bg-sidebar-field px-6 py-2 text-sidebar-ink max-[600px]:px-2">
          <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
            <Dialog.Trigger asChild>
              <Button
                variant="ghost"
                size={null}
                aria-label="Open navigation"
                className="size-11 text-sidebar-ink hover:bg-sidebar-card focus-visible:outline-sidebar-focus-ring [&_svg]:size-[18px]"
              >
                <Menu aria-hidden="true" />
              </Button>
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay
                data-testid="drawer-backdrop"
                className="fixed inset-0 z-40 bg-ink/30"
              />
              <Dialog.Content
                aria-describedby={undefined}
                className="fixed inset-y-0 left-0 z-50 shadow-[12px_0_32px_color-mix(in_srgb,var(--ink)_18%,transparent)] focus:outline-none"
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
          <span className="font-heading text-lg font-semibold">organizer</span>
        </header>
        {main}
      </div>
    );
  }

  const rail = current === 'medium' || collapsed;
  return (
    <div className="flex h-dvh overflow-hidden bg-surface text-ink">
      <div className="shrink-0">
        <Sidebar
          {...data}
          spaceId={spaceId}
          collapsed={rail}
          onToggleCollapse={current === 'wide' ? toggleCollapsed : undefined}
        />
      </div>
      {main}
    </div>
  );
}
