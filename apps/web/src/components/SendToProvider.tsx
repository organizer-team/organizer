import { CalendarDays, CheckSquare, FolderKanban, FolderOpen, Inbox, Layers } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useApi } from '../api/context.tsx';
import { itemsOf, useAreasList, useProjectsList } from '../api/para.ts';
import {
  executeLinkToContainers,
  executeMoveToHomeTarget,
  executeMoveToInbox,
  isAlreadyInTarget,
  SEND_TARGET_ORDER,
  SEND_TARGETS,
  type SendableItem,
  type SendBatchCallbacks,
  type SendTarget,
} from '../lib/send-to.ts';
import { isInboxConfirmSuppressed, setInboxConfirmSuppressed } from '../lib/send-to-prefs.ts';
import { Button } from './ui/button.tsx';
import { ConfirmDialog } from './ui/confirm.tsx';
import { Modal } from './ui/dialog.tsx';
import { Checkbox } from './ui/field.tsx';
import { MultiPicker, type PickerOption } from './ui/multi-picker.tsx';

export interface SendToContextValue {
  /** Currently dragged items, or null when not dragging. */
  dragging: SendableItem[] | null;
  /** Starts a sidebar-compatible drag of one or more items. */
  startDrag: (items: SendableItem[], e: DragEvent, callbacks?: SendBatchCallbacks) => void;
  /** Clears the active drag state. */
  endDrag: () => void;
  /** Executes the drop of the currently dragged items onto a sidebar target. */
  dropOnTarget: (target: SendTarget) => void;
  /** Runs the same target action as dropping `items` onto `target`. */
  sendItems: (items: SendableItem[], target: SendTarget, callbacks?: SendBatchCallbacks) => void;
  /** Opens the compact "Send to…" target menu for `items`. */
  openSendToMenu: (items: SendableItem[], callbacks?: SendBatchCallbacks) => void;
}

const SendToContext = createContext<SendToContextValue | null>(null);

export function useOptionalSendTo(): SendToContextValue | null {
  return useContext(SendToContext);
}

export function useSendTo(): SendToContextValue {
  const ctx = useContext(SendToContext);
  if (!ctx) throw new Error('useSendTo must be used inside SendToProvider');
  return ctx;
}

const targetIcons: Record<SendTarget, typeof Inbox> = {
  tasks: CheckSquare,
  calendar: CalendarDays,
  resources: FolderOpen,
  inbox: Inbox,
  projects: FolderKanban,
  areas: Layers,
};

interface PendingAction {
  items: SendableItem[];
  callbacks?: SendBatchCallbacks;
}

