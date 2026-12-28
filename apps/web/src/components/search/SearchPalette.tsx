import { inboxEntryLabel } from '@organizer/shared';
import type { SearchItem } from '@organizer/shared';
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { itemsOf } from '../../api/para.ts';
import { itemUrl, normalizeQuery, searchable, useSearch } from '../../api/people.ts';
import { todayLocal } from '../../lib/dates.ts';
import { pushRecent, readRecent, type RecentItem } from '../../lib/recent.ts';
import { cn } from '../../lib/utils.ts';
import { KindIcon, kindLabels } from '../storage/pickers.tsx';
import { Modal } from '../ui/dialog.tsx';
import { TextInput } from '../ui/field.tsx';
import { Button } from '../ui/button.tsx';

// The search palette (NV-05, SR-*): Cmd/Ctrl+K or the sidebar's Search. Empty: recent items of this
// device and commands; typing: up to 8 matches of the current space; arrows and Enter; "See all
// results" opens the results page.

export const PALETTE_RESULTS = 8;

/** A value that follows `value` after `ms` without changes. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** `text` with the first case-insensitive occurrence of `q` marked. */
export function Highlight({ text, q }: { text: string; q: string }) {
  const needle = normalizeQuery(q).trim().toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-transparent font-semibold text-primary">
        {text.slice(at, at + needle.length)}
      </mark>
      {text.slice(at + needle.length)}
    </>
  );
}

export interface PaletteCommand {
  id: string;
  label: string;
  run: () => void;
}

interface Option {
  key: string;
  node: ReactNode;
  run: () => void;
}

/**
 * A result's meta line (WSearch.dc.html): "Document · Family › Home", "Task · Book club · archived";
 * a document-text match shows its snippet instead.
 */
export function paletteMeta(r: SearchItem, today = todayLocal()): string {
  if (r.snippet && !r.archived) return `…${r.snippet.text}…`;
  const place = [r.spaceName, ...r.homePath.map((h) => h.title)].join(' › ');
  // "Task · Family › Move to Rotterdam-Zuid · overdue": an open task due before today
  const overdue = r.type === 'task' && !r.done && !!r.dueDate && r.dueDate < today;
  return [kindLabels[r.type], place, r.archived ? 'archived' : '', overdue ? 'overdue' : '']
    .filter(Boolean)
    .join(' · ');
}

/** The palette's kind chips (WSearch.dc.html); none pressed: every kind. */
const paletteTypes = [
  ['task', 'Tasks'],
  ['document', 'Documents'],
  ['event', 'Events'],
  ['project', 'Projects'],
] as const;
type PaletteType = (typeof paletteTypes)[number][0];

