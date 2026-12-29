import type { ItemType } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import {
  CalendarDays,
  FileText,
  Folder as FolderIcon,
  FolderKanban,
  Inbox,
  Layers,
  Library,
  MoreHorizontal,
  SquareCheckBig,
} from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { itemsOf, useAreasList, useProjectsList } from '../../api/para.ts';
import { flattenTree, useFolders, type LinkTarget } from '../../api/storage.ts';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';
import { TextInput } from '../ui/field.tsx';

// Pieces shared by the storage screens: the kind icon, the row menu, "Move to…" and "Link to…".

const icons = {
  document: FileText,
  task: SquareCheckBig,
  event: CalendarDays,
  inbox: Inbox,
  folder: FolderIcon,
  project: FolderKanban,
  area: Layers,
} as const;

export const kindLabels = {
  document: 'Document',
  task: 'Task',
  event: 'Event',
  inbox: 'Inbox entry',
  folder: 'Folder',
  project: 'Project',
  area: 'Area',
} as const;

const tints = {
  document: 'bg-accent-soft text-on-accent-soft',
  task: 'bg-primary-soft text-on-primary-soft',
  event: 'bg-plum-soft text-on-plum-soft',
  inbox: 'bg-accent-soft text-on-accent-soft',
  folder: 'bg-plum-soft text-on-plum-soft',
  project: 'bg-primary-soft text-on-primary-soft',
  area: 'bg-plum-soft text-on-plum-soft',
} as const;

