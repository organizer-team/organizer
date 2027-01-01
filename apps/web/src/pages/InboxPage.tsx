import { useOptionalSendTo, useSendToShortcut } from '../components/SendToProvider.tsx';
import { useHighlightItem } from '../lib/highlight.ts';
import type { SendableItem } from '../lib/send-to.ts';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import type { InboxItem, ItemType } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Inbox, ListChecks, Plus, Trash2, X } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { documentPath, useCreateDocument } from '../api/documents.ts';
import { useCaptureEntry, useInboxBatch, type BatchOp } from '../api/inbox.ts';
import { listKey } from '../api/keys.ts';
import { useMe } from '../api/hooks.ts';
import { itemsOf, useCounts, useMembers } from '../api/para.ts';
import { useFormerMembers } from '../api/people.ts';
import {
  canFile,
  labelOf,
  refOf,
  refreshStorage,
  titleOf,
  useInbox,
  useItemActions,
  type ItemAction,
  type ItemRef,
} from '../api/storage.ts';
import { TITLE_MAX, useCreateTask } from '../api/task.ts';
import { LoadMore } from '../components/SortableList.tsx';
import {
  BatchTypeMenu,
  PlacePickerDialog,
  ReadyAllDialog,
  ReadyButton,
  TypeMenu,
} from '../components/inbox/classify.tsx';
import { inboxItemUrl } from '../components/inbox/InboxItemPanel.tsx';
import {
  FolderPickerDialog,
  KindIcon,
  LinkToDialog,
  RowMenu,
} from '../components/storage/pickers.tsx';
import { eventPanelUrl, PanelLayout } from '../components/task/PanelLayout.tsx';
import { Button, HeaderAction, pillClass } from '../components/ui/button.tsx';
import { inboxMeta } from '../lib/inbox-meta.ts';
import { useCanEdit } from '../lib/role.ts';
import { useNarrow } from '../lib/breakpoint.ts';
import { FitChips } from '../components/ui/fit-chips.tsx';
import { rowControl, rowPadX, rowTap, rowTarget } from '../components/ui/row.tsx';
import { cn } from '../lib/utils.ts';
import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { PageHeader } from './PageHeader.tsx';
import { Checkbox, TextInput } from '../components/ui/field.tsx';

// Inbox (IN-01…IN-06, CC-01, CC-03, CC-04; docs/mockups/inbox): everything new lands here as it
// is. Each row has Type ▾ (the type menu; the item stays here) and Ready (a task or an event to
// Tasks or the Calendar at once, a document asks for its place, an entry without a type is
// disabled), both with fixed widths; the row opens the Inbox panel (type tabs). "File all ready · N"
// files every typed item (documents: a dialog). "Select" (or X) turns on selection mode: Ready N,
// Type, Link, Delete for the selection, failures stay selected with their reason, one Undo for the
// rest. The row menu keeps Link to…, Link & file, Move to… and Archive (keys L, Shift+L, M, E).

/** Whether a key press belongs to a text field (shortcuts stay off there; checkboxes are fine). */
export function isTyping(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t || !t.tagName) return false;
  if (t.isContentEditable) return true;
  if (t.tagName === 'INPUT') return (t as HTMLInputElement).type !== 'checkbox';
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
}

type Dialog =
  | { kind: 'link' | 'linkFile' | 'move'; items: ItemRef[] }
  /** The batch Link (CCBatchLink): links each selected item, failures stay selected. */
  | { kind: 'batchLink'; items: ItemRef[] }
  /** Ready ▾ of one document (CCSend). */
  | { kind: 'place'; items: ItemRef[] }
  /** File all ready / Ready N with documents (CCReadyAll). */
  | { kind: 'readyAll'; items: ItemRef[]; untyped: number; fromSelection: boolean }
  | null;

const whatOf = (items: ItemRef[]) =>
  items.length === 1 ? `“${titleOf(items[0]!.title, items[0]!.type)}”` : `${items.length} items`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function InboxPage() {
  useDocumentTitle('Inbox');
  const { spaceId = '' } = useParams();
  const base = `/s/${spaceId}/inbox`;
  return (
    <PanelLayout base={base} home="inbox">
      <InboxContent spaceId={spaceId} base={base} />
    </PanelLayout>
  );
}

