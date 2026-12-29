import '@blocknote/mantine/style.css';
import { BlockNoteView } from '@blocknote/mantine';
import { editorTheme } from './theme.ts';
import { useCreateBlockNote } from '@blocknote/react';
import { schema } from '@organizer/editor/schema';
import { type ItemType, type RevisionSummary } from '@organizer/shared';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useAuthors } from '../../api/authors.ts';
import { useRestoreItemVersion } from '../../api/items.ts';
import { useRevisionContent, useRevisions } from '../../api/documents.ts';
import { itemsOf } from '../../api/para.ts';
import { cn } from '../../lib/utils.ts';
import { Avatar } from '../Avatar.tsx';
import { describeItemRevision, kindName, otherKindOf, restoreAs } from '../item/ItemHistory.tsx';
import { KindIcon } from '../storage/pickers.tsx';
import { ConfirmDialog } from '../ui/confirm.tsx';
import { formatStamp } from '../task/TaskPanel.tsx';
import { Button } from '../ui/button.tsx';

/** The disabled restore's reason (another user is connected; ADR-018). */
export const OTHERS_EDITING = 'Others are editing — restore when you’re alone';

const fieldLabels: Record<string, string> = {
  title: 'Title',
  content: 'Text',
  home: 'Place',
  folderId: 'Place',
  position: 'Order',
  deletedAt: 'Trash',
  archivedAt: 'Archive',
};

/** What a revision did, in a few words (a type change: "Type: Task → Document"). */
export function describeRevision(r: RevisionSummary, older?: RevisionSummary): string {
  if (r.changedFields.includes('kind')) return describeItemRevision(r, older);
  if (r.kind === 'restore') return 'Restored';
  if (r.kind === 'checkpoint') return r.manual ? 'Saved manually' : 'Auto-saved';
  if (r.entityKind !== 'document') return describeItemRevision(r, older);
  const fields = [...new Set(r.changedFields.map((f) => fieldLabels[f] ?? f))];
  return fields.length > 0 ? fields.join(', ') : 'Created';
}

const otherItemKind = (r: RevisionSummary): ItemType | null => otherKindOf(r, 'document');

/**
 * Version history of a document (VH-01, VH-04, P13History): every kind the item had, one numbering,
 * newest first, 100 per page with "Load more"; each row its version, type, time, contributors and
 * what it was ("manual" for a Save version). Selecting a document version opens the preview in
 * place of the editor; a version of another kind offers "Restore as <kind>" (into the Inbox).
 */
