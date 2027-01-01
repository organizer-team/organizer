import { ActionMenu, ActionMenuItem } from '../ui/menus.tsx';
import { ItemHistory } from '../item/ItemHistory.tsx';
import { useItemMenu } from '../item/ItemMenu.tsx';
import { DocumentMeta, ItemLinksResponse, type InboxItem, type ItemType } from '@organizer/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { useApi } from '../../api/context.tsx';
import { documentPath } from '../../api/documents.ts';
import {
  useChangeKind,
  useInboxBatch,
  useInboxEntry,
  useUpdateInboxEntry,
} from '../../api/inbox.ts';
import { entityKey } from '../../api/keys.ts';
import { itemsOf } from '../../api/para.ts';
import {
  itemLinksKey,
  labelOf,
  refOf,
  refreshStorage,
  useInbox,
  type ItemRef,
} from '../../api/storage.ts';
import { useToggleItemLink } from '../../api/task.ts';
import { useCanEdit } from '../../lib/role.ts';
import { useDocumentTitle } from '../../lib/document-title.ts';
import { showToast } from '../../lib/toast.ts';
import { cn } from '../../lib/utils.ts';
import { EventPanel } from '../event/EventPanel.tsx';
import { LinkToDialog } from '../storage/pickers.tsx';
import { TaskPanel } from '../task/TaskPanel.tsx';
import { Button } from '../ui/button.tsx';
import { TextArea, TitleArea } from '../ui/field.tsx';
import { Sheet } from '../ui/sheet.tsx';
import { PlacePickerDialog, READY_UNTYPED, readyHint, TEXT_MAX, textLength } from './classify.tsx';

// The Inbox panel (CCEntryPanel; capture-classify PR 12): an Inbox item opened over the Inbox, its
// Type as tabs at the top (choosing a tab is the type change), the kind's fields (an inbox entry:
// Title, plain Text, Linked to; a task or an event: their own panels; a document: its title and the
// editor), Ready in the footer. The kind comes from the Inbox list, so a type change made elsewhere
// (`entity.kind_changed` refetches it) switches the tab in place.

export const TYPE_TABS: { kind: ItemType; label: string }[] = [
  { kind: 'inbox', label: 'Inbox entry' },
  { kind: 'task', label: 'Task' },
  { kind: 'event', label: 'Event' },
  { kind: 'document', label: 'Document' },
];

/** The panel URL of an Inbox item (`/s/:spaceId/inbox/items/:id`). */
export const inboxItemUrl = (base: string, id: string) => `${base}/items/${id}`;

