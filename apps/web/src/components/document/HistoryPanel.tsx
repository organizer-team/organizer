import '@blocknote/mantine/style.css';
import { BlockNoteView } from '@blocknote/mantine';
import { editorTheme } from './theme.ts';
import { useCreateBlockNote } from '@blocknote/react';
import { schema } from '@organizer/editor/schema';
import { FormerMembersResponse, type RevisionSummary } from '@organizer/shared';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useApi } from '../../api/context.tsx';
import { useRevisionContent, useRevisions } from '../../api/documents.ts';
import { listKey } from '../../api/keys.ts';
import { itemsOf, useMembers } from '../../api/para.ts';
import { cn } from '../../lib/utils.ts';
import { Avatar } from '../Avatar.tsx';
import { formatStamp } from '../task/TaskPanel.tsx';
import { Button } from '../ui/button.tsx';

/** The disabled restore's reason (another user is connected; ADR-018). */
export const OTHERS_EDITING = 'Others are editing — restore when you’re alone';

interface Author {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/** Names of revision authors: current and former members; an unknown id is "Deleted user". */
export function useAuthors(spaceId: string): (id: string) => Author {
  const api = useApi();
  const members = useMembers(spaceId);
  const former = useQuery({
    queryKey: [...listKey(spaceId, 'members'), 'former'],
    queryFn: () =>
      api.request('GET', `/api/spaces/${spaceId}/members?former=true`, {
        schema: FormerMembersResponse,
      }),
    select: (r) => r.members,
  });
  return (id) => {
    const m =
      members.data?.find((x) => x.userId === id) ?? former.data?.find((x) => x.userId === id);
    return { id, name: m?.name ?? 'Deleted user', avatarUrl: m?.avatarUrl ?? null };
  };
}

const fieldLabels: Record<string, string> = {
  title: 'Title',
  content: 'Text',
  home: 'Place',
  folderId: 'Place',
  position: 'Order',
  deletedAt: 'Trash',
  archivedAt: 'Archive',
};

/** What a revision did, in a few words. */
export function describeRevision(r: RevisionSummary): string {
  if (r.kind === 'restore') return 'Restored';
  if (r.kind === 'checkpoint') return r.manual ? 'Saved manually' : 'Auto-saved';
  const fields = [...new Set(r.changedFields.map((f) => fieldLabels[f] ?? f))];
  return fields.length > 0 ? fields.join(', ') : 'Created';
}

/**
 * Version history of a document (VH-01, VH-04): newest first, 100 per page with "Load more"; each
 * row its time, contributors and what it was ("manual" for a Save version). Selecting one opens the
 * preview in place of the editor.
 */
export function HistoryPanel({
  docId,
  spaceId,
  selected,
  onSelect,
  onClose,
}: {
  docId: string;
  spaceId: string;
  selected: number | null;
  onSelect: (version: number) => void;
  onClose: () => void;
}) {
  const revisions = useRevisions(docId, true);
  const author = useAuthors(spaceId);
  const items = itemsOf(revisions.data);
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
          <Button variant="outline" size="sm" onClick={() => void revisions.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <ol className="flex flex-col gap-1">
          {items.map((r, i) => {
            const authors = r.authorIds.map(author);
            return (
              <li key={r.version}>
                <button
                  type="button"
                  aria-current={selected === r.version ? 'true' : undefined}
                  onClick={() => onSelect(r.version)}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left text-sm hover:bg-surface',
                    selected === r.version && 'bg-surface ring-1 ring-border-strong',
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span className="font-medium">{formatStamp(r.createdAt)}</span>
                    {i === 0 && <span className="text-xs text-muted">Current</span>}
                    {r.manual && (
                      <span className="rounded-full border border-border-strong px-1.5 text-xs">
                        manual
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-muted">{describeRevision(r)}</span>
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
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {revisions.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={revisions.isFetchingNextPage}
          onClick={() => void revisions.fetchNextPage()}
        >
          {revisions.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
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
        <Button variant="outline" size="sm" onClick={onBack}>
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
          <Button variant="outline" size="sm" onClick={() => void content.refetch()}>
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
