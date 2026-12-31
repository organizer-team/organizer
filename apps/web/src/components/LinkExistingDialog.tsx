import * as Dialog from '@radix-ui/react-dialog';
import { DocumentsPage, EventsPage, TasksListResponse } from '@organizer/shared';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, CheckSquare, FileText, Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../api/context.tsx';
import { useLinkItem } from '../api/pages.ts';
import type { ContainerKind } from '../api/para.ts';
import { searchable, useSearch } from '../api/people.ts';
import { readInteractionHistory, recordUsed } from '../lib/interaction-history.ts';
import { rankLinkCandidates, type LinkCandidate } from '../lib/link-ranking.ts';
import { cn } from '../lib/utils.ts';
import { useDebounced } from './search/SearchPalette.tsx';
import { Button } from './ui/button.tsx';
import { TextInput } from './ui/field.tsx';

export type LinkableKind = 'task' | 'document' | 'event';

const KIND_LABELS: Record<LinkableKind, { title: string; listLabel: string; emptyNoun: string }> = {
  task: { title: 'Link existing task', listLabel: 'Tasks', emptyNoun: 'tasks' },
  document: { title: 'Link existing document', listLabel: 'Documents', emptyNoun: 'documents' },
  event: { title: 'Link existing event', listLabel: 'Events', emptyNoun: 'events' },
};

const DAY_MS = 86_400_000;

function KindBadgeIcon({ kind }: { kind: LinkableKind }) {
  if (kind === 'task')
    return <CheckSquare aria-hidden="true" className="size-4 shrink-0 text-muted" />;
  if (kind === 'event')
    return <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-muted" />;
  return <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />;
}

/**
 * Full-screen dialog for linking an existing task, document, or event to a Project or Area.
 * Shows ranked suggestions when the query is empty and filters/searches as the user types,
 * with full keyboard navigation (ArrowUp/ArrowDown/Enter/Escape).
 */
