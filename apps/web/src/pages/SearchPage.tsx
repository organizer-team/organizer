import { rowTap, rowTarget } from '../components/ui/row.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { cn } from '../lib/utils.ts';
import { inboxEntryLabel } from '@organizer/shared';
import type { SearchItem } from '@organizer/shared';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { itemsOf } from '../api/para.ts';
import { itemUrl, normalizeQuery, searchable, useSearch } from '../api/people.ts';
import { Highlight, useDebounced } from '../components/search/SearchPalette.tsx';
import { LoadMore } from '../components/SortableList.tsx';
import { KindIcon } from '../components/storage/pickers.tsx';
import { Button } from '../components/ui/button.tsx';
import { pushRecent } from '../lib/recent.ts';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';
import { SearchInput } from '../components/ui/field.tsx';

// Search results (SR-*, NV-05): the query in the URL (`?q=`), type and place filters, "All spaces",
// cursor loading and the hint when document text was not searched.

type TypeFilter = 'task' | 'document' | 'event' | 'project' | 'area';
type PlaceFilter = 'inbox' | 'resources' | 'archive';
const typeLabels: Record<TypeFilter, string> = {
  task: 'Tasks',
  document: 'Documents',
  event: 'Events',
  project: 'Projects',
  area: 'Areas',
};
const placeLabels: Record<PlaceFilter, string> = {
  inbox: 'Inbox',
  resources: 'Resources',
  archive: 'Archive',
};

/**
 * Where a result lives: archived → Archive; else its `home` (`inbox`, `resources`: folders and items
 * in Resources, the root included); tasks in Tasks, events in Calendar, projects and areas → none.
 */
export function placeOf(r: SearchItem): PlaceFilter | null {
  if (r.archived) return 'archive';
  if (r.home === 'inbox' || r.home === 'resources') return r.home;
  return null;
}

/** The results that pass the filters (none chosen in a group: that group lets everything through). */
export function filterResults(
  items: SearchItem[],
  f: { types: Set<TypeFilter>; places: Set<PlaceFilter>; allSpaces: boolean; spaceId: string },
): SearchItem[] {
  return items.filter((r) => {
    if (!f.allSpaces && r.spaceId !== f.spaceId) return false;
    if (f.types.size > 0 && !f.types.has(r.type as TypeFilter)) return false;
    if (f.places.size > 0) {
      const p = placeOf(r);
      if (!p || !f.places.has(p)) return false;
    }
    return true;
  });
}

function toggle<T>(set: Set<T>, v: T): Set<T> {
  const next = new Set(set);
  if (next.has(v)) next.delete(v);
  else next.add(v);
  return next;
}

