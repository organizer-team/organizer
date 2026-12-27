import * as Menu from '@radix-ui/react-dropdown-menu';
import type { SpaceListEntry, SpaceRole } from '@organizer/shared';
import { Check, ChevronsUpDown, Plus, Settings, Trash2 } from 'lucide-react';
import { forwardRef, type ComponentProps } from 'react';
import { Button } from './ui/button.tsx';
import { cn } from '../lib/utils.ts';

export const roleLabel: Record<SpaceRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
};

export function membersLabel(n: number): string {
  return n === 1 ? '1 member' : `${n} members`;
}

export interface SpaceSwitcherProps {
  /** Sorted: personal first, then by name. */
  spaces: SpaceListEntry[];
  current: SpaceListEntry | undefined;
  onSelect: (spaceId: string) => void;
  onCreate: () => void;
  onSettings: () => void;
  onDeleted: () => void;
  /** How many spaces are in the trash (the count after "Deleted spaces"); undefined: none shown. */
  deletedCount?: number;
  /** The 64 px rail: only the initial. */
  rail?: boolean;
  /** Classes of the trigger (the sidebar's row style). */
  triggerClassName?: string;
  /** Opens the menu initially (Storybook). */
  defaultOpen?: boolean;
  /** Renders the menu inline instead of in a portal (Storybook). */
  modal?: boolean;
}

const Trigger = forwardRef<HTMLButtonElement, ComponentProps<'button'>>(
  function Trigger(props, ref) {
    return (
      <Button
        variant="ghost"
        size={null}
        ref={ref}
        type="button"
        {...props}
        className={cn('justify-start text-left font-normal whitespace-normal', props.className)}
      />
    );
  },
);

const itemClass =
  'flex min-h-10 cursor-default items-center gap-3 rounded-md px-3 py-2 text-sm text-ink outline-none data-[highlighted]:bg-surface';

/** "Owner · 4 members"; a personal space "Only you" (WSpaces.dc.html). */
export function spaceSubtitle(
  s: Pick<SpaceListEntry, 'isPersonal' | 'role' | 'memberCount'>,
): string {
  return s.isPersonal ? 'Only you' : `${roleLabel[s.role]} · ${membersLabel(s.memberCount)}`;
}

/** NV-02: the active space; the menu lists the spaces with role, Create, settings, deleted spaces. */
export function SpaceSwitcher({
  spaces,
  current,
  onSelect,
  onCreate,
  onSettings,
  onDeleted,
  deletedCount,
  rail = false,
  triggerClassName,
  defaultOpen,
  modal,
}: SpaceSwitcherProps) {
  const name = current?.name ?? 'Space';
  const subtitle = current ? spaceSubtitle(current) : 'Loading…';
  return (
    <Menu.Root defaultOpen={defaultOpen} modal={modal}>
      <Menu.Trigger asChild>
        <Trigger aria-label={rail ? `Space: ${name}` : undefined} className={triggerClassName}>
          <span
            aria-hidden="true"
            className={
              rail
                ? 'flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-primary text-sm font-semibold text-on-primary'
                : 'flex size-[26px] shrink-0 items-center justify-center rounded-[7px] bg-primary text-[13px] font-semibold text-on-primary'
            }
          >
            {name.charAt(0).toUpperCase()}
          </span>
          {!rail && (
            <>
              <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
                <span className="truncate text-sm font-semibold">
                  <span className="sr-only">Space: </span>
                  {name}
                </span>
                <span className="text-xs text-sidebar-muted">{subtitle}</span>
              </span>
              <ChevronsUpDown aria-hidden="true" className="size-4 text-sidebar-muted" />
            </>
          )}
        </Trigger>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="start"
          sideOffset={6}
          className="z-50 flex max-h-[70dvh] w-72 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border-card bg-surface-raised p-1.5 text-ink shadow-xl"
        >
          <Menu.RadioGroup value={current?.id} onValueChange={onSelect}>
            {spaces.map((s) => (
              <Menu.RadioItem key={s.id} value={s.id} className={itemClass}>
                <span
                  aria-hidden="true"
                  className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface font-semibold"
                >
                  {s.name.charAt(0).toUpperCase()}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    {s.name}
                    {s.isPersonal && <span className="font-normal text-muted"> (personal)</span>}
                  </span>
                  <span className="text-xs text-muted">{spaceSubtitle(s)}</span>
                </span>
                <Menu.ItemIndicator>
                  <Check aria-hidden="true" className="size-4 text-primary" />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Item className={itemClass} onSelect={onCreate}>
            <Plus aria-hidden="true" className="size-4" />
            Create space
          </Menu.Item>
          <Menu.Item className={itemClass} onSelect={onSettings}>
            <Settings aria-hidden="true" className="size-4" />
            Space settings
          </Menu.Item>
          <Menu.Item className={itemClass} onSelect={onDeleted}>
            <Trash2 aria-hidden="true" className="size-4" />
            <span className="flex-1">Deleted spaces</span>
            {deletedCount !== undefined && deletedCount > 0 && (
              <span className="text-xs text-muted">{deletedCount}</span>
            )}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