export function LinkExistingDialog({
  open,
  onClose,
  spaceId,
  kind,
  page,
  exclude,
}: {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  kind: LinkableKind;
  page: { type: ContainerKind; id: string };
  exclude: string[];
}) {
  const api = useApi();
  const link = useLinkItem(spaceId, page);
  const [q, setQ] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const inputId = useId();
  const debounced = useDebounced(q, 200);

  const labels = KIND_LABELS[kind];

  const candidatesQ = useQuery({
    queryKey: ['space', spaceId, 'link-candidates', kind],
    enabled: open && spaceId !== '',
    retry: false,
    staleTime: 30_000,
    queryFn: async (): Promise<LinkCandidate[]> => {
      if (kind === 'task') {
        const res = await api.request('GET', `/api/spaces/${spaceId}/tasks?limit=100`, {
          schema: TasksListResponse,
        });
        return res.items.map((t) => ({
          id: t.id,
          title: t.title,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
          archived: false,
        }));
      }
      if (kind === 'document') {
        const res = await api.request('GET', `/api/spaces/${spaceId}/documents?limit=100`, {
          schema: DocumentsPage,
        });
        return res.items.map((d) => ({
          id: d.id,
          title: d.title,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          archived: Boolean(d.archivedAt),
        }));
      }
      const now = Date.now();
      const from = new Date(now - 30 * DAY_MS).toISOString();
      const to = new Date(now + 330 * DAY_MS).toISOString();
      const res = await api.request(
        'GET',
        `/api/spaces/${spaceId}/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=100`,
        { schema: EventsPage },
      );
      return res.items.map((e) => ({
        id: e.id,
        title: e.title,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        archived: Boolean(e.archivedAt),
      }));
    },
  });

  const search = useSearch(debounced, spaceId, 20, open);

  const items = useMemo(() => {
    const query = q.trim().toLowerCase();
    const byId = new Map<string, LinkCandidate>();

    for (const c of candidatesQ.data ?? []) {
      if (!query || c.title.toLowerCase().includes(query)) {
        byId.set(c.id, c);
      }
    }

    if (query.length > 0) {
      for (const h of search.data?.pages.flatMap((p) => p.items) ?? []) {
        if (h.type === kind && h.spaceId === spaceId && !h.archived && !byId.has(h.id)) {
          byId.set(h.id, {
            id: h.id,
            title: h.title,
            archived: h.archived,
          });
        }
      }
    }

    const history = open ? readInteractionHistory() : {};
    return rankLinkCandidates([...byId.values()], history, { exclude });
  }, [candidatesQ.data, search.data, q, kind, spaceId, exclude, open]);

  useEffect(() => {
    if (open) {
      // Focus search input when dialog opens
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const close = () => {
    setQ('');
    setActiveIndex(0);
    onClose();
  };

  const selectItem = (id: string) => {
    recordUsed({ id, type: kind, spaceId });
    link.mutate({ type: kind, id });
    close();
  };

  const clampedIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;
  const activeOptionId = clampedIndex >= 0 ? `${listId}-opt-${clampedIndex}` : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length > 0) setActiveIndex((i) => (i + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length > 0) setActiveIndex((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === 'Enter' && clampedIndex >= 0) {
      e.preventDefault();
      const target = items[clampedIndex];
      if (target) selectItem(target.item.id);
    }
  };

  const isLoading =
    (q.trim().length === 0 && candidatesQ.isPending) ||
    (searchable(q) && search.isPending && items.length === 0);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-surface text-ink focus:outline-none"
        >
          <header className="flex shrink-0 flex-col gap-3 border-b border-border bg-surface-raised px-4 py-3 sm:px-6 sm:py-4">
            <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2">
              <Dialog.Title className="font-heading text-lg font-semibold text-heading">
                {labels.title}
              </Dialog.Title>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="Close">
                  <X aria-hidden="true" />
                </Button>
              </Dialog.Close>
            </div>
            <div className="relative mx-auto w-full max-w-2xl">
              <label htmlFor={inputId} className="sr-only">
                Search {labels.emptyNoun}
              </label>
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
              />
              <TextInput
                ref={inputRef}
                id={inputId}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={activeOptionId}
                aria-autocomplete="list"
                value={q}
                autoFocus
                placeholder={`Search ${labels.emptyNoun}…`}
                className="w-full pl-9"
                onChange={(e) => {
                  setQ(e.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={onKeyDown}
              />
            </div>
          </header>

          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            <div className="mx-auto w-full max-w-2xl">
              {isLoading ? (
                <p aria-busy="true" className="py-8 text-center text-sm text-muted">
                  Loading…
                </p>
              ) : items.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted">
                  {q.trim()
                    ? `No ${labels.emptyNoun} found.`
                    : `No ${labels.emptyNoun} available to link.`}
                </p>
              ) : (
                <>
                  {q.trim().length === 0 && (
                    <p className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">
                      Suggested
                    </p>
                  )}
                  <ul
                    id={listId}
                    role="listbox"
                    aria-label={labels.listLabel}
                    className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border-card bg-surface-raised"
                  >
                    {items.map((entry, idx) => {
                      const active = idx === clampedIndex;
                      return (
                        <li
                          key={entry.item.id}
                          id={`${listId}-opt-${idx}`}
                          role="option"
                          aria-selected={active}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => selectItem(entry.item.id)}
                          className={cn(
                            'flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm transition-colors',
                            active ? 'bg-plum-soft text-on-plum-soft' : 'hover:bg-surface',
                          )}
                        >
                          <KindBadgeIcon kind={kind} />
                          <span className="min-w-0 flex-1 truncate font-medium">
                            {entry.item.title || 'Untitled'}
                          </span>
                          {entry.reason && (
                            <span
                              className={cn(
                                'shrink-0 rounded-full px-2 py-0.5 text-xs',
                                active
                                  ? 'bg-surface-raised text-ink'
                                  : 'border border-border bg-surface text-muted',
                              )}
                            >
                              {entry.reason}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