function InboxContent({ spaceId, base }: { spaceId: string; base: string }) {
  const list = useInbox(spaceId);
  // `?linked=<id>`: only the items linked to that project or area ("Show all N in Inbox" of the
  // area strip and the project's Inbox group). Filtered here: every page is loaded below.
  const [params, setParams] = useSearchParams();
  const linked = params.get('linked');
  const allItems = itemsOf<InboxItem>(list.data);
  const items = linked ? allItems.filter((i) => i.links.some((l) => l.id === linked)) : allItems;
  // the owner's title: from a loaded item's links, else the one "Show all" passed in its state
  const location = useLocation();
  const stateTitle = (location.state as { linkedTitle?: unknown } | null)?.linkedTitle;
  const linkedTitle = linked
    ? (allItems.flatMap((i) => i.links).find((l) => l.id === linked)?.title ??
      (typeof stateTitle === 'string' ? stateTitle : undefined))
    : undefined;
  const clearLinked = () =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('linked');
        return next;
      },
      { replace: true },
    );
  const canEdit = useCanEdit(spaceId);
  const actions = useItemActions(spaceId, listKey(spaceId, 'inbox'));
  const batch = useInboxBatch(spaceId);
  const navigate = useNavigate();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Selection mode: row checkboxes and the bottom action bar. */
  const [selectMode, setSelectMode] = useState(false);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  /** Why the last action left these items unchanged (shown next to the row, CCBatchResult). */
  const [reasons, setReasons] = useState<Map<string, string>>(new Map());
  const listRef = useRef<HTMLUListElement>(null);
  /** The keyboard help (behind the "?" button and the `?` key). */
  const [help, setHelp] = useState(false);
  const counts = useCounts(spaceId);
  const itemMenu = useItemMenu(spaceId);
  const sendTo = useOptionalSendTo();
  const handleSendFailed = (failed: Map<string, string>) => {
    setReasons((old) => new Map([...old, ...failed]));
    setSelected(new Set(failed.keys()));
    if (failed.size > 0) setSelectMode(true);
  };
  const me = useMe();
  const members = useMembers(spaceId);
  const former = useFormerMembers(spaceId);
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of former.data ?? []) m.set(f.userId, f.name);
    for (const x of members.data ?? []) m.set(x.userId, x.name);
    return m;
  }, [members.data, former.data]);
  const inboxCount = counts.data?.inbox;

  // drop selected ids that left the list (archived elsewhere, live updates)
  const ids = items.map((i) => i.id);
  const shown = new Set(ids);
  const selection = items.filter((i) => selected.has(i.id));
  if ([...selected].some((id) => !shown.has(id)))
    setSelected(new Set([...selected].filter((id) => shown.has(id))));

  // the list loads every page as before; "File all ready · N" counts with `counts.inboxReady`
  // (no need to wait for the pages) and files the whole Inbox once every page is loaded
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  /** Rows whose own action is running (their Type and Ready wait). */
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const typed = items.filter((i) => i.type !== 'inbox');
  const untyped = items.length - typed.length;
  /** "File all ready · N": the server's count (every page), the loaded rows until it arrives. */
  // filtered (`?linked=`): only the visible items count and are filed (every page is loaded first)
  const readyCount = linked ? typed.length : (counts.data?.inboxReady ?? typed.length);
  /** File all ready: the remaining pages first, then every typed item of the whole Inbox. */
  const fileAllReady = async () => {
    let result = list;
    while (result.hasNextPage) {
      const next = await result.fetchNextPage();
      if (next.isError) return;
      result = next as typeof list;
    }
    const all = itemsOf<InboxItem>(result.data);
    fileReady(
      (linked ? all.filter((i) => i.links.some((l) => l.id === linked)) : all).map(refOf),
      false,
    );
  };

  const open = (item: InboxItem) => {
    if (item.type === 'document') {
      void navigate(documentPath(spaceId, item.id), {
        state: { from: { path: base, label: 'Inbox' } },
      });
      return;
    }
    void navigate(inboxItemUrl(base, item.id), { state: { panel: true } });
  };

  const run = (targets: ItemRef[], action: ItemAction) => {
    if (targets.length === 0) return;
    actions.mutate({ items: targets, action });
    setSelected(new Set());
  };

  /**
   * Ready, Type, Link, Delete (one row or the selection): failures keep their reason and, from the
   * selection, stay selected; when none failed the selection ends.
   */
  const classify = (targets: ItemRef[], action: BatchOp, fromSelection: boolean) => {
    if (targets.length === 0) return;
    const ids = targets.map((t) => t.id);
    // per-call mutate callbacks run only for the latest call: overlapping row actions use the promise
    setReasons((old) => new Map([...old].filter(([id]) => !ids.includes(id))));
    setBusy((old) => new Set([...old, ...ids]));
    batch
      .mutateAsync({ items: targets, action })
      .then(({ failed }) => {
        setReasons((old) => new Map([...old, ...failed]));
        if (!fromSelection) return;
        setSelected(new Set(failed.keys()));
        if (failed.size === 0) setSelectMode(false);
      })
      // the hook's onError rolls back and shows the toast
      .catch(() => undefined)
      .finally(() => setBusy((old) => new Set([...old].filter((id) => !ids.includes(id)))));
  };

  /** Ready of these items: documents ask for their place first (CCReadyAll). */
  const fileReady = (targets: ItemRef[], fromSelection: boolean) => {
    const withType = targets.filter((t) => t.type !== 'inbox');
    if (withType.length === 0) return;
    if (withType.some((t) => t.type === 'document'))
      setDialog({
        kind: 'readyAll',
        items: withType,
        untyped: targets.length - withType.length,
        fromSelection,
      });
    else classify(fromSelection ? targets : withType, { op: 'ready' }, fromSelection);
  };

  /** The rows an action applies to: the selection, else the given (or the cursor's) row. */
  const targetsFor = (row?: InboxItem): ItemRef[] => {
    if (row && !selected.has(row.id)) return [refOf(row)];
    if (selection.length > 0) return selection.map(refOf);
    const at = items.find((i) => i.id === cursor);
    return at ? [refOf(at)] : [];
  };
  const sendableOf = (item: InboxItem): SendableItem => ({
    ...refOf(item),
    date:
      item.type === 'task'
        ? item.dueDate
        : item.type === 'event'
          ? (item.startDate ?? item.startLocal?.slice(0, 10) ?? null)
          : null,
  });
  const sendTargetsFor = (row?: InboxItem): SendableItem[] => {
    if (row && !selected.has(row.id)) return [sendableOf(row)];
    if (selection.length > 0) return selection.map(sendableOf);
    const at = items.find((i) => i.id === cursor);
    return at ? [sendableOf(at)] : [];
  };
  useSendToShortcut({
    canEdit,
    getItems: () => {
      if (selection.length > 0) return selection.map(sendableOf);
      const focused = items.find((i) => i.id === cursor);
      return focused ? [sendableOf(focused)] : [];
    },
    onBatchFailed: handleSendFailed,
  });

  const toggle = (id: string, shift: boolean) => {
    setSelected((old) => {
      const next = new Set(old);
      if (shift && anchor && shown.has(anchor)) {
        const a = ids.indexOf(anchor);
        const b = ids.indexOf(id);
        const [from, to] = a < b ? [a, b] : [b, a];
        const on = !old.has(id);
        for (const x of ids.slice(from, to + 1)) {
          if (on) next.add(x);
          else next.delete(x);
        }
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setAnchor(id);
    setCursor(id);
  };

  // written in a layout effect (before paint), so a key pressed as soon as a state is on screen
  // (the edit controls after the role loaded, the focused row) acts on that state
  const keyState = useRef({ items, cursor, canEdit, selection, selectMode });
  useLayoutEffect(() => {
    keyState.current = { items, cursor, canEdit, selection, selectMode };
  });
  const handlers = useRef({ open, toggle, targetsFor, run });
  useLayoutEffect(() => {
    handlers.current = { open, toggle, targetsFor, run };
  });

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTyping(e.target)) return;
      // keys inside the open panel (a dialog) or a menu belong to it
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      const { items: rows, cursor: at, canEdit: edit } = keyState.current;
      const h = handlers.current;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === '?') {
        e.preventDefault();
        setHelp((v) => !v);
        return;
      }
      const index = rows.findIndex((r) => r.id === at);
      const focusRow = (id: string) => {
        setCursor(id);
        window.setTimeout(() => {
          listRef.current?.querySelector<HTMLElement>(`[data-open="${id}"]`)?.focus();
        }, 0);
      };
      if (k === 'j' || k === 'k') {
        if (rows.length === 0) return;
        e.preventDefault();
        const next =
          index < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, index + (k === 'j' ? 1 : -1)));
        focusRow(rows[next]!.id);
        return;
      }
      if (k === 'Escape') {
        if (keyState.current.selection.length === 0 && !keyState.current.selectMode) return;
        e.preventDefault();
        setSelected(new Set());
        setSelectMode(false);
        return;
      }
      const row = rows[index];
      if (k === 'Enter') {
        // Enter on a focused link or button does its own thing
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'A' || t.tagName === 'BUTTON')) return;
        if (!row) return;
        e.preventDefault();
        h.open(row);
        return;
      }
      if (k === 'x') {
        if (!row || !edit) return;
        e.preventDefault();
        setSelectMode(true);
        h.toggle(row.id, false);
        return;
      }
      if (!edit || (k !== 'l' && k !== 'm' && k !== 'e')) return;
      const targets = h.targetsFor();
      if (targets.length === 0) return;
      e.preventDefault();
      if (k === 'e') h.run(targets, { kind: 'archive' });
      else if (k === 'l') setDialog({ kind: e.shiftKey ? 'linkFile' : 'link', items: targets });
      else {
        // only documents go into folders (tasks and events live in Tasks and Calendar)
        const files = targets.filter(canFile);
        if (files.length > 0) setDialog({ kind: 'move', items: files });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // a bulk action that emptied the list ends selection mode (new items do not bring it back)
  // (adjusted during render, not in an effect)
  if (items.length === 0 && selectMode) setSelectMode(false);

  const allSelected = items.length > 0 && selection.length === items.length;
  const selecting = canEdit && items.length > 0 && (selectMode || selection.length > 0);
  const leaveSelection = () => {
    setSelected(new Set());
    setSelectMode(false);
    setReasons(new Map());
  };
  const selectedTyped = selection.filter((i) => i.type !== 'inbox');

  const subtitle =
    inboxCount === undefined
      ? undefined
      : [
          plural(inboxCount, 'item', 'items'),
          ...(items.length > 0 ? [`${typed.length} ready`] : []),
          ...(untyped > 0 ? [`${untyped} without a type`] : []),
          'newest first',
        ].join(' · ');

  return (
    <Page width="wide">
      <PageHeader
        title="Inbox"
        subtitle={subtitle}
        actions={
          canEdit && items.length > 0 ? (
            <>
              <HeaderAction
                title="Files every item that has a type; asks where documents go"
                disabled={readyCount === 0 || batch.isPending}
                onClick={() => void fileAllReady()}
              >
                File all ready · {readyCount}
              </HeaderAction>
              {selecting ? (
                <HeaderAction onClick={leaveSelection}>
                  <X aria-hidden="true" />
                  Cancel selection
                </HeaderAction>
              ) : (
                <HeaderAction onClick={() => setSelectMode(true)}>
                  <ListChecks aria-hidden="true" />
                  Select
                </HeaderAction>
              )}
            </>
          ) : undefined
        }
      />
      {canEdit && (
        <div>
          <InboxQuickAdd
            spaceId={spaceId}
            onEvent={(title) =>
              void navigate(eventPanelUrl(base, 'new'), { state: { panel: true, title } })
            }
            onOpen={(id) => void navigate(inboxItemUrl(base, id), { state: { panel: true } })}
          />
        </div>
      )}

      {linked && (
        <ul aria-label="Active filters" className="mt-4 flex flex-wrap gap-1.5">
          <li>
            <Button
              variant={null}
              size={null}
              type="button"
              aria-label={`Remove filter: Linked to ${linkedTitle ?? 'a project or area'}`}
              className={pillClass(true)}
              onClick={clearLinked}
            >
              Linked to {linkedTitle ?? 'a project or area'}
              <X aria-hidden="true" className="size-3.5" />
            </Button>
          </li>
        </ul>
      )}
      <section aria-label="Inbox items" className="mt-4">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the Inbox.</p>
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="mt-6 flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
            <Inbox aria-hidden="true" className="size-8 text-accent" />
            <p className="text-muted">
              {linked ? 'Nothing linked to it in the Inbox' : 'Inbox is empty — nice'}
            </p>
          </div>
        ) : (
          <ul
            ref={listRef}
            className="flex flex-col divide-y @container/list divide-border rounded-xl border border-border-card bg-surface-raised"
          >
            {items.map((item) => (
              <InboxRow
                key={item.id}
                item={item}
                spaceId={spaceId}
                base={base}
                canEdit={canEdit}
                selecting={selecting}
                selected={selected.has(item.id)}
                current={cursor === item.id}
                busy={busy.has(item.id)}
                note={
                  reasons.get(item.id) ??
                  (selecting && selected.has(item.id) && item.type === 'inbox'
                    ? 'Choose a type first'
                    : undefined)
                }
                onToggle={(shift) => toggle(item.id, shift)}
                onFocus={() => setCursor(item.id)}
                onType={(kind) => classify([refOf(item)], { op: 'type', kind }, false)}
                onReady={() => classify([refOf(item)], { op: 'ready' }, false)}
                onChoosePlace={() => setDialog({ kind: 'place', items: [refOf(item)] })}
                onLink={() => setDialog({ kind: 'link', items: targetsFor(item) })}
                onSendTo={() =>
                  sendTo?.openSendToMenu(sendTargetsFor(item), {
                    onBatchFailed: handleSendFailed,
                  })
                }
                onDragStart={(e) =>
                  sendTo?.startDrag(sendTargetsFor(item), e, {
                    onBatchFailed: handleSendFailed,
                  })
                }
                onDragEnd={() => sendTo?.endDrag()}
                onLinkFile={() => setDialog({ kind: 'linkFile', items: targetsFor(item) })}
                onMove={() => {
                  const files = targetsFor(item).filter(canFile);
                  if (files.length > 0) setDialog({ kind: 'move', items: files });
                }}
                onArchive={() => run(targetsFor(item), { kind: 'archive' })}
                onDelete={() => run(targetsFor(item), { kind: 'trash' })}
                onEscalate={(to) =>
                  itemMenu.escalate(
                    {
                      ...refOf(item),
                      ...('firstLine' in item && typeof item.firstLine === 'string'
                        ? { firstLine: item.firstLine }
                        : {}),
                    },
                    to,
                  )
                }
                meta={inboxMeta(item, { meId: me.data?.id, names })}
              />
            ))}
          </ul>
        )}
        <LoadMore
          hasMore={list.hasNextPage}
          loading={list.isFetchingNextPage}
          onLoad={() => void list.fetchNextPage()}
        />
        {selecting && (
          <div
            role="toolbar"
            aria-label="Selection"
            className="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-[14px] border border-border-strong bg-surface-raised px-3 py-2 text-sm shadow-[0_12px_32px_color-mix(in_srgb,var(--ink)_16%,transparent)]"
          >
            <label className="flex min-h-9 items-center gap-2 px-1">
              <Checkbox
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = selection.length > 0 && !allSelected;
                }}
                onChange={() => setSelected(allSelected ? new Set() : new Set(ids))}
              />
              Select all
            </label>
            <span aria-live="polite" className="mr-auto text-muted">
              {selection.length} selected
            </span>
            <Button
              size="sm"
              disabled={selectedTyped.length === 0 || batch.isPending}
              title="Files the items that have a type in their home"
              onClick={() => fileReady(selection.map(refOf), true)}
            >
              Ready {selectedTyped.length}
            </Button>
            <BatchTypeMenu
              types={selection.map((i) => i.type)}
              disabled={selection.length === 0 || batch.isPending}
              onPick={(kind) => classify(selection.map(refOf), { op: 'type', kind }, true)}
              trigger={
                <Button size="sm" variant="secondary" disabled={selection.length === 0}>
                  Type
                </Button>
              }
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0}
              onClick={() =>
                sendTo?.openSendToMenu(selection.map(sendableOf), {
                  onBatchFailed: handleSendFailed,
                })
              }
            >
              Send to…
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0}
              onClick={() => setDialog({ kind: 'batchLink', items: selection.map(refOf) })}
            >
              Link
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0 || batch.isPending}
              onClick={() => classify(selection.map(refOf), { op: 'delete' }, true)}
            >
              <Trash2 aria-hidden="true" />
              Delete
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Clear selection (Esc)"
              onClick={leaveSelection}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )}
      </section>
      <div className="mt-4 flex items-start gap-3">
        <p className="flex-1 text-[13px] text-muted">
          Capture first, decide later. Pick a Type and fill in its fields here, then press Ready: a
          task goes to Tasks and an event to the Calendar at once; a document asks for its place in
          Resources.
        </p>
        {canEdit && (
          <Button
            size="icon"
            variant="ghost"
            aria-label="Keyboard shortcuts"
            aria-expanded={help}
            aria-controls="inbox-keys"
            title="Keyboard shortcuts (?)"
            className="hidden size-7 text-[13px] md:inline-flex"
            onClick={() => setHelp((v) => !v)}
          >
            ?
          </Button>
        )}
      </div>
      {canEdit && help && (
        <p id="inbox-keys" className="mt-2 hidden text-[13px] text-muted md:block">
          Keys: J/K next/previous · X select · L link · Shift+L link &amp; file · M move · E archive
          · Enter open · Esc clear · ? this help
        </p>
      )}

      <LinkToDialog
        open={
          dialog?.kind === 'link' || dialog?.kind === 'linkFile' || dialog?.kind === 'batchLink'
        }
        file={dialog?.kind === 'linkFile'}
        spaceId={spaceId}
        what={dialog ? whatOf(dialog.items) : ''}
        onClose={() => setDialog(null)}
        onPick={(target) => {
          if (dialog?.kind === 'batchLink') classify(dialog.items, { op: 'link', target }, true);
          else if (dialog?.kind === 'link' || dialog?.kind === 'linkFile')
            run(dialog.items, { kind: dialog.kind, target });
        }}
      />
      <FolderPickerDialog
        open={dialog?.kind === 'move'}
        spaceId={spaceId}
        what={dialog ? whatOf(dialog.items) : ''}
        onClose={() => setDialog(null)}
        onPick={(folderId, folderTitle) => {
          if (dialog) run(dialog.items, { kind: 'move', folderId, folderTitle });
        }}
      />
      <PlacePickerDialog
        open={dialog?.kind === 'place'}
        spaceId={spaceId}
        title={`Ready · where does ${dialog ? whatOf(dialog.items) : ''} go?`}
        onClose={() => setDialog(null)}
        onPick={(folderId) => {
          if (dialog?.kind !== 'place') return;
          const doc = dialog.items[0]!;
          classify([doc], { op: 'ready', folders: { [doc.id]: folderId } }, false);
        }}
      />
      {itemMenu.dialog}
      {dialog?.kind === 'readyAll' && (
        <ReadyAllDialog
          open
          spaceId={spaceId}
          items={dialog.items}
          untyped={dialog.untyped}
          onClose={() => setDialog(null)}
          onFile={(folders) => {
            const d = dialog;
            setDialog(null);
            const targets = d.fromSelection ? selection.map(refOf) : d.items;
            classify(targets, { op: 'ready', folders }, d.fromSelection);
          }}
        />
      )}
    </Page>
  );
}

