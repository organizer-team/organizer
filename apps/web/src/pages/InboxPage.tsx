import type { InboxItem } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import * as Menu from '@radix-ui/react-dropdown-menu';
import {
  Archive,
  ChevronDown,
  FolderCheck,
  FolderInput,
  Inbox,
  Link2,
  ListChecks,
  Plus,
  X,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { documentPath, useCreateDocument } from '../api/documents.ts';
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
  FolderPickerDialog,
  KindIcon,
  LinkToDialog,
  RowMenu,
} from '../components/storage/pickers.tsx';
import { eventPanelUrl, PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button, HeaderAction } from '../components/ui/button.tsx';
import { inboxMeta } from '../lib/inbox-meta.ts';
import { useCanEdit } from '../lib/role.ts';
import { cn } from '../lib/utils.ts';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';
import { Checkbox, TextInput } from '../components/ui/field.tsx';

// Inbox (IN-01…IN-06, plan section 5, step 7): everything new lands here; triage with Link to…
// (links only, the item stays with a chip; PA-02 c4), Link & file (links and moves to the Resources
// root), Move to… and Archive, one row or a selection, with the mouse or the keyboard (J/K, X, L,
// Shift+L, M, E, Enter, Esc); one Undo toast per action. Every row has a visible Move button; "Select"
// in the header turns on selection mode (checkboxes and a bottom action bar; Esc leaves it).

/** Whether a key press belongs to a text field (shortcuts stay off there; checkboxes are fine). */
export function isTyping(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t || !t.tagName) return false;
  if (t.isContentEditable) return true;
  if (t.tagName === 'INPUT') return (t as HTMLInputElement).type !== 'checkbox';
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
}

type Dialog = { kind: 'link' | 'linkFile' | 'move'; items: ItemRef[] } | null;

const whatOf = (items: ItemRef[]) =>
  items.length === 1 ? `“${titleOf(items[0]!.title, items[0]!.type)}”` : `${items.length} items`;

export function InboxPage() {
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
  const items = itemsOf<InboxItem>(list.data);
  const canEdit = useCanEdit(spaceId);
  const actions = useItemActions(spaceId, listKey(spaceId, 'inbox'));
  const navigate = useNavigate();
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Selection mode (H): row checkboxes and the bottom action bar. */
  const [selectMode, setSelectMode] = useState(false);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** The keyboard help (behind the "?" button and the `?` key). */
  const [help, setHelp] = useState(false);
  const counts = useCounts(spaceId);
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

  const open = (item: InboxItem) => {
    // an inbox entry opens nothing yet (the capture UI is PR 12)
    if (item.type === 'inbox') return;
    if (item.type === 'document') {
      void navigate(documentPath(spaceId, item.id), {
        state: { from: { path: base, label: 'Inbox' } },
      });
      return;
    }
    const l = item.type === 'task' ? taskLink(item.id) : eventLink(item.id);
    void navigate(l.to, { state: l.state, replace: l.replace });
  };

  const run = (targets: ItemRef[], action: ItemAction) => {
    if (targets.length === 0) return;
    actions.mutate({ items: targets, action });
    setSelected(new Set());
  };

  /** The rows an action applies to: the selection, else the given (or the cursor's) row. */
  const targetsFor = (row?: InboxItem): ItemRef[] => {
    if (row && !selected.has(row.id)) return [refOf(row)];
    if (selection.length > 0) return selection.map(refOf);
    const at = items.find((i) => i.id === cursor);
    return at ? [refOf(at)] : [];
  };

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

  const keyState = useRef({ items, cursor, canEdit, selection, selectMode });
  useEffect(() => {
    keyState.current = { items, cursor, canEdit, selection, selectMode };
  });
  const handlers = useRef({ open, toggle, targetsFor, run });
  useEffect(() => {
    handlers.current = { open, toggle, targetsFor, run };
  });

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTyping(e.target)) return;
      // keys inside the open task or event sheet (a dialog) belong to it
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
  };

  return (
    <Page width="wide">
      <PageHeader
        title="Inbox"
        subtitle={
          inboxCount === undefined
            ? undefined
            : `${inboxCount} ${inboxCount === 1 ? 'item' : 'items'} waiting to be sorted · newest first`
        }
        actions={
          canEdit && items.length > 0 ? (
            selecting ? (
              <HeaderAction onClick={leaveSelection}>
                <X aria-hidden="true" />
                Cancel selection
              </HeaderAction>
            ) : (
              <HeaderAction onClick={() => setSelectMode(true)}>
                <ListChecks aria-hidden="true" />
                Select
              </HeaderAction>
            )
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
          />
        </div>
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
            <p className="text-muted">Inbox is empty — nice</p>
          </div>
        ) : (
          <ul
            ref={listRef}
            className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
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
                onToggle={(shift) => toggle(item.id, shift)}
                onFocus={() => setCursor(item.id)}
                onLink={() => setDialog({ kind: 'link', items: targetsFor(item) })}
                onLinkFile={() => setDialog({ kind: 'linkFile', items: targetsFor(item) })}
                onMove={() => {
                  const files = targetsFor(item).filter(canFile);
                  if (files.length > 0) setDialog({ kind: 'move', items: files });
                }}
                onArchive={() => run(targetsFor(item), { kind: 'archive' })}
                onDelete={() => run(targetsFor(item), { kind: 'trash' })}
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
              variant="secondary"
              disabled={selection.length === 0}
              onClick={() => setDialog({ kind: 'link', items: selection.map(refOf) })}
            >
              <Link2 aria-hidden="true" />
              Link to…
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0}
              onClick={() => setDialog({ kind: 'linkFile', items: selection.map(refOf) })}
            >
              <FolderCheck aria-hidden="true" />
              Link &amp; file
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!selection.some(canFile)}
              onClick={() =>
                setDialog({ kind: 'move', items: selection.map(refOf).filter(canFile) })
              }
            >
              <FolderInput aria-hidden="true" />
              Move
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={selection.length === 0}
              onClick={() => run(selection.map(refOf), { kind: 'archive' })}
            >
              <Archive aria-hidden="true" />
              Archive
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Leave selection (Esc)"
              onClick={leaveSelection}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )}
      </section>
      <div className="mt-4 flex items-start gap-3">
        <p className="flex-1 text-[13px] text-muted">
          Items you capture or add here stay here. Move them to Resources, or link them to a project
          or area.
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
        open={dialog?.kind === 'link' || dialog?.kind === 'linkFile'}
        file={dialog?.kind === 'linkFile'}
        spaceId={spaceId}
        what={dialog ? whatOf(dialog.items) : ''}
        onClose={() => setDialog(null)}
        onPick={(target) => {
          if (dialog?.kind === 'link' || dialog?.kind === 'linkFile')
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
    </Page>
  );
}

