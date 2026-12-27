import type { ItemLinksResponse } from '@organizer/shared';
import { ChevronLeft } from 'lucide-react';
import { useId, useState } from 'react';
import { itemsOf, useAreasList, useProjectsList } from '../../api/para.ts';
import { useToggleItemLink } from '../../api/task.ts';
import { Button } from '../ui/button.tsx';

interface Option {
  type: 'project' | 'area';
  id: string;
  title: string;
  linkId: string | null;
}

/**
 * The link editor inside the task and event panels (LK-*): the space's active projects and areas with a search,
 * the current links on top, a checkbox each; every change is applied at once (link / unlink).
 */
export function LinkEditor({
  spaceId,
  taskId,
  kind = 'task',
  links,
  onBack,
  popover = false,
}: {
  /** Inside an anchored popover (the sheet): no "‹ Back" bar; a "Done" button closes it. */
  popover?: boolean;
  spaceId: string;
  /** The item's id (a task, or an event or document with `kind`). */
  taskId: string;
  kind?: 'task' | 'event' | 'document';
  links: ItemLinksResponse | undefined;
  onBack: () => void;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  // the checkbox flips in the click's own event (the cached links change a tick later)
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const projects = useProjectsList(spaceId, { status: 'active', sort: 'title', order: 'asc' });
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' });
  const toggle = useToggleItemLink(spaceId, kind, taskId);
  const linked = new Map<string, string>();
  for (const l of [...(links?.projects ?? []), ...(links?.areas ?? [])]) linked.set(l.id, l.linkId);

  const options: Option[] = [
    ...(links?.projects ?? []).map((p) => ({ type: 'project' as const, id: p.id, title: p.title })),
    ...(links?.areas ?? []).map((a) => ({ type: 'area' as const, id: a.id, title: a.title })),
    ...itemsOf(projects.data).map((p) => ({ type: 'project' as const, id: p.id, title: p.title })),
    ...itemsOf(areas.data).map((a) => ({ type: 'area' as const, id: a.id, title: a.title })),
  ]
    .filter((o, i, all) => all.findIndex((x) => x.id === o.id) === i)
    .map((o) => ({ ...o, linkId: linked.get(o.id) ?? null }));
  const needle = q.trim().toLowerCase();
  const shown = options.filter((o) => needle === '' || o.title.toLowerCase().includes(needle));
  const current = shown.filter((o) => o.linkId !== null);
  const others = shown.filter((o) => o.linkId === null);
  const loading = projects.isPending || areas.isPending;

  const row = (o: Option) => (
    <li key={`${o.type}-${o.id}`}>
      <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={local[o.id] ?? o.linkId !== null}
          disabled={o.linkId?.startsWith('pending-') ?? false}
          onChange={() => {
            setLocal((l) => ({ ...l, [o.id]: o.linkId === null }));
            toggle.mutate(
              { owner: { type: o.type, id: o.id }, title: o.title, linkId: o.linkId },
              {
                onSettled: () =>
                  setLocal((l) => {
                    const next = { ...l };
                    delete next[o.id];
                    return next;
                  }),
              },
            );
          }}
        />
        <span className="min-w-0 flex-1 truncate">{o.title}</span>
        <span className="text-xs text-muted">{o.type === 'project' ? 'Project' : 'Area'}</span>
      </label>
    </li>
  );

  return (
    <section aria-label="Links" className="flex flex-col gap-4">
      {popover ? (
        <h3 className="text-[15px] font-semibold">Links</h3>
      ) : (
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ChevronLeft aria-hidden="true" />
            Back
          </Button>
          <h2 className="font-heading text-lg font-semibold text-heading">Links</h2>
        </div>
      )}
      <label htmlFor={id} className="sr-only">
        Search projects and areas
      </label>
      <input
        id={id}
        type="search"
        value={q}
        placeholder="Search projects and areas"
        onChange={(e) => setQ(e.target.value)}
        className="h-9 rounded-lg border border-border-strong bg-surface-raised px-3 text-sm text-ink"
      />
      {current.length > 0 && (
        <section aria-label="Linked">
          <h3 className="mb-1 text-xs font-medium text-muted uppercase">Linked</h3>
          <ul className="flex flex-col">{current.map(row)}</ul>
        </section>
      )}
      <section aria-label="Not linked">
        {current.length > 0 && (
          <h3 className="mb-1 text-xs font-medium text-muted uppercase">Not linked</h3>
        )}
        {loading ? (
          <p aria-busy="true" className="text-sm text-muted">
            Loading…
          </p>
        ) : others.length === 0 ? (
          <p className="text-sm text-muted">
            {needle ? 'Nothing matches.' : 'No other projects or areas.'}
          </p>
        ) : (
          <ul className="flex flex-col">{others.map(row)}</ul>
        )}
      </section>
      {popover && (
        <>
          <p className="border-t border-border pt-2 text-xs text-muted">
            Links don’t move the item: it stays where it is stored. Unlinking never deletes it.
          </p>
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={onBack}>
              Done
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