function InboxRow({
  item,
  spaceId,
  base,
  canEdit,
  selecting,
  busy = false,
  selected,
  current,
  note,
  onToggle,
  onFocus,
  onType,
  onReady,
  onChoosePlace,
  onLink,
  onSendTo,
  onDragStart,
  onDragEnd,
  onLinkFile,
  onMove,
  onArchive,
  onDelete,
  onEscalate,
  meta,
}: {
  item: InboxItem;
  spaceId: string;
  base: string;
  canEdit: boolean;
  selecting: boolean;
  /** Its own action is running: Type and Ready are disabled. */
  busy?: boolean;
  selected: boolean;
  current: boolean;
  /** Why the last action left it unchanged, or a hint ("Choose a type first"). */
  note?: string;
  onToggle: (shift: boolean) => void;
  onFocus: () => void;
  onType: (kind: ItemType) => void;
  onReady: () => void;
  onChoosePlace: () => void;
  onLink: () => void;
  onSendTo?: () => void;
  onDragStart?: (e: React.DragEvent<HTMLLIElement>) => void;
  onDragEnd?: () => void;
  onLinkFile: () => void;
  onMove: () => void;
  onArchive: () => void;
  onDelete: () => void;
  /** Create project / area from this… (CC-08). */
  onEscalate: (to: 'project' | 'area') => void;
  /** The meta line ("Task · added 10 min ago by you"). */
  meta: string;
}) {
  const chips = item.links;
  const title = labelOf(item);
  // One line while the list is at least 40 rem wide (2026-12-29): padding 32 + icon 32 + title
  // 16 rem + "+N" ~38 + Type 88 + Ready 96 (+ 14 between) + ⋯ 32 + 4 gaps of 12 = 636 px ≤ 40 rem;
  // link chips take only what is left: whole chips, then "+N". Narrower: two lines (CSS container
  // query `list`). A note ("Choose a type first") sits under the meta in both layouts.
  const titleClass = cn(
    'text-[15px] font-medium text-ink hover:underline',
    'line-clamp-2 break-words @min-[40rem]/list:line-clamp-1 @min-[40rem]/list:break-all',
    // whole-row tap: the title link covers the row; in selection mode a tap toggles instead
    selecting ? 'focus-visible:outline-2 focus-visible:outline-focus-ring' : rowTarget,
  );
  const to =
    item.type === 'document'
      ? { to: documentPath(spaceId, item.id), state: { from: { path: base, label: 'Inbox' } } }
      : { to: inboxItemUrl(base, item.id), state: { panel: true } };
  // one line: as many whole chips as fit after the title, then "+N" (FitChips)
  const chipList = chips.length > 0 && (
    <FitChips
      label={`Links of ${title}`}
      className="mt-1 [grid-area:chips] @min-[40rem]/list:mt-0"
      listClassName="flex-wrap @min-[40rem]/list:flex-nowrap @min-[40rem]/list:[contain:inline-size]"
      moreClassName={chipClass}
      chips={chips.map((c) => ({
        key: `${c.kind}:${c.id}`,
        text: c.title,
        node: <span className={cn(chipClass, 'max-w-40 truncate')}>{c.title}</span>,
      }))}
    />
  );
  const noteText = note && <span className="text-xs text-danger">{note}</span>;
  const controls = canEdit && !selecting;
  const lineTwoButton = '@max-[40rem]/list:h-11 @max-[40rem]/list:w-full';
  const typeMenu = (
    <TypeMenu
      type={item.type}
      title={title}
      disabled={busy}
      onPick={onType}
      className={cn(rowControl, lineTwoButton)}
    />
  );
  const ready = (
    <ReadyButton
      disabled={busy}
      type={item.type}
      title={title}
      onReady={onReady}
      onChoosePlace={onChoosePlace}
      className={cn(rowControl, lineTwoButton)}
    />
  );
  const menu = (
    <RowMenu
      title={title}
      className={rowControl}
      actions={[
        // P13ChangeType order: Link to…, (Type ▾ is the row's button), Create project / area,
        // then the rest, Delete last
        ...(onSendTo ? [{ label: 'Send to…', onSelect: onSendTo }] : []),
        { label: 'Link to…', onSelect: onLink },
        { label: 'Create project from this…', onSelect: () => onEscalate('project') },
        { label: 'Create area from this…', onSelect: () => onEscalate('area') },
        // an inbox entry cannot be filed (it stays in the Inbox)
        ...(item.type === 'inbox' ? [] : [{ label: 'Link & file', onSelect: onLinkFile }]),
        ...(item.type === 'document' ? [{ label: 'Move to…', onSelect: onMove }] : []),
        { label: 'Archive', onSelect: onArchive },
        { label: 'Delete', onSelect: onDelete },
      ]}
    />
  );
  const { active: highlighted, bindRef: highlightRef } = useHighlightItem(item.id);
  return (
    // selection mode: a tap on the row toggles it (the checkbox and X are the keyboard ways)
    <li
      ref={highlightRef}
      draggable={canEdit}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      data-selected={selected || undefined}
      data-highlighted={highlighted || undefined}
      data-row={item.id}
      onFocusCapture={onFocus}
      onClick={
        selecting && canEdit
          ? (e) => {
              if ((e.target as Element).closest('input, button, [role="menu"], [role="dialog"]'))
                return;
              e.preventDefault();
              onToggle(e.shiftKey);
            }
          : undefined
      }
      className={cn(
        'group py-2',
        rowPadX,
        rowTap,
        // two lines: icon, title and ⋯; under the title the chips, a note, Type and Ready
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 [grid-template-areas:'lead_main_menu'_'._chips_chips'_'._ctrl_ctrl']",
        // one line: the title keeps 16 rem (up to its own width); the chips after it take what is
        // left, whole chips only, then "+N"
        "@min-[40rem]/list:min-h-16 @min-[40rem]/list:grid-cols-[auto_minmax(16rem,max-content)_1fr_auto_auto] @min-[40rem]/list:items-center @min-[40rem]/list:[grid-template-areas:'lead_main_chips_ctrl_menu']",
        selecting && canEdit && 'cursor-pointer',
        selected && 'bg-surface',
        highlighted && 'bg-plum-soft transition-colors',
        current && 'outline-2 -outline-offset-2 outline-focus-ring',
      )}
    >
      <div data-part="lead" className="flex items-center gap-3 [grid-area:lead]">
        {canEdit && selecting && (
          <Checkbox
            aria-label={`Select ${title}`}
            checked={selected}
            onChange={() => undefined}
            onClick={(e: MouseEvent<HTMLInputElement>) => onToggle(e.shiftKey)}
            className={rowControl}
          />
        )}
        <KindIcon kind={item.type} tile />
      </div>
      <div data-part="main" className="flex min-w-0 flex-col gap-0.5 [grid-area:main]">
        <Link
          to={to.to}
          state={to.state}
          data-open={item.id}
          {...(item.type === 'task' ? { 'data-task-link': item.id } : {})}
          {...(item.type === 'event' ? { 'data-event-link': item.id } : {})}
          {...(item.type === 'inbox' ? { 'data-inbox-entry': item.id } : {})}
          // selection mode: the row's click toggles it instead of opening
          onClick={selecting && canEdit ? (e) => e.preventDefault() : undefined}
          className={titleClass}
        >
          {title}
        </Link>
        <span className="truncate text-[13px] text-muted">{meta}</span>
        {noteText}
      </div>
      {chipList}
      {controls && (
        // two lines: Type and Ready under the title, two equal halves, 44 px tall
        <div
          data-line="2"
          className="mt-2 grid grid-cols-2 gap-2 [grid-area:ctrl] @min-[40rem]/list:mt-0 @min-[40rem]/list:flex @min-[40rem]/list:gap-3.5"
        >
          {typeMenu}
          {ready}
        </div>
      )}
      {controls && <div className="[grid-area:menu]">{menu}</div>}
    </li>
  );
}