export function HistoryPanel({
  docId,
  spaceId,
  docVersion,
  prepare,
  canRestore = false,
  selected,
  onSelect,
  onClose,
}: {
  docId: string;
  spaceId: string;
  /** The document's version now (a cross-kind restore's `baseVersion`). */
  docVersion?: number;
  /** Runs before a cross-kind restore (wait until collab saved every edit); rejects to cancel. */
  prepare?: () => Promise<void>;
  canRestore?: boolean;
  selected: number | null;
  onSelect: (version: number) => void;
  onClose: () => void;
}) {
  const revisions = useRevisions(docId, true);
  const author = useAuthors(spaceId);
  const items = itemsOf(revisions.data);
  const restore = useRestoreItemVersion(spaceId);
  const [asking, setAsking] = useState<{ version: number; as: ItemType } | null>(null);
  return (
    <aside
      aria-label="Version history"
      className="flex w-full flex-col gap-3 rounded-xl border border-border-card bg-surface-raised p-4 text-ink lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:w-80 lg:shrink-0 lg:self-start lg:overflow-y-auto"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-heading text-lg font-semibold text-heading">Version history</h2>
        <Button variant="ghost" size="icon" aria-label="Close version history" onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      </div>
      {revisions.isPending ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : revisions.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm">Couldn’t load version history</p>
          <Button variant="secondary" size="sm" onClick={() => void revisions.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <ol className="flex flex-col gap-1">
          {items.map((r, i) => {
            const authors = r.authorIds.map(author);
            const other = otherItemKind(r);
            const head = (
              <>
                <span className="flex items-center gap-2">
                  {r.entityKind !== 'project' &&
                    r.entityKind !== 'area' &&
                    r.entityKind !== 'folder' && <KindIcon kind={r.entityKind} />}
                  <span className="font-medium">
                    Version {r.version} · {kindName(r.entityKind)}
                  </span>
                  {i === 0 && <span className="text-xs text-muted">Current</span>}
                  {r.manual && (
                    <span className="rounded-full border border-border-strong px-1.5 text-xs">
                      manual
                    </span>
                  )}
                </span>
                <span className="text-xs text-muted">
                  {describeRevision(r, items[i + 1])} · {formatStamp(r.createdAt)}
                </span>
                {authors.length > 0 && (
                  <span className="flex items-center gap-1">
                    {authors.slice(0, 3).map((a) => (
                      <Avatar key={a.id} name={a.name} url={a.avatarUrl} />
                    ))}
                    <span className="truncate text-xs">
                      {authors.map((a) => a.name).join(', ')}
                    </span>
                  </span>
                )}
              </>
            );
            if (other)
              return (
                <li
                  key={r.version}
                  data-version={r.version}
                  className="flex flex-col gap-1 rounded-md px-2 py-2 text-sm"
                >
                  {head}
                  {canRestore && i > 0 && docVersion !== undefined && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="self-start"
                      disabled={restore.isPending}
                      aria-label={restoreAs.aria(other, r.version)}
                      onClick={() => setAsking({ version: r.version, as: other })}
                    >
                      {restoreAs.button(other)}
                    </Button>
                  )}
                </li>
              );
            return (
              <li key={r.version} data-version={r.version}>
                {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                <button
                  type="button"
                  aria-current={selected === r.version ? 'true' : undefined}
                  onClick={() => onSelect(r.version)}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left text-sm hover:bg-surface',
                    selected === r.version && 'bg-surface ring-1 ring-border-strong',
                  )}
                >
                  {head}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {revisions.hasNextPage && (
        <Button
          variant="secondary"
          size="sm"
          disabled={revisions.isFetchingNextPage}
          onClick={() => void revisions.fetchNextPage()}
        >
          {revisions.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
      <ConfirmDialog
        open={asking !== null}
        title={asking ? restoreAs.title(asking.as) : ''}
        description={asking ? restoreAs.description(asking.as) : ''}
        confirmLabel="Restore"
        pending={restore.isPending}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const a = asking;
          setAsking(null);
          if (a && docVersion !== undefined)
            restore.mutate({
              id: docId,
              kind: 'document',
              version: a.version,
              baseVersion: docVersion,
              as: a.as,
              prepare,
            });
        }}
      />
    </aside>
  );
}

/** The read-only text of a version (no co-editing). */
function PreviewText({ blocks }: { blocks: unknown[] }) {
  const editor = useCreateBlockNote(
    {
      schema,
      domAttributes: { editor: { 'aria-label': 'Version text' } },
      initialContent: blocks.length > 0 ? (blocks as never) : undefined,
    },
    [blocks],
  );
  return (
    <BlockNoteView
      editor={editor}
      editable={false}
      theme={editorTheme}
      slashMenu={false}
      sideMenu={false}
      formattingToolbar={false}
      linkToolbar={false}
      tableHandles={false}
      filePanel={false}
      emojiPicker={false}
    />
  );
}

/**
 * A version's text in place of the editor (VH-04 c3) with "Back to current" and, for editors and
 * owners, "Restore this version" (disabled while others are connected, VH-05 c2).
 */
export function RevisionPreview({
  docId,
  version,
  createdAt,
  canRestore,
  othersConnected,
  restoring,
  onBack,
  onRestore,
}: {
  docId: string;
  version: number;
  createdAt: string | undefined;
  canRestore: boolean;
  othersConnected: boolean;
  restoring: boolean;
  onBack: () => void;
  onRestore: () => void;
}) {
  const content = useRevisionContent(docId, version);
  return (
    <section aria-label="Version preview" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface px-3 py-2">
        <p className="flex-1 text-sm">
          {createdAt ? `Version of ${formatStamp(createdAt)}` : `Version ${version}`} · read only
        </p>
        <Button variant="secondary" size="sm" onClick={onBack}>
          Back to current
        </Button>
        {canRestore && (
          <Button size="sm" disabled={othersConnected || restoring} onClick={onRestore}>
            Restore this version
          </Button>
        )}
      </div>
      {canRestore && othersConnected && <p className="text-sm text-muted">{OTHERS_EDITING}</p>}
      {content.isPending ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : content.isError ? (
        <div className="flex items-center gap-2">
          <p className="text-sm">Couldn’t load this version.</p>
          <Button variant="secondary" size="sm" onClick={() => void content.refetch()}>
            Retry
          </Button>
        </div>
      ) : content.data.content.length === 0 ? (
        <p className="text-sm text-muted">This version has no text.</p>
      ) : (
        <div data-testid="revision-preview" className="document-editor">
          <PreviewText blocks={content.data.content} />
        </div>
      )}
    </section>
  );
}
