import { ActionMenu, ActionMenuItem } from '../components/ui/menus.tsx';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import { Page } from '../components/Page.tsx';
import { PrepareFailed, useKnownKind } from '../api/items.ts';
import { StaleKindRedirect, SwitchedItemPanel } from '../components/item/KindSwitch.tsx';
import { DocumentMeta, type CollabReply, type ItemLinksResponse } from '@organizer/shared';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { FileText, MoreHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useApi } from '../api/context.tsx';
import {
  documentPath,
  refreshDocument,
  revisionsKey,
  useDocument,
  useDocumentLinks,
  useRevisions,
} from '../api/documents.ts';
import { useMe, useSpaces } from '../api/hooks.ts';
import { entityKey } from '../api/keys.ts';
import { conflictOf, itemsOf } from '../api/para.ts';
import { isNotFound, TITLE_MAX, useResolveItem } from '../api/task.ts';
import { memberColor } from '../collab/colors.ts';
import {
  useCollabPeers,
  useCollabSession,
  useCollabState,
  waitForSaved,
} from '../collab/context.tsx';
import type { CollabSession, CollabStatus, Peer } from '../collab/session.ts';
import { Avatar } from '../components/Avatar.tsx';
import { useUserName } from '../components/ContainerDialogs.tsx';
import { DocumentEditor } from '../components/document/DocumentEditor.tsx';
import { HistoryPanel, RevisionPreview } from '../components/document/HistoryPanel.tsx';
import { LinkEditor } from '../components/task/LinkEditor.tsx';
import { LinkChips } from '../components/task/TaskPanel.tsx';
import { Button } from '../components/ui/button.tsx';
import { Modal } from '../components/ui/dialog.tsx';
import { useAppearance } from '../lib/appearance.ts';
import { useLeaveGuard } from '../lib/leave-guard.tsx';
import { markPending } from '../lib/optimistic.ts';
import { pushRecent } from '../lib/recent.ts';
import { setAppStatus } from '../lib/status.ts';
import { useCanEdit } from '../lib/role.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { OpenInTrash } from '../components/storage/OpenInTrash.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { cn } from '../lib/utils.ts';
import { onLiveMessage } from '../live/live.ts';
import { TextInput, TitleArea } from '../components/ui/field.tsx';
import { TopBarPortal, useInTopBar } from '../components/TopBarSlot.tsx';

// The document page (plan section 5, step 6; DC-01…DC-10, VH-04, VH-05, CE-01): full width, the
// title (metadata, PATCH with `baseVersion`), links, the connection state, the people in the
// document, the menu, the co-edited text and the version history beside it.

/** Where the page was opened from (router state): the breadcrumb goes back there. */
export interface DocumentState {
  from?: { path: string; label: string };
  /** A new document: the cursor starts in the title. */
  focusTitle?: boolean;
}

export const unavailableText = {
  no_access: 'You don’t have access to this item',
  trashed: 'This item is in the trash',
  gone: 'This item no longer exists',
} as const;

export const statusLabels: Record<CollabStatus, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Reconnecting…',
  offline: 'Offline',
};

