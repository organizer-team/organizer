import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { BottomSheet } from '../components/ui/bottom-sheet.tsx';
import { Button } from '../components/ui/button.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { Modal } from '../components/ui/dialog.tsx';
import { AnchoredPopover } from '../components/ui/popover.tsx';
import { Sheet } from '../components/ui/sheet.tsx';
import { Tooltip } from '../components/ui/tooltip.tsx';

const meta: Meta = {
  title: 'UI/Overlays',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

function ModalDemo() {
  const [open, setOpen] = useState(true);
  return (
    <div className="bg-surface p-4">
      <Button onClick={() => setOpen(true)}>Open modal</Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Rename folder"
        description="Choose a new name for this folder."
      >
        <p className="text-sm text-ink">Modal body content goes here.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => setOpen(false)}>Save</Button>
        </div>
      </Modal>
    </div>
  );
}

export const ModalOpen: Story = {
  render: () => <ModalDemo />,
};

function ConfirmDemo({ destructive = false, error }: { destructive?: boolean; error?: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="bg-surface p-4">
      <Button onClick={() => setOpen(true)}>Open confirm</Button>
      <ConfirmDialog
        open={open}
        title={destructive ? 'Delete item permanently?' : 'Archive project?'}
        description={
          destructive
            ? 'This cannot be undone. The item and its history will be removed.'
            : 'Archived projects are hidden from active lists but can be restored later.'
        }
        confirmLabel={destructive ? 'Delete forever' : 'Archive'}
        destructive={destructive}
        error={error}
        onConfirm={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      />
    </div>
  );
}

export const ConfirmDefault: Story = {
  render: () => <ConfirmDemo />,
};

export const ConfirmDestructiveWithError: Story = {
  render: () => (
    <ConfirmDemo destructive error="Could not delete item right now. Please try again." />
  ),
};

function BottomSheetDemo() {
  const [open, setOpen] = useState(true);
  return (
    <div className="bg-surface p-4">
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title="Quick actions"
        description="Choose an action for the selected item."
        trigger={<Button variant="secondary">Open bottom sheet</Button>}
        bodyClassName="gap-2 px-6 pb-6"
      >
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Move to Inbox
        </Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>
          Archive
        </Button>
      </BottomSheet>
    </div>
  );
}

export const BottomSheetOpen: Story = {
  render: () => <BottomSheetDemo />,
};

function DockedSheetDemo() {
  const sheetRef = useRef<HTMLElement | null>(null);
  return (
    <div className="flex min-h-[420px] items-start justify-end bg-surface p-4">
      <Sheet
        label="Item details"
        sheetRef={sheetRef}
        onRequestClose={() => {}}
        docked
        header={<span className="font-medium text-ink">Item details</span>}
        closeLabel="Close details"
      >
        <p className="text-sm text-ink">
          Docked sheet stays in the page flow without a scrim or focus trap.
        </p>
      </Sheet>
    </div>
  );
}

export const SheetDocked: Story = {
  render: () => <DockedSheetDemo />,
};

function AnchoredPopoverDemo() {
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(true);
  return (
    <div className="min-h-[260px] bg-surface p-4">
      <div className="relative max-w-sm">
        <Button ref={anchor} variant="secondary" onClick={() => setOpen((o) => !o)}>
          Repeat options
        </Button>
        {open && (
          <AnchoredPopover label="Repeat options" anchor={anchor} onClose={() => setOpen(false)}>
            <p className="text-sm text-ink">Configure how often this item repeats.</p>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => setOpen(false)}>
                Done
              </Button>
            </div>
          </AnchoredPopover>
        )}
      </div>
    </div>
  );
}

export const PopoverOpen: Story = {
  render: () => <AnchoredPopoverDemo />,
};

export const TooltipExample: Story = {
  render: () => (
    <div className="flex items-center gap-4 bg-surface p-6">
      <Tooltip label="Create a new task">
        <Button variant="secondary">Hover or focus me</Button>
      </Tooltip>
      <Tooltip label="Hidden tooltip" disabled>
        <Button variant="ghost">Disabled tooltip</Button>
      </Tooltip>
    </div>
  ),
};
