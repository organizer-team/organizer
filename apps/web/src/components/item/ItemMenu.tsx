import type { ItemType } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { localToday } from '../../api/inbox.ts';
import { containerPath, useChangeItemType, useEscalate } from '../../api/items.ts';
import type { ItemRef } from '../../api/storage.ts';
import { formatWeekdayDate } from '../../lib/dates.ts';
import { KindIcon, kindLabels } from '../storage/pickers.tsx';
import { EscalateDialog } from './EscalateDialog.tsx';

/** An item as the menu gets it; an inbox entry may add its text (the escalate title's fallback). */
export type MenuItemRef = ItemRef & { text?: string; firstLine?: string };

// The item's ⋯ menu entries outside the Inbox's own controls (P13ChangeType, decisions 2 and 5):
// "Change type ›" (warning "It will move back to the Inbox", the other kinds; not tabs: those stay
// the Inbox panel's way) and "Create project / area from this…". Hidden for viewers and for archived
// or trashed items (CC-05 c5): the caller passes `canEdit` false then.

export const CHANGE_TYPE_WARNING = 'It will move back to the Inbox';

const KINDS: ItemType[] = ['task', 'event', 'document', 'inbox'];

/** The hint of a kind in Change type: an event takes the task's due date, else today, all-day. */
export function changeTypeHint(kind: ItemType, dueDate?: string | null): string | undefined {
  if (kind !== 'event') return undefined;
  return `all-day ${formatWeekdayDate(dueDate ?? localToday())}`;
}

const itemClass =
  'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface';

/** The entries, inside a Radix dropdown `Menu.Content`. */
export function ItemTypeMenuItems({
  item,
  dueDate,
  changeType = true,
  onChangeType,
  onEscalate,
}: {
  item: ItemRef;
  /** A task's due date: the event hint shows it ("all-day Thu 8 Jan"). */
  dueDate?: string | null;
  /** False in the Inbox panel (its tabs change the type). */
  changeType?: boolean;
  onChangeType: (kind: ItemType) => void;
  onEscalate: (to: 'project' | 'area') => void;
}) {
  return (
    <>
      {changeType && (
        <Menu.Sub>
          <Menu.SubTrigger className={itemClass}>
            <span className="flex-1">Change type</span>
            <ChevronRight aria-hidden="true" className="size-4 text-muted" />
          </Menu.SubTrigger>
          <Menu.Portal>
            <Menu.SubContent
              aria-label="Change type"
              className="z-50 min-w-56 rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg"
            >
              <Menu.Label className="px-2 py-1 text-xs text-muted">
                {item.home === 'inbox' ? 'It stays in the Inbox' : CHANGE_TYPE_WARNING}
              </Menu.Label>
              {KINDS.filter((k) => k !== item.type).map((k) => {
                const hint = changeTypeHint(k, dueDate);
                return (
                  <Menu.Item key={k} className={itemClass} onSelect={() => onChangeType(k)}>
                    <KindIcon kind={k} />
                    <span>
                      {kindLabels[k]}
                      {hint && <span className="text-muted"> · {hint}</span>}
                    </span>
                  </Menu.Item>
                );
              })}
            </Menu.SubContent>
          </Menu.Portal>
        </Menu.Sub>
      )}
      <Menu.Item className={itemClass} onSelect={() => onEscalate('project')}>
        Create project from this…
      </Menu.Item>
      <Menu.Item className={itemClass} onSelect={() => onEscalate('area')}>
        Create area from this…
      </Menu.Item>
    </>
  );
}

/**
 * Change type and escalate of one item: `items(item)` gives the menu entries (none when `canEdit`
 * is false), `dialog` the escalate dialog (render it outside the menu, which unmounts on close).
 */
export function useItemMenu(spaceId: string) {
  const navigate = useNavigate();
  const changeType = useChangeItemType(spaceId);
  const escalate = useEscalate(spaceId);
  const [open, setOpen] = useState<{ item: MenuItemRef; to: 'project' | 'area' } | null>(null);
  const items = (
    item: MenuItemRef | null,
    opts: {
      canEdit: boolean;
      dueDate?: string | null;
      changeType?: boolean;
      /** Runs before the type change (the document page waits for collab); rejects to cancel. */
      prepare?: () => Promise<void>;
    },
  ): ReactNode =>
    item && opts.canEdit ? (
      <ItemTypeMenuItems
        item={item}
        dueDate={opts.dueDate}
        changeType={opts.changeType}
        onChangeType={(kind) => changeType.mutate({ item, kind, prepare: opts.prepare })}
        onEscalate={(to) => setOpen({ item, to })}
      />
    ) : null;
  const dialog = open && (
    <EscalateDialog
      open
      spaceId={spaceId}
      to={open.to}
      item={open.item}
      pending={escalate.isPending}
      onClose={() => setOpen(null)}
      onSubmit={(v) =>
        escalate.mutate(
          { item: open.item, to: open.to, ...v },
          {
            onSuccess: (r) => {
              setOpen(null);
              const made = 'project' in r ? r.project : r.area;
              void navigate(containerPath(spaceId, open.to, made.id));
            },
          },
        )
      }
    />
  );
  return {
    items,
    dialog,
    /** Opens the escalate dialog directly (row menus built from plain actions). */
    escalate: (item: MenuItemRef, to: 'project' | 'area') => setOpen({ item, to }),
    changeType: (item: ItemRef, kind: ItemType) => changeType.mutate({ item, kind }),
  };
}