/** The kind's icon; `tile`: on a tinted square (the list rows of the mockups). */
export function KindIcon({ kind, tile }: { kind: keyof typeof icons | ItemType; tile?: boolean }) {
  const Icon = icons[kind];
  if (!tile) return <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />;
  return (
    <span
      aria-hidden="true"
      className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${tints[kind]}`}
    >
      <Icon className="size-4" />
    </span>
  );
}

export interface RowAction {
  label: string;
  onSelect: () => void;
}

/**
 * The row's "⋯" menu (below 768 px the hover actions are hidden and this one is shown). `extra`
 * (Change type ›, Create project / area from this…, PR 13) comes first.
 */
export function RowMenu({
  title,
  actions,
  className,
  extra,
}: {
  title: string;
  actions: RowAction[];
  className?: string;
  extra?: ReactNode;
}) {
  if (actions.length === 0 && !extra) return null;
  const item =
    'cursor-pointer rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface';
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Actions for ${title}`}
          className={className}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          className="z-50 min-w-44 rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg"
        >
          {extra}
          {actions.map((a) => (
            <Menu.Item key={a.label} className={item} onSelect={a.onSelect}>
              {a.label}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

const optionClass =
  'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus-ring';

/**
 * "Move to…": the Resources root and the folder tree (filterable); a pick moves at once. `exclude`:
 * folders that cannot be chosen (a moved folder and its subtree); `current`: the folder it is in.
 */
export function FolderPickerDialog({
  open,
  spaceId,
  what,
  exclude = [],
  current,
  onPick,
  onClose,
}: {
  open: boolean;
  spaceId: string;
  /** "“Title”" or "3 items". */
  what: string;
  exclude?: string[];
  current?: string | null;
  onPick: (folderId: string | null, title: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const folders = useFolders(spaceId, open);
  const [q, setQ] = useState('');
  const all = flattenTree(folders.data ?? []);
  // a folder under an excluded one is excluded too
  const blocked = new Set(exclude);
  for (const { folder } of all)
    if (folder.parentId && blocked.has(folder.parentId)) blocked.add(folder.id);
  const needle = q.trim().toLowerCase();
  const rows = all.filter(
    ({ folder }) => !blocked.has(folder.id) && folder.title.toLowerCase().includes(needle),
  );
  const close = () => {
    setQ('');
    onClose();
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      title={`Move ${what} to…`}
      description="Choose a folder in Resources."
    >
      <label htmlFor={id} className="sr-only">
        Filter folders
      </label>
      <TextInput
        id={id}
        value={q}
        placeholder="Filter folders"
        onChange={(e) => setQ(e.target.value)}
      />
      <ul aria-label="Folders" className="flex max-h-72 flex-col overflow-y-auto">
        {needle === '' && current !== null && (
          <li>
            {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
            <button
              type="button"
              className={optionClass}
              onClick={() => {
                close();
                onPick(null, 'Resources');
              }}
            >
              <Library aria-hidden="true" className="size-4 text-muted" />
              Resources
            </button>
          </li>
        )}
        {rows.map(({ folder, depth }) => (
          <li key={folder.id}>
            {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
            <button
              type="button"
              disabled={folder.id === current}
              className={optionClass}
              style={{ paddingLeft: `${0.5 + (needle === '' ? depth : 0) * 1.25}rem` }}
              onClick={() => {
                close();
                onPick(folder.id, folder.title);
              }}
            >
              <FolderIcon aria-hidden="true" className="size-4 text-muted" />
              {folder.title}
            </button>
          </li>
        ))}
        {folders.isPending && (
          <li aria-busy="true" className="px-2 py-1.5 text-sm text-muted">
            Loading…
          </li>
        )}
        {folders.isSuccess && rows.length === 0 && needle !== '' && (
          <li className="px-2 py-1.5 text-sm text-muted">No folder matches.</li>
        )}
      </ul>
      <div className="flex justify-end">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}

/** "Link to…": an active project or an area; the items go to Resources and are linked to it. */
export function LinkToDialog({
  open,
  spaceId,
  what,
  onPick,
  onClose,
  file = false,
}: {
  open: boolean;
  spaceId: string;
  what: string;
  onPick: (target: LinkTarget) => void;
  onClose: () => void;
  /** "Link & file" (PA-02 c4): also moves the item to the Resources root. */
  file?: boolean;
}) {
  const id = useId();
  const projects = useProjectsList(
    spaceId,
    { status: 'active', sort: 'title', order: 'asc' },
    open,
  );
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, open);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const match = (t: string) => t.toLowerCase().includes(needle);
  const groups = [
    {
      label: 'Projects',
      type: 'project' as const,
      rows: itemsOf(projects.data).filter((p) => match(p.title)),
    },
    {
      label: 'Areas',
      type: 'area' as const,
      rows: itemsOf(areas.data).filter((a) => match(a.title)),
    },
  ];
  const close = () => {
    setQ('');
    onClose();
  };
  const loading = projects.isPending || areas.isPending;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      title={file ? `Link & file ${what}` : `Link ${what} to…`}
      description={
        file
          ? 'It is linked to the project or area and moves to Resources.'
          : 'It is linked to the project or area and stays where it is.'
      }
    >
      <label htmlFor={id} className="sr-only">
        Filter projects and areas
      </label>
      <TextInput
        id={id}
        value={q}
        placeholder="Filter projects and areas"
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
        {groups.map((g) => (
          <section key={g.type} aria-label={g.label}>
            <h3 className="px-2 text-xs font-semibold text-muted uppercase">{g.label}</h3>
            {g.rows.length === 0 ? (
              <p className="px-2 py-1 text-sm text-muted">
                {loading ? 'Loading…' : `No ${g.label.toLowerCase()}.`}
              </p>
            ) : (
              <ul>
                {g.rows.map((r) => (
                  <li key={r.id}>
                    {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
                    <button
                      type="button"
                      className={optionClass}
                      onClick={() => {
                        close();
                        onPick({ type: g.type, id: r.id, title: r.title });
                      }}
                    >
                      <KindIcon kind={g.type} />
                      {r.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      <div className="flex justify-end">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}

/** A one-field dialog (new folder, rename): Enter or the button saves; 1–200 characters. */
export function NameDialog({
  open,
  title,
  label,
  initial = '',
  submitLabel,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  label: string;
  initial?: string;
  submitLabel: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const [seen, setSeen] = useState({ open, initial });
  if (seen.open !== open || seen.initial !== initial) {
    setSeen({ open, initial });
    if (open) setName(initial);
  }
  const t = name.trim();
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={title}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (t === '' || t.length > 200) return;
          onSubmit(t);
        }}
      >
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <TextInput
          id={id}
          value={name}
          maxLength={200}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={t === ''}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