export function SendToProvider({
  spaceId,
  canEdit,
  children,
}: {
  spaceId: string;
  canEdit: boolean;
  children: ReactNode;
}) {
  const api = useApi();
  const qc = useQueryClient();

  const [dragging, setDragging] = useState<SendableItem[] | null>(null);
  const dragCallbacksRef = useRef<SendBatchCallbacks | undefined>(undefined);

  const [menuState, setMenuState] = useState<PendingAction | null>(null);
  const [linkPickerState, setLinkPickerState] = useState<
    (PendingAction & { kind: 'project' | 'area' }) | null
  >(null);
  const [inboxConfirmState, setInboxConfirmState] = useState<PendingAction | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [busy, setBusy] = useState(false);

  const startDrag = useCallback(
    (items: SendableItem[], e: DragEvent, callbacks?: SendBatchCallbacks) => {
      if (!canEdit || items.length === 0) {
        e.preventDefault();
        return;
      }
      setDragging(items);
      dragCallbacksRef.current = callbacks;
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(
          'application/x-organizer-items',
          JSON.stringify(items.map((i) => i.id)),
        );
        e.dataTransfer.setData('text/plain', items.map((i) => i.title).join(', '));
        if (items.length > 1 && typeof e.dataTransfer.setDragImage === 'function') {
          const badge = document.createElement('div');
          badge.textContent = `${items.length} items`;
          badge.className =
            'fixed -top-24 left-0 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-on-primary shadow-md';
          document.body.appendChild(badge);
          e.dataTransfer.setDragImage(badge, 16, 16);
          requestAnimationFrame(() => badge.remove());
        }
      } catch {
        // jsdom or restricted DataTransfer
      }
    },
    [canEdit],
  );

  const endDrag = useCallback(() => {
    setDragging(null);
    dragCallbacksRef.current = undefined;
  }, []);

  const sendItems = useCallback(
    (items: SendableItem[], target: SendTarget, callbacks?: SendBatchCallbacks) => {
      if (!canEdit || items.length === 0) return;

      if (target === 'projects' || target === 'areas') {
        setLinkPickerState({
          items,
          callbacks,
          kind: target === 'projects' ? 'project' : 'area',
        });
        return;
      }

      const actionable = items.filter((i) => !isAlreadyInTarget(i, target));
      if (actionable.length === 0) return;

      if (target === 'inbox') {
        if (isInboxConfirmSuppressed()) {
          void executeMoveToInbox(api, qc, spaceId, actionable, callbacks);
        } else {
          setDontAskAgain(false);
          setInboxConfirmState({ items: actionable, callbacks });
        }
        return;
      }

      void executeMoveToHomeTarget(api, qc, spaceId, actionable, target, callbacks);
    },
    [api, canEdit, qc, spaceId],
  );

  const dropOnTarget = useCallback(
    (target: SendTarget) => {
      if (!dragging || dragging.length === 0) return;
      const items = dragging;
      const callbacks = dragCallbacksRef.current;
      setDragging(null);
      dragCallbacksRef.current = undefined;
      sendItems(items, target, callbacks);
    },
    [dragging, sendItems],
  );

  const openSendToMenu = useCallback(
    (items: SendableItem[], callbacks?: SendBatchCallbacks) => {
      if (!canEdit || items.length === 0) return;
      setMenuState({ items, callbacks });
    },
    [canEdit],
  );

  return (
    <SendToContext.Provider
      value={{
        dragging,
        startDrag,
        endDrag,
        dropOnTarget,
        sendItems,
        openSendToMenu,
      }}
    >
      {children}

      {/* Compact "Send to…" target menu (SN-05) */}
      <Modal
        open={menuState !== null}
        onOpenChange={(o) => {
          if (!o) setMenuState(null);
        }}
        title={
          menuState && menuState.items.length > 1
            ? `Send ${menuState.items.length} items to…`
            : 'Send to…'
        }
      >
        <div role="menu" aria-label="Send to" className="flex flex-col gap-1">
          {SEND_TARGET_ORDER.map((target) => {
            const meta = SEND_TARGETS[target];
            const Icon = targetIcons[target];
            return (
              <Button
                key={target}
                variant="ghost"
                size={null}
                type="button"
                role="menuitem"
                className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-normal text-ink hover:bg-plum-soft focus-visible:outline-2 focus-visible:outline-focus-ring"
                onClick={() => {
                  const current = menuState;
                  setMenuState(null);
                  if (current) sendItems(current.items, target, current.callbacks);
                }}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
                <span className="flex-1 font-medium">{meta.label}</span>
                <span className="text-xs text-muted">{meta.dropLabel}</span>
              </Button>
            );
          })}
        </div>
      </Modal>

      {/* Projects / Areas multi-select chips picker (SN-02) */}
      {linkPickerState && (
        <SendToContainerDialog
          spaceId={spaceId}
          kind={linkPickerState.kind}
          count={linkPickerState.items.length}
          pending={busy}
          onClose={() => setLinkPickerState(null)}
          onConfirm={async (containers) => {
            const current = linkPickerState;
            setBusy(true);
            try {
              await executeLinkToContainers(
                api,
                qc,
                spaceId,
                current.items,
                current.kind,
                containers,
                current.callbacks,
              );
              setLinkPickerState(null);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {/* Move back to Inbox confirmation dialog (SN-03) */}
      <ConfirmDialog
        open={inboxConfirmState !== null}
        title="Move back to Inbox"
        description={
          inboxConfirmState && inboxConfirmState.items.length === 1
            ? 'Move 1 item back to the Inbox? It keeps its type; file it again with Ready.'
            : `Move ${inboxConfirmState?.items.length ?? 0} items back to the Inbox? They keep their type; file them again with Ready.`
        }
        confirmLabel="Move to Inbox"
        pending={busy}
        onCancel={() => setInboxConfirmState(null)}
        onConfirm={() => {
          const current = inboxConfirmState;
          if (!current) return;
          if (dontAskAgain) setInboxConfirmSuppressed(true);
          setInboxConfirmState(null);
          void executeMoveToInbox(api, qc, spaceId, current.items, current.callbacks);
        }}
      >
        <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
          <Checkbox checked={dontAskAgain} onChange={(e) => setDontAskAgain(e.target.checked)} />
          <span>Don&apos;t ask again</span>
        </label>
      </ConfirmDialog>
    </SendToContext.Provider>
  );
}

function SendToContainerDialog({
  spaceId,
  kind,
  count,
  pending,
  onClose,
  onConfirm,
}: {
  spaceId: string;
  kind: 'project' | 'area';
  count: number;
  pending: boolean;
  onClose: () => void;
  onConfirm: (containers: { id: string; title: string }[]) => Promise<void>;
}) {
  const projects = useProjectsList(
    spaceId,
    { status: 'active', sort: 'title', order: 'asc' },
    kind === 'project',
  );
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, kind === 'area');
  const [selected, setSelected] = useState<string[]>([]);

  const list = kind === 'project' ? itemsOf(projects.data) : itemsOf(areas.data);
  const loading = kind === 'project' ? projects.isLoading : areas.isLoading;
  const options: PickerOption[] = list.map((c) => ({ id: c.id, title: c.title }));
  const byId = new Map(list.map((c) => [c.id, c]));

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) =>
      on ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id),
    );

  const label = kind === 'project' ? 'Projects' : 'Areas';

  return (
    <Modal
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={
        count > 1
          ? `Link ${count} items to ${kind === 'project' ? 'projects' : 'areas'}`
          : `Link to ${kind === 'project' ? 'a project' : 'an area'}`
      }
    >
      <div className="flex flex-col gap-4">
        <MultiPicker
          label={label}
          options={options}
          selected={selected}
          onToggle={toggle}
          alwaysOpen
          loading={loading}
          placeholder={`Search ${label.toLowerCase()}`}
          empty={kind === 'project' ? 'No active projects' : 'No areas'}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={pending || selected.length === 0}
            onClick={() => {
              const chosen = selected.flatMap((id) => {
                const c = byId.get(id);
                return c ? [{ id: c.id, title: c.title }] : [];
              });
              if (chosen.length > 0) void onConfirm(chosen);
            }}
          >
            Link
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Keyboard shortcut `S` on a list page (SN-05): opens "Send to…" for the active selection or the
 * focused/hovered row. Ignored while typing in inputs/editors/dialogs or for viewers.
 */
export function useSendToShortcut({
  canEdit,
  getItems,
  onBatchFailed,
}: {
  canEdit: boolean;
  getItems: () => SendableItem[];
  onBatchFailed?: (failed: Map<string, string>) => void;
}) {
  const sendTo = useOptionalSendTo();
  const getItemsRef = useRef(getItems);
  const onBatchFailedRef = useRef(onBatchFailed);
  useEffect(() => {
    getItemsRef.current = getItems;
    onBatchFailedRef.current = onBatchFailed;
  });

  useEffect(() => {
    if (!canEdit || !sendTo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() !== 's') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const items = getItemsRef.current();
      if (items.length === 0) return;
      e.preventDefault();
      sendTo.openSendToMenu(items, { onBatchFailed: onBatchFailedRef.current });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canEdit, sendTo]);
}
