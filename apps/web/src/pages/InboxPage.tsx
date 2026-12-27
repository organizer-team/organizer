import type { InboxItem } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, FolderCheck, FolderInput, Inbox, Link2, ListChecks, Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { documentPath, useCreateDocument } from '../api/documents.ts';
import { listKey } from '../api/keys.ts';
import { itemsOf } from '../api/para.ts';
import {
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
  kindLabels,
  LinkToDialog,
  RowMenu,
} from '../components/storage/pickers.tsx';
import { eventPanelUrl, PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatDate } from '../lib/dates.ts';
import { useCanEdit } from '../lib/role.ts';
import { cn } from '../lib/utils.ts';
import { PageHeader } from './PageHeader.tsx';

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
    <PanelLayout base={base}>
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

  // drop selected ids that left the list (archived elsewhere, live updates)
  const ids = items.map((i) => i.id);
  const shown = new Set(ids);
  const selection = items.filter((i) => selected.has(i.id));
  if ([...selected].some((id) => !shown.has(id)))
    setSelected(new Set([...selected].filter((id) => shown.has(id))));

  const open = (item: InboxItem) => {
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
      else setDialog({ kind: 'move', items: targets });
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
    <>
      <PageHeader
        title="Inbox"
        actions={
          canEdit && items.length > 0 ? (
            selecting ? (
              <Button variant="outline" onClick={leaveSelection}>
                <X aria-hidden="true" />
                Cancel selection
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setSelectMode(true)}>
                <ListChecks aria-hidden="true" />
                Select
              </Button>
            )
          ) : undefined
        }
      />
      {canEdit && (
        <div className="max-w-[864px]">
          <InboxQuickAdd
            spaceId={spaceId}
            onEvent={() => void navigate(eventPanelUrl(base, 'new'), { state: { panel: true } })}
          />
        </div>
      )}

      <section aria-label="Inbox items" className="mt-4 max-w-[864px]">
        {list.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Loading…
          </p>
        ) : list.isError && !list.data ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t load the Inbox.</p>
            <Button variant="outline" onClick={() => void list.refetch()}>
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
                onMove={() => setDialog({ kind: 'move', items: targetsFor(item) })}
                onArchive={() => run(targetsFor(item), { kind: 'archive' })}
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
              <input
                type="checkbox"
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
              variant="outline"
              disabled={selection.length === 0}
              onClick={() => setDialog({ kind: 'link', items: selection.map(refOf) })}
            >
              <Link2 aria-hidden="true" />
              Link to…
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={selection.length === 0}
              onClick={() => setDialog({ kind: 'linkFile', items: selection.map(refOf) })}
            >
              <FolderCheck aria-hidden="true" />
              Link &amp; file
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={selection.length === 0}
              onClick={() => setDialog({ kind: 'move', items: selection.map(refOf) })}
            >
              <FolderInput aria-hidden="true" />
              Move
            </Button>
            <Button
              size="sm"
              variant="outline"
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
      {canEdit && (
        <p className="mt-4 hidden text-[13px] text-muted md:block">
          Keys: J/K next/previous · X select · L link · Shift+L link &amp; file · M move · E archive
          · Enter open · Esc clear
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
    </>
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
}) {
  const chips = item.links;
  const title = titleOf(item.title, item.type);
  const taskLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const l =
    item.type === 'document'
      ? { to: documentPath(spaceId, item.id), state: { from: { path: base, label: 'Inbox' } } }
      : item.type === 'task'
        ? taskLink(item.id)
        : eventLink(item.id);
  const replace = 'replace' in l ? l.replace : false;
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
        <input
          type="checkbox"
          aria-label={`Select ${title}`}
          checked={selected}
          onChange={() => undefined}
          onClick={(e: MouseEvent<HTMLInputElement>) => onToggle(e.shiftKey)}
        />
      )}
      <KindIcon kind={item.type} tile />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Link
          to={l.to}
          state={l.state}
          replace={replace}
          data-open={item.id}
          {...(item.type === 'task' ? { 'data-task-link': item.id } : {})}
          {...(item.type === 'event' ? { 'data-event-link': item.id } : {})}
          className="truncate text-[15px] font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring"
        >
          {title}
        </Link>
        <span className="truncate text-[13px] text-muted">
          {kindLabels[item.type]}
          {item.type === 'task' && item.dueDate ? ` · due ${formatDate(item.dueDate)}` : ''}
        </span>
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
          <div className="hidden gap-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 md:flex">
            <Button
              size="icon"
              variant="ghost"
              aria-label="Link to…"
              title="Link to… (L)"
              onClick={onLink}
            >
              <Link2 aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Link & file"
              title="Link & file (Shift+L)"
              onClick={onLinkFile}
            >
              <FolderCheck aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Archive"
              title="Archive (E)"
              onClick={onArchive}
            >
              <Archive aria-hidden="true" />
            </Button>
          </div>
          <Button size="sm" variant="outline" title="Move to… (M)" onClick={onMove}>
            <FolderInput aria-hidden="true" />
            Move
          </Button>
          <RowMenu
            title={title}
            className="md:hidden"
            actions={[
              { label: 'Link to…', onSelect: onLink },
              { label: 'Link & file', onSelect: onLinkFile },
              { label: 'Move to…', onSelect: onMove },
              { label: 'Archive', onSelect: onArchive },
            ]}
          />
        </>
      )}
    </li>
  );
}

/**
 * The Inbox's add row: Enter adds a task; "/doc Title" adds a document; "/event" opens the new event
 * panel. Shift+Enter adds and opens it.
 */
export function InboxQuickAdd({ spaceId, onEvent }: { spaceId: string; onEvent: () => void }) {
  const id = useId();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const createTask = useCreateTask(spaceId);
  const createDoc = useCreateDocument(spaceId);
  const [text, setText] = useState('');
  const base = `/s/${spaceId}/inbox`;
  const taskLink = usePanelLink(base);

  const submit = (openIt: boolean) => {
    const raw = text.trim();
    if (!raw) return;
    if (/^\/event(\s|$)/i.test(raw)) {
      setText('');
      onEvent();
      return;
    }
    const doc = /^\/doc(\s|$)/i.exec(raw);
    const title = doc ? raw.slice(doc[0].length).trim() : raw;
    setText('');
    const back = () => setText((t) => (t === '' ? raw : t));
    if (doc) {
      createDoc.mutate(
        { title },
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
    createTask.mutate(
      { title },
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

  return (
    <div className="flex min-h-12 items-center gap-2.5 rounded-xl border border-border-strong bg-surface-raised px-3.5 focus-within:outline-2 focus-within:outline-focus-ring">
      <label htmlFor={id} className="sr-only">
        Add to Inbox
      </label>
      <Plus aria-hidden="true" className="size-[18px] shrink-0 text-primary" />
      <input
        id={id}
        value={text}
        placeholder="Add a task (Enter) · /doc Title · /event"
        maxLength={TITLE_MAX + 7}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted"
      />
    </div>
  );
}
