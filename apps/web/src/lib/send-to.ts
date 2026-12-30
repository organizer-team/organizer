import {
  ApiError,
  KindBatchResponse,
  MAX_SEND_BATCH,
  SendBatchResponse,
  type ApiClient,
  type ItemType,
} from '@organizer/shared';
import type { QueryClient } from '@tanstack/react-query';
import { kindNoun, localToday, reasonText, TRUNCATED_TEXT } from '../api/inbox.ts';
import {
  itemPlural,
  linkBatch,
  refreshItemLinks,
  refreshStorage,
  titleOf,
  type ItemRef,
} from '../api/storage.ts';
import { setHighlightedItems } from './highlight.ts';
import { inboxPanelPath } from './item-paths.ts';
import { showToast } from './toast.ts';

export type SendTarget = 'tasks' | 'calendar' | 'resources' | 'inbox' | 'projects' | 'areas';

export interface SendTargetMeta {
  target: SendTarget;
  label: string;
  dropLabel: string;
}

export const SEND_TARGETS: Record<SendTarget, SendTargetMeta> = {
  tasks: { target: 'tasks', label: 'Tasks', dropLabel: 'Move to Tasks' },
  calendar: { target: 'calendar', label: 'Calendar', dropLabel: 'Move to Calendar' },
  resources: { target: 'resources', label: 'Resources', dropLabel: 'Move to Resources' },
  inbox: { target: 'inbox', label: 'Inbox', dropLabel: 'Move to Inbox' },
  projects: { target: 'projects', label: 'Projects', dropLabel: 'Link to a project…' },
  areas: { target: 'areas', label: 'Areas', dropLabel: 'Link to an area…' },
};

export const SEND_TARGET_ORDER: SendTarget[] = [
  'tasks',
  'calendar',
  'resources',
  'inbox',
  'projects',
  'areas',
];

export function isSendTarget(path: string): path is SendTarget {
  return path in SEND_TARGETS;
}

export interface SendableItem extends ItemRef {
  /** Optional date hint (YYYY-MM-DD) for Calendar Open. */
  date?: string | null;
}

/** True when dropping `item` onto `target` is a silent no-op (SN-06). */
export function isAlreadyInTarget(item: ItemRef, target: SendTarget): boolean {
  if (target === 'tasks') return item.type === 'task' && item.home === 'tasks';
  if (target === 'calendar') return item.type === 'event' && item.home === 'calendar';
  if (target === 'resources')
    return item.type === 'document' && item.home === 'resources' && item.folderId === null;
  if (target === 'inbox') return item.home === 'inbox';
  return false;
}

function targetKindOf(target: 'tasks' | 'calendar' | 'resources'): ItemType {
  if (target === 'tasks') return 'task';
  if (target === 'calendar') return 'event';
  return 'document';
}

function codeOf(err: unknown): string {
  if (err instanceof ApiError) return err.code;
  return 'network_error';
}

function errorMessageOf(code: string): string {
  if (code === 'network_error') return 'Offline or network error — couldn’t complete the action';
  return reasonText(code);
}

function extractEventDate(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  if (typeof r.startDate === 'string' && r.startDate.length >= 10) return r.startDate.slice(0, 10);
  if (typeof r.startLocal === 'string' && r.startLocal.length >= 10)
    return r.startLocal.slice(0, 10);
  return null;
}

function extractVersion(item: unknown, fallback: number): number {
  if (
    item &&
    typeof item === 'object' &&
    typeof (item as { version?: unknown }).version === 'number'
  ) {
    return (item as { version: number }).version;
  }
  return fallback;
}

interface MovedEntry {
  item: SendableItem;
  kindChanged: boolean;
  newVersion: number;
  eventDate: string | null;
}

export interface SendBatchCallbacks {
  onBatchFailed?: (failed: Map<string, string>) => void;
}

/**
 * Moves/classifies items onto Tasks, Calendar or Resources (SN-01, SN-04, SN-06).
 */