export function SearchPage() {
  useDocumentTitle('Search');
  const { spaceId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 300);
  useEffect(() => {
    const n = normalizeQuery(debounced);
    if (n !== q) setParams(n ? { q: n } : {}, { replace: true });
    // only a new typed value updates the URL
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const [types, setTypes] = useState<Set<TypeFilter>>(new Set());
  const [places, setPlaces] = useState<Set<PlaceFilter>>(new Set());
  const [allSpaces, setAllSpaces] = useState(false);
  const search = useSearch(q, spaceId);
  const items = filterResults(itemsOf<SearchItem>(search.data), {
    types,
    places,
    allSpaces,
    spaceId,
  });
  const textSearched = search.data?.pages[0]?.textSearched ?? true;
  // the filters work on loaded pages: when they hide a whole page, load a few more by themselves
  const pagesLoaded = search.data?.pages.length ?? 0;
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = search;
  // a failed page stops every automatic load (no request loop) until Retry
  useEffect(() => {
    if (
      items.length === 0 &&
      hasNextPage &&
      !isFetchingNextPage &&
      !isFetchNextPageError &&
      pagesLoaded < 5
    )
      void fetchNextPage();
  }, [
    items.length,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    pagesLoaded,
    fetchNextPage,
  ]);

  const chip = (label: string, on: boolean, onClick: () => void) => (
    <Button
      key={label}
      size="sm"
      variant={on ? 'secondary' : 'ghost'}
      aria-pressed={on}
      onClick={onClick}
    >
      {label}
    </Button>
  );

  return (
    <Page width="wide">
      <PageHeader title="Search" />
      <label className="flex max-w-xl flex-col gap-1 text-sm">
        <span className="sr-only">Search</span>
        <SearchInput
          aria-label="Search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search titles and document text"
        />
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-1">
        <div role="group" aria-label="Types" className="flex flex-wrap gap-1">
          {(Object.keys(typeLabels) as TypeFilter[]).map((t) =>
            chip(typeLabels[t], types.has(t), () => setTypes(toggle(types, t))),
          )}
        </div>
        <span aria-hidden="true" className="mx-2 h-5 w-px bg-border" />
        <div role="group" aria-label="Places" className="flex flex-wrap gap-1">
          {(Object.keys(placeLabels) as PlaceFilter[]).map((p) =>
            chip(placeLabels[p], places.has(p), () => setPlaces(toggle(places, p))),
          )}
        </div>
        <span aria-hidden="true" className="mx-2 h-5 w-px bg-border" />
        {chip('All spaces', allSpaces, () => setAllSpaces(!allSpaces))}
      </div>
      {search.isSuccess && !textSearched && (
        <p className="mt-3 text-sm text-muted">Type 3+ characters to search document text</p>
      )}
      <section aria-label="Search results" className="mt-4">
        {!searchable(q) ? (
          <p className="px-4 py-2 text-muted">Type at least 2 characters to search.</p>
        ) : search.isPending ? (
          <p aria-busy="true" className="py-8 text-center text-muted">
            Searching…
          </p>
        ) : search.isError && !isFetchNextPageError ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <p>Couldn’t search.</p>
            <Button variant="secondary" onClick={() => void search.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="rounded-xl border border-border-card bg-surface-raised px-6 py-12 text-center text-muted">
            {search.hasNextPage ? 'No results on the pages loaded so far.' : 'No results.'}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
            {items.map((r) => (
              <li
                key={`${r.type}:${r.id}`}
                className={cn('flex items-start gap-3 px-4 py-2.5', rowTap)}
              >
                <span>
                  <KindIcon kind={r.type} tile />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <Link
                    to={itemUrl(r)}
                    onClick={() =>
                      pushRecent({ type: r.type, id: r.id, title: r.title, spaceId: r.spaceId })
                    }
                    className={cn('truncate text-[15px] text-ink hover:underline', rowTarget)}
                  >
                    <Highlight text={inboxEntryLabel(r)} q={q} />
                  </Link>
                  <span className="truncate text-xs text-muted">
                    {[
                      allSpaces ? r.spaceName : '',
                      ...r.homePath.map((h) => h.title),
                      r.archived ? 'Archived' : '',
                    ]
                      .filter(Boolean)
                      .join(' › ')}
                  </span>
                  {r.snippet && (
                    <span className="mt-1 text-xs text-muted">
                      {r.snippet.text.slice(0, r.snippet.match[0])}
                      <mark className="rounded-sm bg-transparent font-semibold text-primary">
                        {r.snippet.text.slice(r.snippet.match[0], r.snippet.match[1])}
                      </mark>
                      {r.snippet.text.slice(r.snippet.match[1])}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {isFetchNextPageError && !isFetchingNextPage ? (
          <div role="alert" className="mt-4 flex items-center justify-center gap-3 text-sm">
            <span>Couldn’t load more</span>
            <Button variant="secondary" size="sm" onClick={() => void fetchNextPage()}>
              Retry
            </Button>
          </div>
        ) : (
          <LoadMore
            hasMore={search.hasNextPage}
            loading={search.isFetchingNextPage}
            onLoad={() => void search.fetchNextPage()}
          />
        )}
      </section>
    </Page>
  );
}