/** The type tabs (role tablist; arrows move, Enter or a click changes the type). */
export function TypeTabs({
  value,
  disabled,
  onChange,
}: {
  value: ItemType;
  disabled?: boolean;
  onChange: (kind: ItemType) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = (i + (e.key === 'ArrowRight' ? 1 : TYPE_TABS.length - 1)) % TYPE_TABS.length;
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Type" className="flex gap-0.5 border-b border-border px-5 pt-2">
      {TYPE_TABS.map((t, i) => {
        const on = t.kind === value;
        return (
          // eslint-disable-next-line no-restricted-syntax -- raw button: a tab
          <button
            key={t.kind}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled && !on}
            onKeyDown={(e) => onKey(e, i)}
            onClick={() => !on && onChange(t.kind)}
            className={cn(
              '-mb-px min-h-10 border-b-2 px-3 text-sm focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-60',
              on
                ? 'border-primary font-semibold text-ink'
                : 'border-transparent text-muted hover:text-ink',
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** The footer: Ready (a task or an event at once, a document with the place picker), or the hint. */
export function ReadyFooter({
  item,
  canEdit,
  onReady,
  onChoosePlace,
}: {
  item: Pick<ItemRef, 'type'>;
  canEdit: boolean;
  onReady: () => void;
  onChoosePlace: () => void;
}) {
  const hintId = useId();
  if (!canEdit) return null;
  const neutral = item.type === 'inbox';
  return (
    <div className="flex items-center justify-end gap-3 border-t border-border px-5 py-3">
      {neutral && (
        <span id={hintId} className="mr-auto min-w-0 text-[13px] text-muted">
          Choose a type first
        </span>
      )}
      <Button
        variant={neutral ? null : 'primary'}
        disabled={neutral}
        aria-describedby={neutral ? hintId : undefined}
        data-untyped={neutral || undefined}
        title={readyHint(item.type)}
        aria-haspopup={item.type === 'document' ? 'dialog' : undefined}
        onClick={item.type === 'document' ? onChoosePlace : onReady}
        className={cn('w-[96px] shrink-0', neutral && READY_UNTYPED)}
      >
        {neutral || item.type === 'document' ? 'Ready ▾' : 'Ready'}
      </Button>
    </div>
  );
}

interface PanelContext {
  base: string;
}

/** The `items/:itemId` route under the Inbox. */
export function InboxItemPanelRoute() {
  const { spaceId = '', itemId = '' } = useParams();
  const { base } = useOutletContext<PanelContext>();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as { panel?: boolean } | null) ?? null;
  const closed = useRef(false);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    if (state?.panel) void navigate(-1);
    else void navigate({ pathname: base, search: location.search }, { replace: true });
  };
  const list = useInbox(spaceId);
  const item = itemsOf<InboxItem>(list.data).find((i) => i.id === itemId);
  // not on a loaded page yet: the Inbox page loads the rest; gone only once every page is loaded
  const gone = list.isSuccess && !list.isFetching && !list.hasNextPage && !item;
  useEffect(() => {
    // it left the Inbox (filed, deleted, archived): the panel closes
    if (gone) close();
  });
  if (!item) return null;
  return <InboxItemPanel spaceId={spaceId} item={item} onClose={close} />;
}

/** The panel of one Inbox item (its kind decides the body). */
export function InboxItemPanel({
  spaceId,
  item,
  onClose,
}: {
  spaceId: string;
  item: InboxItem;
  onClose: () => void;
}) {
  useDocumentTitle(labelOf(item).trim() || 'Untitled', { level: 'panel' });
  const canEdit = useCanEdit(spaceId);
  const changeKind = useChangeKind(spaceId);
  const batch = useInboxBatch(spaceId);
  const [picking, setPicking] = useState(false);
  const ref = refOf(item);
  const tabs = (
    <TypeTabs
      value={item.type}
      disabled={!canEdit || changeKind.isPending}
      onChange={(kind) => changeKind.mutate({ item: ref, kind })}
    />
  );
  const ready = (folderId?: string | null) =>
    batch.mutate({
      items: [ref],
      action: { op: 'ready', ...(folderId ? { folders: { [ref.id]: folderId } } : {}) },
    });
  const footer = (
    <>
      <ReadyFooter
        item={item}
        canEdit={canEdit}
        onReady={() => ready()}
        onChoosePlace={() => setPicking(true)}
      />
      <PlacePickerDialog
        open={picking}
        spaceId={spaceId}
        title={`Ready · where does “${labelOf(item)}” go?`}
        onClose={() => setPicking(false)}
        onPick={(folderId) => ready(folderId)}
      />
    </>
  );
  if (item.type === 'task')
    return (
      <TaskPanel
        spaceId={spaceId}
        taskId={item.id}
        onClose={onClose}
        onRemoved={onClose}
        inboxTop={tabs}
        inboxFooter={footer}
      />
    );
  if (item.type === 'event')
    return (
      <EventPanel
        spaceId={spaceId}
        eventId={item.id}
        home="inbox"
        onClose={onClose}
        onRemoved={onClose}
        inboxTop={tabs}
        inboxFooter={footer}
      />
    );
  return (
    <EntrySheet
      spaceId={spaceId}
      item={item}
      canEdit={canEdit}
      onClose={onClose}
      top={tabs}
      footer={footer}
    />
  );
}

/** The sheet of an inbox entry or a document (the kinds without a panel of their own). */
function EntrySheet({
  spaceId,
  item,
  canEdit,
  onClose,
  top,
  footer,
}: {
  spaceId: string;
  item: Extract<InboxItem, { type: 'inbox' | 'document' }>;
  canEdit: boolean;
  onClose: () => void;
  top: ReactNode;
  footer: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const itemMenu = useItemMenu(spaceId);
  const [history, setHistory] = useState(false);
  useEffect(() => {
    ref.current?.focus();
  }, [item.id]);
  return (
    <>
      {itemMenu.dialog}
      <Sheet
        panelFields
        // about the filled entry's height (title, text, links, Ready), so loading does not jump
        minHeightClass="min-h-[min(420px,calc(100dvh-3rem))]"
        label={item.type === 'inbox' ? 'Inbox entry' : 'Document'}
        sheetRef={ref}
        onRequestClose={onClose}
        onKeyDown={(e, escapeIsOurs) => {
          if (e.key !== 'Escape' || (e.defaultPrevented && !escapeIsOurs)) return;
          if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
          e.preventDefault();
          onClose();
        }}
        top={top}
        footer={footer}
        closeLabel="Close panel"
        header={
          <>
            <span className="flex-1">In the Inbox · saved</span>
            <Button variant="secondary" size="sm" asChild>
              <Link
                to={documentPath(spaceId, item.id)}
                state={{ from: { path: `/s/${spaceId}/inbox`, label: 'Inbox' } }}
              >
                Open
              </Link>
            </Button>
            <EntryMenu
              title={labelOf(item)}
              history={history}
              onHistory={() => setHistory((h) => !h)}
            >
              {itemMenu.items(refOf(item), { canEdit, changeType: false })}
            </EntryMenu>
          </>
        }
      >
        {history ? (
          <ItemHistory
            spaceId={spaceId}
            item={{ id: item.id, type: item.type, version: item.version }}
            canRestore={canEdit}
            onRestored={() => setHistory(false)}
            header={
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-heading">Version history</h2>
                <Button variant="secondary" size="sm" onClick={() => setHistory(false)}>
                  Back
                </Button>
              </div>
            }
          />
        ) : (
          <>
            {item.type === 'inbox' ? (
              <EntryFields key={item.id} spaceId={spaceId} id={item.id} canEdit={canEdit} />
            ) : (
              <DocumentFields key={item.id} spaceId={spaceId} item={item} canEdit={canEdit} />
            )}
            <LinkedTo spaceId={spaceId} item={item} canEdit={canEdit} />
          </>
        )}
      </Sheet>
    </>
  );
}

/** The entry sheet's ⋯ menu: Version history, Create project / area from this… */
function EntryMenu({
  title,
  history,
  onHistory,
  children,
}: {
  title: string;
  history: boolean;
  onHistory: () => void;
  children: ReactNode;
}) {
  return (
    <ActionMenu
      label={`Actions for ${title}`}
      className="min-w-48"
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Actions for ${title}`}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      }
    >
      {children}
      <ActionMenuItem onSelect={onHistory}>
        {history ? 'Back to the entry' : 'Version history'}
      </ActionMenuItem>
    </ActionMenu>
  );
}

function EntryFields({ spaceId, id, canEdit }: { spaceId: string; id: string; canEdit: boolean }) {
  const entry = useInboxEntry(id);
  const update = useUpdateInboxEntry(spaceId, id);
  const titleId = useId();
  const descId = useId();
  const counterId = useId();
  const [title, setTitle] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  if (!entry.data)
    return (
      <p aria-busy="true" className="text-sm text-muted">
        Loading…
      </p>
    );
  const e = entry.data;
  const shownTitle = title ?? e.title;
  const shownDesc = description ?? e.description;
  const save = (patch: { title?: string; description?: string }) => {
    const changed =
      (patch.title !== undefined && patch.title.trim() !== e.title) ||
      (patch.description !== undefined && patch.description !== e.description);
    if (!changed || !canEdit) return;
    update.mutate(
      { baseVersion: e.version, ...patch },
      {
        onSettled: () => {
          setTitle(null);
          setDescription(null);
        },
      },
    );
  };
  const n = textLength(shownDesc);
  return (
    <>
      <label htmlFor={titleId} className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Title</span>
        <TitleArea
          id={titleId}
          value={shownTitle}
          readOnly={!canEdit}
          maxLength={200}
          onValue={setTitle}
          onBlur={() => title !== null && save({ title: title.trim() })}
        />
      </label>
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={descId} className="font-medium">
          Description
        </label>
        <TextArea
          id={descId}
          rows={6}
          value={shownDesc}
          readOnly={!canEdit}
          aria-describedby={counterId}
          onChange={(ev) => setDescription(ev.target.value)}
          onBlur={() => {
            if (description === null) return;
            if (textLength(description) > TEXT_MAX) {
              showToast('At most 10 000 characters', { tone: 'error' });
              return;
            }
            save({ description });
          }}
        />
        <span id={counterId} className={cn('text-xs text-muted', n > TEXT_MAX && 'text-danger')}>
          Plain text · {n.toLocaleString('en-US').replace(',', ' ')} / 10 000
        </span>
      </div>
    </>
  );
}

function DocumentFields({
  spaceId,
  item,
  canEdit,
}: {
  spaceId: string;
  item: Extract<InboxItem, { type: 'document' }>;
  canEdit: boolean;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const id = useId();
  const descId = useId();
  const counterId = useId();
  const [title, setTitle] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const updateDoc = useMutation({
    mutationFn: (patch: { title?: string; description?: string }) =>
      api.request('PATCH', `/api/documents/${item.id}`, {
        body: { baseVersion: item.version, ...patch },
        schema: DocumentMeta,
      }),
    onSuccess: (d) => qc.setQueryData(entityKey('document', d.id), d),
    onError: () => showToast('Couldn’t update. Try again', { tone: 'error' }),
    onSettled: () => {
      setTitle(null);
      setDescription(null);
      return refreshStorage(qc, spaceId);
    },
  });
  const shownDesc = description ?? item.description;
  const n = textLength(shownDesc);
  return (
    <>
      <label htmlFor={id} className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Title</span>
        <TitleArea
          id={id}
          value={title ?? item.title}
          readOnly={!canEdit}
          maxLength={200}
          onValue={setTitle}
          onBlur={() => {
            if (title !== null && title.trim() !== item.title)
              updateDoc.mutate({ title: title.trim() });
            else setTitle(null);
          }}
        />
      </label>
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={descId} className="font-medium">
          Description
        </label>
        <TextArea
          id={descId}
          rows={4}
          value={shownDesc}
          readOnly={!canEdit}
          aria-describedby={counterId}
          onChange={(ev) => setDescription(ev.target.value)}
          onBlur={() => {
            if (description === null) return;
            if (textLength(description) > TEXT_MAX) {
              showToast('At most 10 000 characters', { tone: 'error' });
              return;
            }
            if (description !== item.description) updateDoc.mutate({ description });
            else setDescription(null);
          }}
        />
        <span id={counterId} className={cn('text-xs text-muted', n > TEXT_MAX && 'text-danger')}>
          Plain text · {n.toLocaleString('en-US').replace(',', ' ')} / 10 000
        </span>
      </div>
      <Button asChild variant="secondary" className="self-start">
        <Link
          to={documentPath(spaceId, item.id)}
          state={{ from: { path: `/s/${spaceId}/inbox`, label: 'Inbox' } }}
        >
          Open the editor
        </Link>
      </Button>
    </>
  );
}

/** "Linked to" chips with "+ Link" (projects and areas; the item stays in the Inbox). */
function LinkedTo({
  spaceId,
  item,
  canEdit,
}: {
  spaceId: string;
  item: Extract<InboxItem, { type: 'inbox' | 'document' }>;
  canEdit: boolean;
}) {
  const api = useApi();
  const plural = item.type === 'inbox' ? 'inbox-entries' : 'documents';
  const links = useQuery({
    queryKey: itemLinksKey(item),
    queryFn: () =>
      api.request('GET', `/api/${plural}/${item.id}/links`, { schema: ItemLinksResponse }),
  });
  const toggle = useToggleItemLink(spaceId, item.type, item.id);
  const [picking, setPicking] = useState(false);
  const chips = [...(links.data?.projects ?? []), ...(links.data?.areas ?? [])];
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">Linked to</span>
      <ul aria-label="Linked to" className="flex flex-wrap items-center gap-1.5">
        {chips.map((c) => (
          <li
            key={c.linkId}
            className="flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs"
          >
            {c.type === 'project' ? 'Project' : 'Area'} · {c.title}
            {canEdit && (
              <Button
                variant="ghost"
                size={null}
                aria-label={`Unlink ${c.title}`}
                className="size-5 rounded-full p-0"
                onClick={() =>
                  toggle.mutate({
                    owner: { type: c.type, id: c.id },
                    title: c.title,
                    linkId: c.linkId,
                  })
                }
              >
                <X aria-hidden="true" className="size-3" />
              </Button>
            )}
          </li>
        ))}
        {canEdit && (
          <li>
            <Button variant="chip" size="chip" onClick={() => setPicking(true)}>
              ＋ Link
            </Button>
          </li>
        )}
      </ul>
      <LinkToDialog
        open={picking}
        spaceId={spaceId}
        what={`“${labelOf(item)}”`}
        onClose={() => setPicking(false)}
        onPick={(t) =>
          toggle.mutate({ owner: { type: t.type, id: t.id }, title: t.title, linkId: null })
        }
      />
    </div>
  );
}