/** Not found, no access or in the trash (ON-05 texts) with "Go to my spaces". */
function Unavailable({ id, closed }: { id: string; closed?: boolean }) {
  const resolve = useResolveItem(id, true);
  if (resolve.isPending)
    return (
      <p aria-busy="true" className="py-8 text-center text-muted">
        Loading…
      </p>
    );
  // `closed`: collab closed the open document; still visible (ok, archived) means no access to it
  const s =
    closed && (resolve.data === 'ok' || resolve.data === 'archived' || resolve.isError)
      ? 'no_access'
      : resolve.data;
  const text =
    s === 'no_access'
      ? unavailableText.no_access
      : s === 'trashed'
        ? unavailableText.trashed
        : unavailableText.gone;
  return (
    <div className="flex flex-col items-center gap-4 py-12 text-center">
      <p className="text-lg text-ink">{text}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {s === 'trashed' && <OpenInTrash id={id} />}
        <Button asChild>
          <Link to="/">Go to my spaces</Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * The header's compact status (2026-12-30): one small dot with the whole state as its tooltip and
 * accessible text. Green: connected and saved; amber: saving (a title change on its way or editor
 * changes the co-editing server has not confirmed) or connecting; grey: offline (edits kept
 * locally and sent on reconnect). A visible word only when not connected and saved: "Saving…",
 * "Offline", "Connecting…", "Reconnecting…". `save` is undefined when saving does not apply
 * (viewers, archived) and `ready` false before the first sync.
 */
export function DocumentStatus({
  status,
  save,
}: {
  status: CollabStatus;
  save?: { saving: boolean; ready: boolean };
}) {
  const saveText = save && (save.saving ? 'Saving…' : save.ready ? 'Saved' : undefined);
  const tooltip = [statusLabels[status], saveText].filter(Boolean).join(' · ');
  const tone =
    status === 'offline' ? 'offline' : status !== 'connected' || save?.saving ? 'busy' : 'ok';
  return (
    <span
      data-testid="document-status"
      data-tone={tone}
      title={tooltip}
      className="flex min-h-6 items-center gap-1.5 text-xs text-muted"
    >
      <span
        role="status"
        aria-label={`Connection: ${statusLabels[status]}`}
        className="inline-flex items-center gap-1.5"
      >
        <span
          aria-hidden="true"
          data-testid="document-status-dot"
          className={cn(
            'size-2 shrink-0 rounded-full',
            tone === 'ok' ? 'bg-success' : tone === 'offline' ? 'bg-muted' : 'bg-accent',
          )}
        />
        {status === 'connected' ? (
          <span className="sr-only">{statusLabels[status]}</span>
        ) : (
          statusLabels[status]
        )}
        {status === 'offline' && (
          <span className="sr-only"> — changes are kept and sent when you’re back online</span>
        )}
      </span>
      {saveText && (
        <span
          data-testid="document-save-state"
          className={saveText === 'Saved' ? 'sr-only' : undefined}
        >
          {saveText}
        </span>
      )}
    </span>
  );
}

/** The other people in the document: up to 5 avatars, then "+N". */
export function PresenceAvatars({ peers }: { peers: Peer[] }) {
  if (peers.length === 0) return null;
  return (
    <ul aria-label="People in this document" className="flex items-center -space-x-1">
      {peers.slice(0, 5).map((p) => (
        <li key={p.id} title={p.name} className="rounded-full ring-2 ring-surface">
          <Avatar name={p.name} url={p.avatarUrl} />
          <span className="sr-only">{p.name}</span>
        </li>
      ))}
      {peers.length > 5 && <li className="pl-2 text-xs text-muted">+{peers.length - 5}</li>}
    </ul>
  );
}

/**
 * The title: saved on blur or Enter (`PATCH` with the version seen at focus), Esc reverts; may be
 * empty ("Untitled"); a change by someone else since: the fresh value and the conflict toast.
 */
export function DocumentTitle({
  doc,
  readOnly,
  autoFocus,
  onSave,
}: {
  doc: DocumentMeta;
  readOnly: boolean;
  autoFocus?: boolean;
  onSave: (title: string, baseVersion: number) => Promise<unknown>;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(doc.title);
  const [pending, setPending] = useState<string | null>(null);
  const at = useRef({ value: doc.title, version: doc.version, skip: false });
  const shown = focused ? draft : (pending ?? doc.title);
  return (
    <>
      <label htmlFor="document-title" className="sr-only">
        Title
      </label>
      <TextInput
        variant="inline"
        id="document-title"
        value={shown}
        readOnly={readOnly}
        maxLength={TITLE_MAX}
        autoFocus={autoFocus}
        placeholder="Untitled"
        onFocus={() => {
          const value = pending ?? doc.title;
          setFocused(true);
          setDraft(value);
          at.current = { value, version: doc.version, skip: false };
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            at.current.skip = true;
            setDraft(at.current.value);
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          setFocused(false);
          if (at.current.skip) {
            at.current.skip = false;
            return;
          }
          const t = draft.trim();
          if (readOnly || t === at.current.value) return;
          setPending(t);
          void onSave(t, at.current.version).finally(() => setPending(null));
        }}
        // the text (not the hover frame) on the page's text edge: the frame's 12 px (border and
        // padding) hang into the gutter (2026-12-30); 36 / 40 px (was 40 px / 1.15)
        className="-ml-3 w-[calc(100%+12px)] font-heading text-4xl font-semibold text-heading"
      />
    </>
  );
}

/**
 * The document description (borderless, grows, plain text, ≤ 10 000): shown under the page title.
 * Saved on blur (`PATCH /api/documents/:id` with `baseVersion`), Esc reverts.
 */
function DocumentDescription({
  doc,
  readOnly,
  onSave,
}: {
  doc: DocumentMeta;
  readOnly: boolean;
  onSave: (description: string, baseVersion: number) => Promise<unknown>;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(doc.description);
  const [pending, setPending] = useState<string | null>(null);
  const at = useRef({ value: doc.description, version: doc.version, skip: false });
  const shown = focused ? draft : (pending ?? doc.description);
  if (readOnly && shown === '') return null;
  return (
    <>
      <label htmlFor="document-description" className="sr-only">
        Description
      </label>
      <TitleArea
        id="document-description"
        value={shown}
        readOnly={readOnly}
        placeholder="Add a description…"
        onFocus={() => {
          const value = pending ?? doc.description;
          setFocused(true);
          setDraft(value);
          at.current = { value, version: doc.version, skip: false };
        }}
        onValue={setDraft}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            at.current.skip = true;
            setDraft(at.current.value);
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          setFocused(false);
          if (at.current.skip) {
            at.current.skip = false;
            return;
          }
          if (readOnly || draft === at.current.value) return;
          if (Array.from(draft).length > 10000) {
            showToast('At most 10 000 characters', { tone: 'error' });
            return;
          }
          setPending(draft);
          void onSave(draft, at.current.version).finally(() => setPending(null));
        }}
        className="border-0 bg-transparent px-0 py-0 text-base leading-relaxed text-muted placeholder:text-muted/70 focus-visible:ring-0"
      />
    </>
  );
}

function DocumentMenu({
  title,
  canEdit,
  archived,
  onHistory,
  onSaveVersion,
  onCopy,
  onArchive,
  onUnarchive,
  onDelete,
  extra,
}: {
  title: string;
  canEdit: boolean;
  archived: boolean;
  /** Change type › and Create project / area from this… (`useItemMenu`, PR 13). */
  extra?: ReactNode;
  onHistory: () => void;
  onSaveVersion: () => void;
  onCopy: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
}) {
  return (
    <ActionMenu
      label={`Actions for ${title || 'Untitled'}`}
      className="min-w-40"
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Actions for ${title || 'Untitled'}`}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      }
    >
      {/* Change type ›, Create project / area from this… first (P13ChangeType) */}
      {extra}
      <ActionMenuItem onSelect={onHistory}>Version history</ActionMenuItem>
      {canEdit && !archived && (
        <ActionMenuItem onSelect={onSaveVersion}>Save version</ActionMenuItem>
      )}
      <ActionMenuItem onSelect={onCopy}>Copy link</ActionMenuItem>
      {canEdit && (
        <ActionMenuItem onSelect={archived ? onUnarchive : onArchive}>
          {archived ? 'Unarchive' : 'Archive'}
        </ActionMenuItem>
      )}
      {canEdit && (
        <ActionMenuItem danger onSelect={onDelete}>
          Delete
        </ActionMenuItem>
      )}
    </ActionMenu>
  );
}

/**
 * The top bar's breadcrumb (Editor.dc.html): the space, then the page the document was opened from
 * (a project or area) or its home (Inbox, or Resources and its folders), then the title. Every
 * segment but the title is a link.
 */
export function DocumentBreadcrumb({
  spaceId,
  title,
  from,
  home,
  variant = 'row',
}: {
  spaceId: string;
  title: string;
  from?: { path: string; label: string };
  home?: ItemLinksResponse['home'];
  /**
   * `row`: in the page's header row (wide); `topBar`: in the narrow top bar (below 600 px), one
   * line, the ancestors truncated from the left, the title kept whole as far as possible.
   */
  variant?: 'row' | 'topBar';
}) {
  const spaces = useSpaces();
  const spaceName = spaces.data?.find((s) => s.id === spaceId)?.name ?? 'Space';
  const root = `/s/${spaceId}`;
  // a page other than the document's own home (Inbox, Resources): that page
  const fromElsewhere =
    from !== undefined &&
    !from.path.startsWith(`${root}/resources`) &&
    !from.path.startsWith(`${root}/inbox`) &&
    from.path !== root;
  const trail: { to: string; label: string }[] = fromElsewhere
    ? [{ to: from.path, label: from.label }]
    : home?.type === 'inbox'
      ? [{ to: `${root}/inbox`, label: 'Inbox' }]
      : home
        ? [
            { to: `${root}/resources`, label: 'Resources' },
            ...home.folderPath.map((f) => ({ to: `${root}/resources/f/${f.id}`, label: f.title })),
          ]
        : from
          ? [{ to: from.path, label: from.label }]
          : [];
  // Editor.dc.html: "Resources / Home / title"; the space only when there is no other place
  const crumbs = trail.length > 0 ? trail : [{ to: root, label: spaceName }];
  if (variant === 'topBar')
    return (
      <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1 text-[15px] text-sidebar-muted">
          {/* rtl box: the ellipsis cuts the start of the trail; the inner span reads ltr */}
          <li
            dir="rtl"
            data-testid="breadcrumb-trail"
            className="min-w-0 shrink overflow-hidden text-left text-ellipsis whitespace-nowrap"
          >
            <span dir="ltr">
              {crumbs.map((c) => (
                <span key={c.to}>
                  <Link
                    to={c.to}
                    className="rounded px-0.5 py-2 hover:text-sidebar-ink hover:underline focus-visible:outline-sidebar-focus-ring"
                  >
                    {c.label}
                  </Link>
                  <span aria-hidden="true"> / </span>
                </span>
              ))}
            </span>
          </li>
          <li
            aria-current="page"
            className="min-w-0 max-w-full shrink-0 truncate px-0.5 font-medium text-sidebar-ink"
          >
            {title || 'Untitled'}
          </li>
        </ol>
      </nav>
    );
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 shrink">
      <ol className="flex flex-wrap items-center gap-1 text-muted">
        {crumbs.map((c) => (
          <li key={c.to} className="flex min-w-0 items-center gap-1">
            <Link to={c.to} className="truncate rounded px-0.5 hover:text-ink hover:underline">
              {c.label}
            </Link>
            <span aria-hidden="true">/</span>
          </li>
        ))}
        <li aria-current="page" className="min-w-0 truncate px-0.5 text-ink">
          {title || 'Untitled'}
        </li>
      </ol>
    </nav>
  );
}

/** The answer of a stateless request, or null when it failed or timed out. */
async function ask(session: CollabSession, message: Parameters<CollabSession['request']>[0]) {
  try {
    return await session.request(message);
  } catch {
    return null;
  }
}

export function DocumentPage() {
  const { spaceId = '', id = '' } = useParams();
  const navigate = useNavigate();
  const docQ = useDocument(id);
  // the type changed while the page is open (live or here): the item's panel in place (CC-05 c3);
  // collab closes the editor's session after storing the pending edits
  const known = useKnownKind(id);
  const switching = known !== undefined && known !== 'document';
  // the editor stays until collab saved the last edits (or SAVE_WAIT_MS passed), then the panel
  const [leftFor, setLeftFor] = useState<string | null>(null);
  const onLeft = useCallback(() => setLeftFor(known ?? null), [known]);
  if (switching && (leftFor === known || !docQ.data))
    return (
      <SwitchedItemPanel
        spaceId={docQ.data?.spaceId ?? spaceId}
        id={id}
        onClose={() => void navigate(`/s/${docQ.data?.spaceId ?? spaceId}/inbox`)}
      />
    );
  if (docQ.isPending)
    return (
      <div aria-busy="true" className="flex flex-col gap-4 py-6">
        <span className="sr-only">Loading</span>
        <div className="h-9 w-1/2 rounded-md bg-surface-raised" />
        <div className="h-64 rounded-md bg-surface-raised" />
      </div>
    );
  if (docQ.isError && isNotFound(docQ.error))
    // an old document URL of an item that has another kind now redirects (CC-06)
    return <StaleKindRedirect id={id} own="document" fallback={<Unavailable id={id} />} />;
  if (docQ.isError && !docQ.data)
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p>Couldn’t open this document</p>
        <Button variant="secondary" onClick={() => void docQ.refetch()}>
          Retry
        </Button>
      </div>
    );
  return (
    <DocumentBody
      key={id}
      doc={docQ.data}
      urlSpaceId={spaceId}
      leaving={switching}
      onLeft={onLeft}
    />
  );
}

/** How long the page waits for collab to save the last edits before a type change (ms). */
export const SAVE_WAIT_MS = 10_000;
const UNSAVED_TEXT = 'Couldn’t save your last edits, so the type was not changed. Try again';

function DocumentBody({
  doc,
  urlSpaceId,
  leaving = false,
  onLeft,
}: {
  doc: DocumentMeta;
  urlSpaceId: string;
  /** The type changed (live or here): leave for the item's panel once the edits are saved. */
  leaving?: boolean;
  onLeft?: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as DocumentState | null) ?? {};
  const spaceId = doc.spaceId || urlSpaceId;
  const me = useMe();
  const { resolvedTheme } = useAppearance();
  const canEdit = useCanEdit(spaceId);
  const nameOf = useUserName(spaceId);
  const links = useDocumentLinks(doc.id);
  const session = useCollabSession(doc.id);
  const collab = useCollabState(session);
  const peers = useCollabPeers(session);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [linking, setLinking] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<number | null>(null);
  const [titleSaves, setTitleSaves] = useState(0);
  const itemMenu = useItemMenu(spaceId);
  const inTopBar = useInTopBar();
  const revisions = useRevisions(doc.id, historyOpen);
  // a type change or a cross-kind restore from here waits until collab stored every edit
  // (CC-05 c3); not saved in time: nothing is sent
  const saved = async () => {
    if (!session) return;
    await waitForSaved(session, SAVE_WAIT_MS).catch(() => {
      throw new PrepareFailed(UNSAVED_TEXT);
    });
  };
  useEffect(() => {
    if (!leaving) return undefined;
    let live = true;
    const done = () => {
      if (live) onLeft?.();
    };
    if (!session) done();
    else void waitForSaved(session, SAVE_WAIT_MS).then(done, done);
    return () => {
      live = false;
    };
  }, [leaving, session, onLeft]);
  const archived = doc.archivedAt !== null;
  // read only while the page leaves for the new kind, and while a type change or cross-kind
  // restore made here is under way (from the wait for collab until it settles)
  const changingKind =
    useIsMutating({
      predicate: (m) => {
        const v = m.state.variables as { id?: string; item?: { id: string }; prepare?: unknown };
        return Boolean(v?.prepare) && (v.item?.id ?? v.id) === doc.id;
      },
    }) > 0;
  const readOnly = !canEdit || archived || collab.readOnly || leaving || changingKind;
  const key = entityKey('document', doc.id);
  const back = state.from ?? { path: `/s/${spaceId}`, label: 'Back' };

  const myId = me.data?.id;
  const myName = me.data?.displayName;
  const myAvatar = me.data?.avatarUrl ?? null;
  const color = myId ? memberColor(myId, resolvedTheme) : memberColor('', resolvedTheme);
  // no token for collab (signed out): the session-expired sign-in flow, not the no-access screen
  useEffect(() => {
    if (collab.signedOut) setAppStatus({ sessionExpired: true });
  }, [collab.signedOut]);
  // the search palette's recent items (this device)
  useEffect(() => {
    pushRecent({ type: 'document', id: doc.id, title: doc.title, spaceId });
  }, [doc.id, doc.title, spaceId]);
  // an archive or unarchive (this document or any folder of the space, which may be above it) makes
  // collab switch the connection without closing it: reconnect so the new scope arrives
  useEffect(
    () =>
      onLiveMessage((m) => {
        if (!session || !('spaceId' in m) || m.spaceId !== spaceId) return;
        const doc_ = m.type === 'document.archived' || m.type === 'document.unarchived';
        const folder = m.type === 'folder.archived' || m.type === 'folder.unarchived';
        if ((doc_ && 'id' in m && m.id === doc.id) || folder) session.recheckAccess();
      }),
    [session, spaceId, doc.id],
  );
  useEffect(() => {
    if (session && myId && myName !== undefined)
      session.setMe({ id: myId, name: myName, avatarUrl: myAvatar, color });
  }, [session, myId, myName, myAvatar, color]);

  // DC-07: a pending title save or editor changes collab has not confirmed yet
  const leaveGuard = useLeaveGuard(!collab.denied && (titleSaves > 0 || collab.unsynced > 0));

  // collab closed the session (4403): after a type change (known here or found by resolving) the
  // item's panel in place, same URL (CC-05 c3); else the notice
  const toInbox = () => void navigate(`/s/${spaceId}/inbox`);
  if (collab.denied && leaving)
    return <SwitchedItemPanel spaceId={spaceId} id={doc.id} onClose={toInbox} />;
  if (collab.denied)
    return (
      <StaleKindRedirect
        id={doc.id}
        own="document"
        inPlace={{ spaceId, onClose: toInbox }}
        fallback={<Unavailable id={doc.id} closed />}
      />
    );

  const saveTitle = async (title: string, baseVersion: number) => {
    const unmark = markPending('document', doc.id);
    setTitleSaves((n) => n + 1);
    try {
      const d = await api.request('PATCH', `/api/documents/${doc.id}`, {
        body: { baseVersion, title },
        schema: DocumentMeta,
      });
      qc.setQueryData(key, d);
      void refreshDocument(qc, spaceId, '');
    } catch (e) {
      const c = conflictOf(e, DocumentMeta);
      if (c) {
        qc.setQueryData(key, c.current);
        showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
          tone: 'error',
        });
      } else showToast('Couldn’t save the title. Try again.', { tone: 'error' });
      void qc.invalidateQueries({ queryKey: key, exact: true });
    } finally {
      setTitleSaves((n) => n - 1);
      unmark();
    }
  };

  const saveDescription = async (description: string, baseVersion: number) => {
    const unmark = markPending('document', doc.id);
    setTitleSaves((n) => n + 1);
    try {
      const d = await api.request('PATCH', `/api/documents/${doc.id}`, {
        body: { baseVersion, description },
        schema: DocumentMeta,
      });
      qc.setQueryData(key, d);
      void refreshDocument(qc, spaceId, '');
    } catch (e) {
      const c = conflictOf(e, DocumentMeta);
      if (c) {
        qc.setQueryData(key, c.current);
        showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
          tone: 'error',
        });
      } else showToast('Couldn’t save the description. Try again.', { tone: 'error' });
      void qc.invalidateQueries({ queryKey: key, exact: true });
    } finally {
      setTitleSaves((n) => n - 1);
      unmark();
    }
  };

  const refresh = () => void refreshDocument(qc, spaceId, doc.id);

  const saveVersion = async () => {
    if (!session) return;
    const r: CollabReply | null = await ask(session, { type: 'checkpoint' });
    if (r?.type === 'checkpoint_done') {
      showToast(r.created ? 'Version saved' : 'No changes since the last version');
      void qc.invalidateQueries({ queryKey: revisionsKey(doc.id) });
    } else showToast('Couldn’t save a version. Try again.', { tone: 'error' });
  };

  const restore = async (version: number) => {
    if (!session) return;
    setRestoring(true);
    const r = await ask(session, { type: 'restore', version });
    setRestoring(false);
    if (r?.type === 'restore_done') {
      showToast('Version restored');
      setPreview(null);
      void qc.invalidateQueries({ queryKey: revisionsKey(doc.id) });
    } else if (r?.type === 'error' && r.code === 'others_connected')
      showToast('Others are editing — restore when you’re alone', { tone: 'error' });
    else showToast('Couldn’t restore this version.', { tone: 'error' });
  };

  const revisionList = itemsOf(revisions.data);
  const selected = revisionList.find((r) => r.version === preview);
  const breadcrumb = (variant: 'row' | 'topBar') => (
    <DocumentBreadcrumb
      spaceId={spaceId}
      title={doc.title}
      from={state.from}
      home={links.data?.home}
      variant={variant}
    />
  );

  return (
    // the history panel beside the editor needs the wide container while it is open
    <Page width={historyOpen ? 'wide' : 'document'} className="flex flex-col gap-4">
      {leaveGuard}
      <div
        data-testid="page-header"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface py-2 text-[13px]"
      >
        {/* below 600 px the breadcrumb is in the top bar (replacing the app name) */}
        {inTopBar ? <TopBarPortal>{breadcrumb('topBar')}</TopBarPortal> : breadcrumb('row')}
        {/* the links, wrapping to a second line only when needed, "+ Link" last */}
        <div
          data-testid="document-links"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5"
        >
          {!canEdit && (
            <span className="rounded-full border border-border-strong px-2 py-0.5 text-xs">
              View only
            </span>
          )}
          <LinkChips
            spaceId={spaceId}
            links={links.data}
            prefix="word"
            onEdit={canEdit && !archived ? () => setLinking(true) : undefined}
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <DocumentStatus
            status={collab.status}
            save={
              canEdit && !archived
                ? {
                    saving: titleSaves > 0 || collab.unsynced > 0,
                    ready: collab.synced || titleSaves > 0,
                  }
                : undefined
            }
          />
          <PresenceAvatars peers={peers} />
          {/* below 600 px History is in ⋯ only (Version history), so the row fits */}
          <Button
            variant="secondary"
            size="sm"
            className="max-[600px]:hidden"
            onClick={() => setHistoryOpen(true)}
          >
            History
          </Button>
          {itemMenu.dialog}
          <DocumentMenu
            title={doc.title}
            canEdit={canEdit}
            archived={archived}
            extra={itemMenu.items(
              {
                type: 'document',
                id: doc.id,
                title: doc.title,
                version: doc.version,
                home: doc.home,
                folderId: doc.folderId,
              },
              // hidden for viewers and archived documents (CC-05 c5); also in the Inbox (no tabs here)
              { canEdit: canEdit && !archived, prepare: saved },
            )}
            onHistory={() => setHistoryOpen(true)}
            onSaveVersion={() => void saveVersion()}
            onCopy={() => {
              const url = `${window.location.origin}${documentPath(spaceId, doc.id)}`;
              void navigator.clipboard
                ?.writeText(url)
                .then(() => showToast('Link copied'))
                .catch(() => showUpdateFailed());
            }}
            onArchive={() => {
              api
                .request('POST', `/api/documents/${doc.id}/archive`, {
                  body: { baseVersion: doc.version },
                  schema: DocumentMeta,
                })
                .then((d) => {
                  qc.setQueryData(key, d);
                  showToast('Document archived', {
                    action: {
                      label: 'Undo',
                      onClick: () => {
                        api
                          .request('POST', `/api/documents/${doc.id}/unarchive`, {
                            schema: DocumentMeta,
                          })
                          .catch(() => showUpdateFailed())
                          .finally(refresh);
                      },
                    },
                  });
                })
                .catch(() => showUpdateFailed())
                .finally(refresh);
            }}
            onUnarchive={() => {
              api
                .request('POST', `/api/documents/${doc.id}/unarchive`, { schema: DocumentMeta })
                .then((d) => {
                  qc.setQueryData(key, d);
                  showToast('Document unarchived');
                })
                .catch(() => showUpdateFailed())
                .finally(refresh);
            }}
            onDelete={() => {
              api
                .request('DELETE', `/api/documents/${doc.id}`)
                .then(() => {
                  void navigate(back.path);
                  showToast('Document moved to Trash', {
                    action: {
                      label: 'Undo',
                      onClick: () => {
                        api
                          .request('POST', `/api/documents/${doc.id}/restore`, {
                            body: {},
                            schema: DocumentMeta,
                          })
                          .catch(() => showUpdateFailed())
                          .finally(refresh);
                      },
                    },
                  });
                })
                .catch(() => showToast('Couldn’t delete this document.', { tone: 'error' }))
                .finally(refresh);
            }}
          />
        </div>
      </div>
      {/* One text edge for the title, the description and the text (2026-12-30): the page icon and
          the block handle hang in the gutter to its left, their right edges 4 px from it. Below
          768 px the gutter (28 px: the 24 px icon or handle and the gap) is inside the column;
          wider it lies outside. */}
      <header className="mx-auto flex w-full max-w-[760px] flex-col gap-3 pt-2 max-md:pl-7">
        {archived && (
          <p className="rounded-md bg-surface-raised px-3 py-2 text-sm text-muted">
            This document is archived and read only.
          </p>
        )}
        <div className="relative">
          <FileText
            aria-hidden="true"
            data-testid="document-icon"
            strokeWidth={1.75}
            className="pointer-events-none absolute top-[13px] right-[calc(100%+4px)] size-6 text-muted"
          />
          <DocumentTitle
            doc={doc}
            readOnly={!canEdit || archived || leaving || changingKind}
            autoFocus={state.focusTitle === true && canEdit}
            onSave={saveTitle}
          />
        </div>
        <DocumentDescription
          doc={doc}
          readOnly={!canEdit || archived || leaving || changingKind}
          onSave={saveDescription}
        />
      </header>

      <div className="flex items-start gap-6">
        <div
          className={cn(
            'mx-auto min-w-0 max-w-[760px] flex-1 max-md:pl-7',
            historyOpen && preview === null && 'hidden lg:block',
          )}
        >
          {preview !== null ? (
            <RevisionPreview
              docId={doc.id}
              version={preview}
              createdAt={selected?.createdAt}
              canRestore={canEdit && !archived}
              othersConnected={peers.length > 0}
              restoring={restoring}
              onBack={() => setPreview(null)}
              onRestore={() => setConfirmRestore(preview)}
            />
          ) : session ? (
            <DocumentEditor
              session={session}
              user={{ id: myId ?? '', name: myName ?? 'Someone', color }}
              readOnly={readOnly}
            />
          ) : null}
        </div>
        {historyOpen && (
          <div className={cn('w-full lg:w-auto', preview !== null && 'hidden lg:block')}>
            <HistoryPanel
              docId={doc.id}
              spaceId={spaceId}
              docVersion={doc.version}
              prepare={saved}
              canRestore={canEdit && !archived}
              selected={preview}
              onSelect={(v) => setPreview(v)}
              onClose={() => {
                setHistoryOpen(false);
                setPreview(null);
              }}
            />
          </div>
        )}
      </div>

      <Modal open={linking} onOpenChange={setLinking} title="Links">
        <LinkEditor
          spaceId={spaceId}
          taskId={doc.id}
          kind="document"
          links={links.data}
          onBack={() => setLinking(false)}
        />
      </Modal>
      <ConfirmDialog
        open={confirmRestore !== null}
        title="Restore this version?"
        description="The current text is kept as a version."
        confirmLabel="Restore"
        onCancel={() => setConfirmRestore(null)}
        onConfirm={() => {
          const v = confirmRestore;
          setConfirmRestore(null);
          if (v !== null) void restore(v);
        }}
      />
    </Page>
  );
}