export async function executeMoveToHomeTarget(
  api: ApiClient,
  qc: QueryClient,
  spaceId: string,
  items: SendableItem[],
  target: 'tasks' | 'calendar' | 'resources',
  callbacks?: SendBatchCallbacks,
): Promise<{ moved: MovedEntry[]; failed: Map<string, string> }> {
  const actionable = items.filter((i) => !isAlreadyInTarget(i, target));
  if (actionable.length === 0) return { moved: [], failed: new Map() };

  const targetKind = targetKindOf(target);
  const targetLabel = SEND_TARGETS[target].label;
  const today = localToday();

  const needsKind = actionable.filter((i) => i.type !== targetKind);
  const needsSend = actionable.filter((i) => i.type === targetKind && i.home === 'inbox');
  const needsMoveToRoot = actionable.filter(
    (i) =>
      target === 'resources' &&
      i.type === 'document' &&
      i.home === 'resources' &&
      i.folderId !== null,
  );

  const moved: MovedEntry[] = [];
  const failed = new Map<string, string>();
  let truncated = false;
  let networkFailed = false;

  // 1. Cross-kind items: kind-batch -> send-batch
  const readyToSend: {
    item: SendableItem;
    kindChanged: boolean;
    version: number;
    eventDate: string | null;
  }[] = [];

  for (let i = 0; i < needsKind.length; i += MAX_SEND_BATCH) {
    const chunk = needsKind.slice(i, i + MAX_SEND_BATCH);
    try {
      const res = await api.request('POST', '/api/items/kind-batch', {
        body: {
          items: chunk.map((it) => ({ id: it.id, kind: targetKind, baseVersion: it.version })),
          today,
        },
        schema: KindBatchResponse,
      });
      chunk.forEach((it, idx) => {
        const r = res.results[idx];
        if (!r || 'error' in r) {
          failed.set(it.id, errorMessageOf(r && 'error' in r ? r.error : 'internal_error'));
          return;
        }
        if (r.warnings?.includes('description_truncated')) truncated = true;
        readyToSend.push({
          item: it,
          kindChanged: true,
          version: extractVersion(r.item, it.version + 1),
          eventDate: targetKind === 'event' ? (extractEventDate(r.item) ?? it.date ?? today) : null,
        });
      });
    } catch (err) {
      const code = codeOf(err);
      if (code === 'network_error') networkFailed = true;
      for (const it of chunk) failed.set(it.id, errorMessageOf(code));
    }
  }

  for (const it of needsSend) {
    readyToSend.push({
      item: it,
      kindChanged: false,
      version: it.version,
      eventDate: targetKind === 'event' ? (it.date ?? today) : null,
    });
  }

  // 2. Send all inbox items (both newly kind-changed and already-matching-kind in Inbox)
  for (let i = 0; i < readyToSend.length; i += MAX_SEND_BATCH) {
    const chunk = readyToSend.slice(i, i + MAX_SEND_BATCH);
    try {
      const res = await api.request('POST', '/api/items/send-batch', {
        body: {
          items: chunk.map((entry) => ({
            id: entry.item.id,
            baseVersion: entry.version,
            ...(targetKind === 'document' ? { folderId: null } : {}),
          })),
        },
        schema: SendBatchResponse,
      });
      chunk.forEach((entry, idx) => {
        const r = res.results[idx];
        if (!r || 'error' in r) {
          failed.set(entry.item.id, errorMessageOf(r && 'error' in r ? r.error : 'internal_error'));
          return;
        }
        moved.push({
          item: entry.item,
          kindChanged: entry.kindChanged,
          newVersion: extractVersion(r.item, entry.version + 1),
          eventDate:
            targetKind === 'event' ? (extractEventDate(r.item) ?? entry.eventDate ?? today) : null,
        });
      });
    } catch (err) {
      const code = codeOf(err);
      if (code === 'network_error') networkFailed = true;
      for (const entry of chunk) failed.set(entry.item.id, errorMessageOf(code));
    }
  }

  // 3. Documents in a Resources folder dropped onto Resources -> move to Resources root
  if (needsMoveToRoot.length > 0) {
    const rs = await Promise.allSettled(
      needsMoveToRoot.map((it) =>
        api.request('POST', `/api/documents/${it.id}/move`, {
          body: { home: 'resources', folderId: null },
        }),
      ),
    );
    rs.forEach((r, idx) => {
      const it = needsMoveToRoot[idx]!;
      if (r.status === 'fulfilled') {
        moved.push({
          item: it,
          kindChanged: false,
          newVersion: extractVersion(r.value, it.version + 1),
          eventDate: null,
        });
      } else {
        const code = codeOf(r.reason);
        if (code === 'network_error') networkFailed = true;
        failed.set(it.id, errorMessageOf(code));
      }
    });
  }

  refreshStorage(qc, spaceId);

  if (failed.size > 0) {
    callbacks?.onBatchFailed?.(failed);
  }

  if (moved.length === 0) {
    const firstReason = failed.values().next().value;
    showToast(
      networkFailed
        ? 'Offline or network error — couldn’t complete the action'
        : (firstReason ?? 'Couldn’t move. Try again'),
      { tone: 'error' },
    );
    return { moved, failed };
  }

  // Build Open path
  let openPath: string;
  if (moved.length === 1) {
    const only = moved[0]!;
    if (target === 'tasks') openPath = `/s/${spaceId}/tasks/${only.item.id}`;
    else if (target === 'calendar') openPath = `/s/${spaceId}/calendar/events/${only.item.id}`;
    else openPath = `/s/${spaceId}/documents/${only.item.id}`;
  } else {
    setHighlightedItems(moved.map((m) => m.item.id));
    if (target === 'tasks') openPath = `/s/${spaceId}/tasks`;
    else if (target === 'calendar') {
      const firstDate = moved.find((m) => m.eventDate)?.eventDate;
      openPath = firstDate ? `/s/${spaceId}/calendar?date=${firstDate}` : `/s/${spaceId}/calendar`;
    } else {
      openPath = `/s/${spaceId}/resources`;
    }
  }

  // Build toast message
  let message: string;
  if (moved.length === 1) {
    const only = moved[0]!;
    const label = titleOf(only.item.title, only.item.type);
    message = only.kindChanged
      ? `“${label}” is ${kindNoun[targetKind].a} now and moved to ${targetLabel}`
      : `Moved “${label}” to ${targetLabel}`;
  } else {
    message =
      failed.size > 0
        ? `Moved ${moved.length} items to ${targetLabel}; ${failed.size} couldn’t be moved`
        : `Moved ${moved.length} items to ${targetLabel}`;
  }
  if (truncated) message = `${message} · ${TRUNCATED_TEXT}`;

  // Undo restores both previous kind and previous place
  const undo = async () => {
    let folderRestoreFailed = false;
    const crossKind = moved.filter((m) => m.kindChanged);
    const sameKind = moved.filter((m) => !m.kindChanged);

    // 1. Restore kind for cross-kind items
    const restoredKind: { entry: MovedEntry; version: number }[] = [];
    for (let i = 0; i < crossKind.length; i += MAX_SEND_BATCH) {
      const chunk = crossKind.slice(i, i + MAX_SEND_BATCH);
      try {
        const res = await api.request('POST', '/api/items/kind-batch', {
          body: {
            items: chunk.map((m) => ({
              id: m.item.id,
              kind: m.item.type,
              baseVersion: m.newVersion,
            })),
            today: localToday(),
          },
          schema: KindBatchResponse,
        });
        chunk.forEach((m, idx) => {
          const r = res.results[idx];
          if (r && !('error' in r)) {
            restoredKind.push({ entry: m, version: extractVersion(r.item, m.newVersion + 1) });
          }
        });
      } catch {
        showToast('Couldn’t undo. Try again', { tone: 'error' });
        refreshStorage(qc, spaceId);
        return;
      }
    }

    // 2. Restore previous home/folder for cross-kind items that were not in Inbox
    for (const { entry, version } of restoredKind) {
      if (entry.item.home === 'inbox') continue;
      try {
        await api.request('POST', '/api/items/send-batch', {
          body: {
            items: [
              {
                id: entry.item.id,
                baseVersion: version,
                ...(entry.item.type === 'document' ? { folderId: entry.item.folderId } : {}),
              },
            ],
          },
          schema: SendBatchResponse,
        });
      } catch {
        if (entry.item.type === 'document' && entry.item.folderId) {
          folderRestoreFailed = true;
          try {
            await api.request('POST', '/api/items/send-batch', {
              body: { items: [{ id: entry.item.id, baseVersion: version, folderId: null }] },
              schema: SendBatchResponse,
            });
          } catch {
            // Left in Inbox
          }
        }
      }
    }

    // 3. Restore previous home/folder for same-kind items
    for (const m of sameKind) {
      try {
        await api.request('POST', `/api/${itemPlural[m.item.type]}/${m.item.id}/move`, {
          body:
            m.item.type === 'document'
              ? {
                  home: m.item.home,
                  folderId: m.item.home === 'resources' ? m.item.folderId : null,
                }
              : { home: m.item.home },
        });
      } catch {
        if (m.item.type === 'document' && m.item.folderId) {
          folderRestoreFailed = true;
        }
      }
    }

    refreshStorage(qc, spaceId);
    if (folderRestoreFailed) {
      showToast('Original folder is unavailable; item was restored without it');
    }
  };

  showToast(message, {
    open: openPath,
    action: { label: 'Undo', onClick: () => void undo() },
  });

  return { moved, failed };
}

