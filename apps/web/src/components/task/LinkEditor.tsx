import type { ItemLinksResponse } from '@organizer/shared';
import { ChevronLeft } from 'lucide-react';
import { useState } from 'react';
import { itemsOf, useAreasList, useProjectsList } from '../../api/para.ts';
import { useToggleItemLink } from '../../api/task.ts';
import { formatDate, todayLocal } from '../../lib/dates.ts';
import { Button } from '../ui/button.tsx';
import { MultiPicker } from '../ui/multi-picker.tsx';

interface Option {
  type: 'project' | 'area';
  id: string;
  title: string;
  linkId: string | null;
  /** A project's deadline (the Projects group shows "Due 14 Mar" / "Overdue"). */
  deadline?: string | null;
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
  /** The item's id (a task, or an event, document, or inbox entry with `kind`). */
  taskId: string;
  kind?: 'task' | 'event' | 'document' | 'inbox';
  links: ItemLinksResponse | undefined;
  onBack: () => void;
}) {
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
    ...itemsOf(projects.data).map((p) => ({
      type: 'project' as const,
      id: p.id,
      title: p.title,
      deadline: p.deadline,
    })),
    ...itemsOf(areas.data).map((a) => ({ type: 'area' as const, id: a.id, title: a.title })),
  ]
    .filter((o, i, all) => all.findIndex((x) => x.id === o.id) === i)
    .map((o) => ({ ...o, linkId: linked.get(o.id) ?? null }));
  const loading = projects.isPending || areas.isPending;
  const deadlines = new Map(itemsOf(projects.data).map((p) => [p.id, p.deadline]));
  const hintOf = (o: Option) => {
    const d = deadlines.get(o.id);
    if (o.type !== 'project' || !d) return undefined;
    return d < todayLocal() ? 'Overdue' : `Due ${formatDate(d)}`;
  };
  const byId = new Map(options.map((o) => [o.id, o]));
  const isOn = (o: Option) => local[o.id] ?? o.linkId !== null;
  const toggleOne = (id: string) => {
    const o = byId.get(id);
    if (!o) return;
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
  };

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
      {/* the one multi-select picker (decision 6): the links as chips, a checkbox list */}
      <MultiPicker
        label="Search projects and areas"
        placeholder="Link to project or area…"
        alwaysOpen
        loading={loading}
        empty="No projects or areas."
        selected={options.filter(isOn).map((o) => o.id)}
        options={options.map((o) => ({
          id: o.id,
          title: o.title,
          group: o.type === 'project' ? 'Projects' : 'Areas',
          hint: hintOf(o),
          disabled: o.linkId?.startsWith('pending-') ?? false,
          icon: (
            <span aria-hidden="true" className="text-xs text-on-plum-soft">
              {o.type === 'project' ? '▸' : '◆'}
            </span>
          ),
        }))}
        onToggle={(optionId) => toggleOne(optionId)}
      />
      {popover && (
        <>
          <p className="border-t border-border pt-2 text-xs text-muted">
            Links don’t move the item: it stays where it is stored. Unlinking never deletes it.
          </p>
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={onBack}>
              Done
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