function InboxRow({
  item,
  spaceId,
  base,
  canEdit,
  selecting,
  selected,
  current,
  onToggle,
  onFocus,
  onLink,
  onLinkFile,
  onMove,
  onArchive,
  onDelete,
  meta,
}: {
  item: InboxItem;
  spaceId: string;
  base: string;
  canEdit: boolean;
  selecting: boolean;
  selected: boolean;
  current: boolean;
  onToggle: (shift: boolean) => void;
  onFocus: () => void;
  onLink: () => void;
  onLinkFile: () => void;
  onMove: () => void;
  onArchive: () => void;
  onDelete: () => void;
  /** The meta line ("Task · added 10 min ago by you"). */
  meta: string;
}) {
  const chips = item.links;
  const title = labelOf(item);
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const titleClass =
    'truncate text-[15px] font-medium text-ink focus-visible:outline-2 focus-visible:outline-focus-ring';
  return (
    <li
      data-selected={selected || undefined}
      onFocusCapture={onFocus}
      className={cn(
        'group flex min-h-[60px] items-center gap-3.5 px-4 py-2',
        selected && 'bg-surface',
        current && 'outline-2 -outline-offset-2 outline-focus-ring',
      )}
    >
      {canEdit && selecting && (
        <Checkbox
          aria-label={`Select ${title}`}
          checked={selected}
          onChange={() => undefined}
          onClick={(e: MouseEvent<HTMLInputElement>) => onToggle(e.shiftKey)}
        />
      )}
      <KindIcon kind={item.type} tile />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {item.type === 'inbox' ? (
          // an inbox entry opens nothing yet (PR 12): its label, focusable for the keyboard (J/K)
          <span tabIndex={0} data-open={item.id} data-inbox-entry={item.id} className={titleClass}>
            {title}
          </span>
        ) : (
          <ItemTitleLink
            item={item}
            spaceId={spaceId}
            base={base}
            title={title}
            className={titleClass}
            taskLink={taskLink}
            eventLink={eventLink}
          />
        )}
        <span className="truncate text-[13px] text-muted">{meta}</span>
      </div>
      {chips.length > 0 && (
        <ul aria-label={`Links of ${title}`} className="flex shrink-0 flex-wrap gap-1">
          {chips.map((c) => (
            <li
              key={`${c.kind}:${c.id}`}
              className="max-w-40 truncate rounded-full border border-border bg-surface px-2 text-xs text-muted"
            >
              {c.title}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <>
          {item.type === 'document' && (
            <Button size="sm" variant="secondary" title="Move to… (M)" onClick={onMove}>
              Move to…
            </Button>
          )}
          <RowMenu
            title={title}
            actions={[
              { label: 'Link to…', onSelect: onLink },
              // an inbox entry cannot be filed (it stays in the Inbox)
              ...(item.type === 'inbox' ? [] : [{ label: 'Link & file', onSelect: onLinkFile }]),
              { label: 'Archive', onSelect: onArchive },
              { label: 'Delete', onSelect: onDelete },
            ]}
          />
        </>
      )}
    </li>
  );
}

/** The title of a document, task or event row: a link that opens it (the editor or the sheet). */
function ItemTitleLink({
  item,
  spaceId,
  base,
  title,
  className,
  taskLink,
  eventLink,
}: {
  item: Exclude<InboxItem, { type: 'inbox' }>;
  spaceId: string;
  base: string;
  title: string;
  className: string;
  taskLink: ReturnType<typeof usePanelLink>;
  eventLink: ReturnType<typeof usePanelLink>;
}) {
  const l =
    item.type === 'document'
      ? { to: documentPath(spaceId, item.id), state: { from: { path: base, label: 'Inbox' } } }
      : item.type === 'task'
        ? taskLink(item.id)
        : eventLink(item.id);
  const replace = 'replace' in l ? l.replace : false;
  return (
    <Link
      to={l.to}
      state={l.state}
      replace={replace}
      data-open={item.id}
      {...(item.type === 'task' ? { 'data-task-link': item.id } : {})}
      {...(item.type === 'event' ? { 'data-event-link': item.id } : {})}
      className={cn(className, 'hover:underline')}
    >
      {title}
    </Link>
  );
}

/** What the capture field creates (the "Task ▾" dropdown). */
export type CaptureType = 'task' | 'document' | 'event';

const captureLabels: Record<CaptureType, string> = {
  task: 'Task',
  document: 'Document',
  event: 'Event',
};

/**
 * The Inbox's capture field (Main.dc.html): Enter creates the type chosen in the dropdown on the
 * right (Task adds a task; Document adds a document and opens the editor; Event opens the new event
 * sheet). The prefixes "/doc Title" and "/event" still work. Shift+Enter adds a task and opens it.
 */
export function InboxQuickAdd({
  spaceId,
  onEvent,
}: {
  spaceId: string;
  /** Opens the new event sheet with the typed text as its title (may be empty). */
  onEvent: (title: string) => void;
}) {
  const id = useId();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const createTask = useCreateTask(spaceId);
  const createDoc = useCreateDocument(spaceId);
  const [text, setText] = useState('');
  const [type, setType] = useState<CaptureType>('task');
  const inputRef = useRef<HTMLInputElement>(null);
  const base = `/s/${spaceId}/inbox`;
  const taskLink = usePanelLink(base);

  const submit = (openIt: boolean) => {
    const raw = text.trim();
    if (type === 'event' || /^\/event(\s|$)/i.test(raw)) {
      if (!raw && type !== 'event') return;
      const title = raw.replace(/^\/event(\s|$)/i, '').trim();
      setText('');
      onEvent(title);
      return;
    }
    const prefix = /^\/doc(\s|$)/i.exec(raw);
    const doc = prefix !== null || type === 'document';
    if (!raw && !doc) return;
    const title = prefix ? raw.slice(prefix[0].length).trim() : raw;
    setText('');
    const back = () => setText((t) => (t === '' ? raw : t));
    if (doc) {
      // the dropdown's Document always opens the editor; the prefix only with Shift+Enter
      const openDoc = openIt || type === 'document';
      createDoc.mutate(
        { title, home: 'inbox' },
        {
          onSuccess: (d) => {
            void refreshStorage(qc, spaceId);
            if (openDoc)
              void navigate(documentPath(spaceId, d.id), {
                state: { from: { path: base, label: 'Inbox' }, focusTitle: title === '' },
              });
          },
          onError: back,
        },
      );
      return;
    }
    createTask.mutate(
      { title, home: 'inbox' },
      {
        onSuccess: (t) => {
          void refreshStorage(qc, spaceId);
          if (openIt) {
            const l = taskLink(t.id);
            void navigate(l.to, { state: l.state, replace: l.replace });
          }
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

  const item =
    'cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface';
  return (
    <div className="flex min-h-12 items-center gap-2.5 rounded-xl border border-border-strong bg-surface-raised pr-1.5 pl-[11px] focus-within:outline-2 focus-within:outline-focus-ring">
      <label htmlFor={id} className="sr-only">
        Add to Inbox
      </label>
      <Plus aria-hidden="true" className="size-[18px] shrink-0 text-primary" />
      <TextInput
        variant="bare"
        ref={inputRef}
        id={id}
        value={text}
        placeholder="Capture a task, note or event… (Enter to save)"
        maxLength={TITLE_MAX + 7}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        className="text-[15px]"
      />
      <Menu.Root>
        <Menu.Trigger asChild>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            aria-label={`Type: ${captureLabels[type]}`}
            className="flex min-h-9 shrink-0 items-center gap-0.5 rounded-md px-2 text-[13px] text-muted hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring"
          >
            {captureLabels[type]}
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              inputRef.current?.focus();
            }}
            className="z-50 min-w-36 rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg"
          >
            <Menu.RadioGroup value={type} onValueChange={(v) => setType(v as CaptureType)}>
              {(Object.keys(captureLabels) as CaptureType[]).map((t) => (
                <Menu.RadioItem key={t} value={t} className={item}>
                  {captureLabels[t]}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