/**
 * Moves filed items back to the Inbox keeping their kind and fields (SN-03, SN-04, SN-06).
 */
export async function executeMoveToInbox(
  api: ApiClient,
  qc: QueryClient,
  spaceId: string,
  items: SendableItem[],
  callbacks?: SendBatchCallbacks,
): Promise<{ moved: SendableItem[]; failed: Map<string, string> }> {
  const actionable = items.filter((i) => !isAlreadyInTarget(i, 'inbox'));
  if (actionable.length === 0) return { moved: [], failed: new Map() };

  const moved: SendableItem[] = [];
  const failed = new Map<string, string>();
  let networkFailed = false;

  const rs = await Promise.allSettled(
    actionable.map((it) =>
      api.request('POST', `/api/${itemPlural[it.type]}/${it.id}/move`, {
        body: { home: 'inbox' },
      }),
    ),
  );

  rs.forEach((r, idx) => {
    const it = actionable[idx]!;
    if (r.status === 'fulfilled') {
      moved.push(it);
    } else {
      const code = codeOf(r.reason);
      if (code === 'network_error') networkFailed = true;
      failed.set(it.id, errorMessageOf(code));
    }
  });

  refreshStorage(qc, spaceId);
  if (failed.size > 0) callbacks?.onBatchFailed?.(failed);

  if (moved.length === 0) {
    const firstReason = failed.values().next().value;
    showToast(
      networkFailed
        ? 'Offline or network error — couldn’t complete the action'
        : (firstReason ?? 'Couldn’t move to Inbox. Try again'),
      { tone: 'error' },
    );
    return { moved, failed };
  }

  const openPath =
    moved.length === 1 ? inboxPanelPath(spaceId, moved[0]!.id) : `/s/${spaceId}/inbox`;
  if (moved.length > 1) setHighlightedItems(moved.map((m) => m.id));

  const message =
    moved.length === 1
      ? `Moved “${titleOf(moved[0]!.title, moved[0]!.type)}” to Inbox`
      : failed.size > 0
        ? `Moved ${moved.length} items to Inbox; ${failed.size} couldn’t be moved`
        : `Moved ${moved.length} items to Inbox`;

  const undo = async () => {
    for (const it of moved) {
      try {
        await api.request('POST', `/api/${itemPlural[it.type]}/${it.id}/move`, {
          body:
            it.type === 'document'
              ? { home: it.home, folderId: it.home === 'resources' ? it.folderId : null }
              : { home: it.home },
        });
      } catch {
        // Best-effort undo
      }
    }
    refreshStorage(qc, spaceId);
  };

  showToast(message, {
    open: openPath,
    action: { label: 'Undo', onClick: () => void undo() },
  });

  return { moved, failed };
}