export function SearchPalette({
  open,
  onOpenChange,
  spaceId,
  commands,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId: string;
  commands: PaletteCommand[];
}) {
  const navigate = useNavigate();
  const listId = useId();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [allSpaces, setAllSpaces] = useState(false);
  const [types, setTypes] = useState<PaletteType[]>([]);
  const debounced = useDebounced(q, 200);
  const search = useSearch(debounced, spaceId, 20, open);
  const typing = q.trim() !== '';
  const results = itemsOf<SearchItem>(search.data)
    .filter((r) => allSpaces || r.spaceId === spaceId)
    .filter((r) => types.length === 0 || types.includes(r.type as PaletteType))
    .slice(0, PALETTE_RESULTS);
  const textSearched = search.data?.pages[0]?.textSearched ?? true;

  // reset on every opening (render-time update, not an effect)
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const key = open ? spaceId : null;
  if (openedFor !== key) {
    setOpenedFor(key);
    if (open) {
      setRecent(readRecent().filter((r) => r.spaceId === spaceId));
      setQ('');
      setActive(0);
      setAllSpaces(false);
      setTypes([]);
    }
  }
  const chip = (label: string, pressed: boolean, onClick: () => void) => (
    <Button
      variant={null}
      size={null}
      key={label}
      type="button"
      aria-pressed={pressed}
      onClick={() => {
        onClick();
        setActive(0);
      }}
      className={cn(
        'rounded-full px-2.5 py-1 text-xs',
        pressed
          ? 'bg-primary font-semibold text-on-primary'
          : 'border border-border-strong bg-surface-raised text-ink',
      )}
    >
      {label}
    </Button>
  );

  const close = () => onOpenChange(false);
  const openItem = (i: { type: string; id: string; title: string; spaceId: string }) => {
    pushRecent({ type: i.type, id: i.id, title: i.title, spaceId: i.spaceId });
    close();
    void navigate(itemUrl(i));
  };
  const seeAll = () => {
    close();
    void navigate(`/s/${spaceId}/search?q=${encodeURIComponent(normalizeQuery(q.trim()))}`);
  };

  const row = (type: string, title: ReactNode, sub?: string) => (
    <>
      <KindIcon kind={type as 'task'} tile />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{title}</span>
        {sub && <span className="truncate text-xs text-muted">{sub}</span>}
      </span>
    </>
  );

  const resultOption = (r: SearchItem): Option => ({
    key: `r:${r.type}:${r.id}`,
    node: row(r.type, <Highlight text={inboxEntryLabel(r)} q={debounced} />, paletteMeta(r)),
    run: () => openItem(r),
  });
  // WSearch.dc.html: Titles, In document text (a snippet), Archived
  const titleHits = results.filter((r) => !r.archived && !r.snippet);
  const textHits = results.filter((r) => !r.archived && r.snippet);
  const archivedHits = results.filter((r) => r.archived);
  const sections: { label: string; options: Option[] }[] = typing
    ? [
        { label: 'Titles', options: titleHits.map(resultOption) },
        { label: 'In document text', options: textHits.map(resultOption) },
        { label: 'Archived', options: archivedHits.map(resultOption) },
        {
          label: 'More',
          options: searchable(q)
            ? [{ key: 'see-all', node: <span>See all results</span>, run: seeAll }]
            : [],
        },
      ]
    : [
        {
          label: 'Recent',
          options: recent.map((r) => ({
            key: `recent:${r.id}`,
            node: row(r.type, inboxEntryLabel(r)),
            run: () => openItem(r),
          })),
        },
        {
          label: 'Commands',
          options: commands.map((c) => ({
            key: `cmd:${c.id}`,
            node: <span>{c.label}</span>,
            run: () => {
              close();
              c.run();
            },
          })),
        },
      ];
  const flat = sections.flatMap((s) => s.options);
  const current = Math.min(active, Math.max(flat.length - 1, 0));

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((current + 1) % Math.max(flat.length, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((current - 1 + flat.length) % Math.max(flat.length, 1));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      flat[current]?.run();
    }
  };

  let index = -1;
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Search" className="max-w-xl">
      <TextInput
        data-palette-input=""
        role="combobox"
        aria-label="Search"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={flat[current] ? `${listId}-${current}` : undefined}
        autoFocus
        value={q}
        placeholder="Search or type a command"
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        className="w-full"
      />
      <div role="group" aria-label="Search filters" className="flex flex-wrap gap-1.5">
        {chip('All spaces', allSpaces, () => setAllSpaces(true))}
        {chip('This space', !allSpaces, () => setAllSpaces(false))}
        {paletteTypes.map(([t, label]) =>
          chip(label, types.includes(t), () =>
            setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t])),
          ),
        )}
      </div>
      <div id={listId} role="listbox" aria-label="Suggestions" className="max-h-96 overflow-y-auto">
        {sections.map((s) =>
          s.options.length === 0 ? null : (
            <div key={s.label} role="group" aria-label={s.label} className="py-1">
              <div
                aria-hidden="true"
                className="px-2 py-1 text-xs font-semibold text-muted uppercase"
              >
                {s.label}
              </div>
              {s.options.map((o) => {
                index += 1;
                const i = index;
                return (
                  <div
                    key={o.key}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === current}
                    onMouseEnter={() => setActive(i)}
                    onClick={o.run}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm',
                      i === current && 'bg-surface',
                    )}
                  >
                    {o.node}
                  </div>
                );
              })}
            </div>
          ),
        )}
        {typing && !searchable(q) && (
          <p className="px-2 py-2 text-sm text-muted">Type at least 2 characters.</p>
        )}
        {typing && searchable(debounced) && search.isSuccess && results.length === 0 && (
          <p className="px-2 py-2 text-sm text-muted">
            {allSpaces ? 'No matches.' : 'No matches in this space.'}
          </p>
        )}
        {typing && search.isError && (
          <p role="alert" className="px-2 py-2 text-sm text-danger">
            Couldn’t search. Try again.
          </p>
        )}
        {typing && search.isSuccess && !textSearched && (
          <p className="px-2 py-2 text-xs text-muted">Type 3+ characters to search document text</p>
        )}
        {typing && (
          <p className="px-2 py-2 text-center text-xs text-muted">
            Items in Trash are not searched.
          </p>
        )}
      </div>
      <p aria-hidden="true" className="flex gap-4 border-t border-border pt-2 text-xs text-muted">
        <span>↑↓ to move</span>
        <span>↵ to open</span>
        <span>Esc to close</span>
      </p>
    </Modal>
  );
}