const chipClass = 'rounded-full border border-border bg-surface px-2 text-xs text-muted';

/**
 * The Inbox's capture field (CCInbox): Enter saves a neutral inbox entry as typed (choose its type
 * later). The prefixes "/task Title" and "/doc Title" create a typed item that stays in the Inbox,
 * "/event" opens the new event sheet. Shift+Enter also opens what it saved.
 */
export function InboxQuickAdd({
  spaceId,
  onEvent,
  onOpen,
}: {
  spaceId: string;
  /** Opens the new event sheet with the typed text as its title (may be empty). */
  onEvent: (title: string) => void;
  /** Opens a saved entry or task in the Inbox panel (Shift+Enter). */
  onOpen?: (id: string) => void;
}) {
  const id = useId();
  const hintId = useId();
  const narrow = useNarrow();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const createTask = useCreateTask(spaceId);
  const createDoc = useCreateDocument(spaceId);
  const capture = useCaptureEntry(spaceId);
  const [text, setText] = useState('');
  const base = `/s/${spaceId}/inbox`;

  const submit = (openIt: boolean) => {
    const raw = text.trim();
    if (/^\/event(\s|$)/i.test(raw)) {
      const title = raw.replace(/^\/event(\s|$)/i, '').trim();
      setText('');
      onEvent(title);
      return;
    }
    const doc = /^\/doc(\s|$)/i.exec(raw);
    const task = /^\/task(\s|$)/i.exec(raw);
    if (!raw) return;
    const back = () => setText((t) => (t === '' ? raw : t));
    setText('');
    if (doc) {
      const title = raw.slice(doc[0].length).trim();
      createDoc.mutate(
        { title, home: 'inbox' },
        {
          onSuccess: (d) => {
            void refreshStorage(qc, spaceId);
            if (openIt)
              void navigate(documentPath(spaceId, d.id), {
                state: { from: { path: base, label: 'Inbox' }, focusTitle: title === '' },
              });
          },
          onError: back,
        },
      );
      return;
    }
    if (task) {
      const title = raw.slice(task[0].length).trim();
      if (!title) {
        back();
        return;
      }
      createTask.mutate(
        { title, home: 'inbox' },
        {
          onSuccess: (t) => {
            void refreshStorage(qc, spaceId);
            if (openIt) onOpen?.(t.id);
          },
          onError: back,
        },
      );
      return;
    }
    // a long line keeps its first 200 characters as the title and the whole line as the text
    const cut = Array.from(raw);
    capture.mutate(
      cut.length > TITLE_MAX
        ? { title: cut.slice(0, TITLE_MAX).join(''), text: raw }
        : { title: raw },
      {
        onSuccess: (e) => {
          if (openIt) onOpen?.(e.id);
        },
        onError: back,
      },
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    submit(e.shiftKey);
  };

  const hint = (
    <span
      id={hintId}
      data-hint-place={narrow ? 'below' : 'row'}
      className={cn('text-xs text-muted', narrow ? 'mt-1 block px-3' : 'shrink-0')}
    >
      /task · /event · /doc
    </span>
  );
  return (
    <div>
      <div className="flex min-h-12 items-center gap-2.5 rounded-xl border border-border-strong bg-surface-raised pr-3.5 pl-[11px] focus-within:outline-2 focus-within:outline-focus-ring">
        <label htmlFor={id} className="sr-only">
          Capture
        </label>
        <Plus aria-hidden="true" className="size-[18px] shrink-0 text-primary" />
        <TextInput
          variant="bare"
          id={id}
          value={text}
          placeholder={narrow ? 'Capture anything…' : 'Capture anything… Enter saves it as it is'}
          aria-describedby={hintId}
          maxLength={TITLE_MAX + 7}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          className="min-w-0 text-[15px] text-ellipsis"
        />
        {!narrow && hint}
      </div>
      {/* narrow: the prefixes as a short line under the field, never over the placeholder */}
      {narrow && hint}
    </div>
  );
}