/**
 * Links items to chosen projects or areas via `POST /api/links/batch` (SN-02, SN-04).
 */
export async function executeLinkToContainers(
  api: ApiClient,
  qc: QueryClient,
  spaceId: string,
  items: SendableItem[],
  kind: 'project' | 'area',
  containers: { id: string; title: string }[],
  callbacks?: SendBatchCallbacks,
): Promise<{ linkIds: string[]; failed: Map<string, string> }> {
  if (items.length === 0 || containers.length === 0) return { linkIds: [], failed: new Map() };

  const pairs = containers.flatMap((c) =>
    items.map((item) => ({
      container: c,
      item,
      entry: { from: { type: kind, id: c.id }, to: { type: item.type, id: item.id } },
    })),
  );

  let results: Awaited<ReturnType<typeof linkBatch>>;
  try {
    results = await linkBatch(
      api,
      'add',
      pairs.map((p) => p.entry),
    );
  } catch (err) {
    const code = codeOf(err);
    showToast(errorMessageOf(code), { tone: 'error' });
    return { linkIds: [], failed: new Map() };
  }

  const linkIds: string[] = [];
  const failed = new Map<string, string>();
  let anySucceeded = false;

  results.forEach((r, idx) => {
    const pair = pairs[idx]!;
    if ('link' in r && r.link) {
      linkIds.push(r.link.id);
      anySucceeded = true;
    } else if ('error' in r && r.error) {
      if (r.error !== 'already_linked') {
        failed.set(pair.item.id, errorMessageOf(r.error));
      } else {
        anySucceeded = true;
      }
    }
  });

  refreshStorage(qc, spaceId);
  void refreshItemLinks(qc, items);

  if (failed.size > 0) callbacks?.onBatchFailed?.(failed);

  if (!anySucceeded && linkIds.length === 0) {
    const firstReason = failed.values().next().value;
    showToast(firstReason ?? 'Couldn’t link. Try again', { tone: 'error' });
    return { linkIds, failed };
  }

  const first = containers[0]!;
  const openPath = `/s/${spaceId}/${kind === 'project' ? 'projects' : 'areas'}/${first.id}`;
  const containerDesc =
    containers.length === 1
      ? `“${first.title}”`
      : `${containers.length} ${kind === 'project' ? 'projects' : 'areas'}`;
  const itemDesc =
    items.length === 1 ? `“${titleOf(items[0]!.title, items[0]!.type)}”` : `${items.length} items`;

  const undo = async () => {
    if (linkIds.length === 0) return;
    try {
      await linkBatch(api, 'remove', linkIds);
    } catch (err) {
      showToast(errorMessageOf(codeOf(err)), { tone: 'error' });
    }
    refreshStorage(qc, spaceId);
    void refreshItemLinks(qc, items);
  };

  showToast(`Linked ${itemDesc} to ${containerDesc}`, {
    open: openPath,
    action: linkIds.length > 0 ? { label: 'Undo', onClick: () => void undo() } : undefined,
  });

  return { linkIds, failed };
}
