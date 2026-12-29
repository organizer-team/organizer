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

  const main = (
    <div className="flex min-w-0 flex-1 flex-col">
      {banner}
      <main id="main" className="min-w-0 flex-1 overflow-y-auto px-6 py-8 md:px-12">
        {children}
      </main>
    </div>
  );

  if (current === 'narrow') {
    return (
      <div className="flex min-h-dvh flex-col bg-surface text-ink">
        <header className="flex items-center gap-2.5 border-b border-border bg-sidebar-field px-6 py-2 text-sidebar-ink">
          <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
            <Dialog.Trigger asChild>
              <Button
                variant="secondary"
                size={null}
                aria-label="Open navigation"
                className="size-11 border-sidebar-border bg-sidebar-card text-sidebar-ink focus-visible:outline-sidebar-focus-ring [&_svg]:size-[18px]"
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
    <div className="flex h-dvh bg-surface text-ink">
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
