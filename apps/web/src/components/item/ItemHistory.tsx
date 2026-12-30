import type { ItemType, RevisionEntityKind, RevisionSummary } from '@organizer/shared';
import { useState, type ReactNode } from 'react';
import { useAuthors } from '../../api/authors.ts';
import { useItemRevisions, useRestoreItemVersion } from '../../api/items.ts';
import { itemsOf } from '../../api/para.ts';
import { formatTime24, formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import { nb } from '../../lib/format.ts';
import { KindIcon, kindLabels } from '../storage/pickers.tsx';
import { Button } from '../ui/button.tsx';
import { ConfirmDialog } from '../ui/confirm.tsx';

// Version history across types (P13History, capture-classify.md 7, CC-07, decision 7): one numbering
// for every kind the item had, a type icon and name per version, a type change row "Type: Task →
// Event"; a version of another kind offers "Restore as <kind>" (confirmed: it changes the type back
// and moves the item to the Inbox).

/** The kinds an item can have (one numbering across them); shared with the document's panel. */
export const ITEM_KINDS: readonly ItemType[] = ['inbox', 'document', 'task', 'event'];
export const isItemKind = (k: RevisionEntityKind): k is ItemType =>
  (ITEM_KINDS as readonly string[]).includes(k);

/** The kind of a version when it is another item kind than `own` (it restores as that kind). */
export const otherKindOf = (r: RevisionSummary, own: ItemType): ItemType | null =>
  isItemKind(r.entityKind) && r.entityKind !== own ? r.entityKind : null;

/** The labels of a cross-kind restore, the same in every history panel. */
export const restoreAs = {
  button: (k: ItemType) => `Restore as ${kindName(k).toLowerCase()}`,
  aria: (k: ItemType, version: number) =>
    `Restore as ${kindName(k).toLowerCase()}, version ${version}`,
  title: (k: ItemType) => `Restore as ${kindName(k).toLowerCase()}?`,
  description: (k: ItemType) =>
    `Restores as ${kindName(k).toLowerCase()} and moves it to the Inbox`,
};

const fieldLabels: Record<string, string> = {
  title: 'Title',
  text: 'Text',
  content: 'Text',
  status: 'Status',
  dueDate: 'Due date',
  description: 'Description',
  assigneeId: 'Assignee',
  priority: 'Priority',
  repeatRule: 'Repeat',
  repeatStart: 'Repeat',
  repeatMode: 'Repeat',
  repeatCount: 'Repeat',
  timezone: 'Time',
  allDay: 'Time',
  startLocal: 'Time',
  endLocal: 'Time',
  startDate: 'Date',
  endDate: 'Date',
  rrule: 'Repeat',
  exceptions: 'Occurrences',
  location: 'Location',
  home: 'Place',
  folderId: 'Place',
  position: 'Order',
  deletedAt: 'Trash',
  archivedAt: 'Archive',
};

/** A kind's name in the rows ("Task", "Inbox entry"). */
export const kindName = (k: RevisionEntityKind) => (kindLabels as Record<string, string>)[k] ?? k;

/**
 * What a revision did: "Type: Task → Event" for a type change (`kind` in `changedFields`; the
 * previous kind is the next older row's), else the changed fields, "Restored", "Created".
 */
export function describeItemRevision(r: RevisionSummary, older?: RevisionSummary): string {
  if (r.changedFields.includes('kind')) {
    const from = older && older.entityKind !== r.entityKind ? kindName(older.entityKind) : null;
    const type = from
      ? `Type: ${from} → ${kindName(r.entityKind)}`
      : `Type: ${kindName(r.entityKind)}`;
    return r.kind === 'restore' ? `Restored · ${type}` : type;
  }
  if (r.kind === 'restore') return 'Restored';
  if (r.kind === 'checkpoint') return r.manual ? 'Saved manually' : 'Auto-saved';
  const fields = [
    ...new Set(r.changedFields.filter((f) => f !== 'kind').map((f) => fieldLabels[f] ?? f)),
  ];
  if (fields.length > 0) return `${fields.join(', ')} changed`;
  return r.entityKind === 'inbox' ? 'Captured' : 'Created';
}

/** "Thu 3 Dec, 14:05" (day before month, as everywhere in the app). */
const stamp = (at: string) => {
  const d = new Date(at);
  return nb(`${formatWeekdayDate(todayLocal(d))}, ${formatTime24(d)}`);
};

export function ItemHistory({
  spaceId,
  item,
  canRestore,
  header,
  onRestored,
  label = 'Version history',
}: {
  /** The section's accessible name. */
  label?: string;
  spaceId: string;
  /** The item now: its kind (the restore route) and version (the restore's `baseVersion`). */
  item: { id: string; type: ItemType; version: number };
  canRestore: boolean;
  /** The section's heading row (a Back or Close button). */
  header?: ReactNode;
  /** After a restore (a panel goes back to its fields). */
  onRestored?: () => void;
}) {
  const revisions = useItemRevisions(item.id);
  const restore = useRestoreItemVersion(spaceId);
  const author = useAuthors(spaceId);
  const [asking, setAsking] = useState<RevisionSummary | null>(null);
  const items = itemsOf(revisions.data);

  const run = (r: RevisionSummary) => {
    if (!isItemKind(r.entityKind)) return;
    restore.mutate(
      {
        id: item.id,
        kind: item.type,
        version: r.version,
        baseVersion: item.version,
        as: r.entityKind,
      },
      { onSuccess: () => onRestored?.() },
    );
  };

  return (
    <section aria-label={label} className="flex flex-col gap-3">
      {header}
      {revisions.isPending ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : revisions.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm">Couldn’t load the history</p>
          <Button variant="secondary" size="sm" onClick={() => void revisions.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <ol className="flex flex-col divide-y divide-border">
          {items.map((r, i) => {
            const other = otherKindOf(r, item.type);
            const names = r.authorIds.map((id) => author(id).name).join(', ');
            return (
              <li
                key={r.version}
                data-version={r.version}
                className="flex items-center gap-2.5 py-2 text-sm"
              >
                {isItemKind(r.entityKind) && <KindIcon kind={r.entityKind} tile />}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2">
                    <span className="font-medium">
                      Version {r.version} · {kindName(r.entityKind)}
                    </span>
                    {i === 0 && <span className="text-xs text-muted">Current</span>}
                  </span>
                  <span className="text-xs text-muted">
                    {describeItemRevision(r, items[i + 1])}
                    {names && ` · ${names}`} · {stamp(r.createdAt)}
                  </span>
                </span>
                {canRestore && i > 0 && isItemKind(r.entityKind) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={restore.isPending}
                    aria-label={
                      other
                        ? restoreAs.aria(other, r.version)
                        : `Restore the version of ${stamp(r.createdAt)}`
                    }
                    onClick={() => (other ? setAsking(r) : run(r))}
                  >
                    {other ? restoreAs.button(other) : 'Restore'}
                  </Button>
                )}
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
      {items.length > 0 && (
        <p className="text-xs text-muted">
          One numbering for every type. Restoring a version of another type changes the type back
          and moves the item to the Inbox.
        </p>
      )}
      <ConfirmDialog
        open={asking !== null}
        title={asking && isItemKind(asking.entityKind) ? restoreAs.title(asking.entityKind) : ''}
        description={
          asking && isItemKind(asking.entityKind)
            ? restoreAs.description(asking.entityKind)
            : undefined
        }
        confirmLabel="Restore"
        pending={restore.isPending}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const r = asking;
          setAsking(null);
          if (r) run(r);
        }}
      />
    </section>
  );
}
