import { MultiPicker } from './ui/multi-picker.tsx';
import {
  Area,
  Project,
  type AreaListEntry,
  type LinkedItemsAction,
  type ProjectListEntry,
} from '@organizer/shared';
import { useId, useState, type FormEvent } from 'react';
import { useMe } from '../api/hooks.ts';
import {
  conflictOf,
  LinkUpdateError,
  itemsOf,
  useArchiveContainer,
  useArchivePreview,
  useAreaLinks,
  useAreasList,
  useCreateContainer,
  useMembers,
  useProjectLinks,
  useProjectsList,
  useUpdateContainer,
  useUpdateContainerLinks,
  type ContainerKind,
  type UpdateInput,
} from '../api/para.ts';
import { showToast } from '../lib/toast.ts';
import { Button } from './ui/button.tsx';
import { Modal } from './ui/dialog.tsx';
import { Radio, TextArea, TextInput } from './ui/field.tsx';
import { DatePicker } from './ui/date-picker.tsx';

type Editable = (ProjectListEntry | AreaListEntry) & { deadline?: string | null };

interface Base {
  version: number;
  title: string;
  description: string;
  deadline: string | null;
}

const baseOf = (o: Editable | Project | Area): Base => ({
  version: o.version,
  title: o.title,
  description: o.description,
  deadline: 'deadline' in o ? (o.deadline ?? null) : null,
});

/** The name shown in "Updated by <name>" (a member, me, or a neutral fallback). */
export function useUserName(spaceId: string, enabled = true) {
  const me = useMe();
  const members = useMembers(spaceId, enabled);
  return (userId: string | null): string => {
    if (userId && userId === me.data?.id) return 'you in another window';
    return members.data?.find((m) => m.userId === userId)?.name ?? 'someone else';
  };
}

/**
 * Create or edit a project or area (decision 4): title (required, ≤ 200), description, deadline and
 * linked areas (projects). Edit sends only the changed fields with `baseVersion`; a 409 conflict keeps
 * the dialog open with the fresh values and shows "Updated by <name> — your change was not applied".
 */
export function ContainerDialog({
  kind,
  spaceId,
  open,
  onOpenChange,
  editing,
  withTitle = true,
  defaultDeadline,
}: {
  kind: ContainerKind;
  spaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing?: Editable | null;
  /** False: the title is edited in place (the project or area page); the dialog edits the rest. */
  withTitle?: boolean;
  /** Pre-filled deadline when creating a new project (e.g. Agenda's + button). */
  defaultDeadline?: string;
}) {
  const isProject = kind === 'project';
  const editId = editing?.id ?? null;
  const links = useProjectLinks(spaceId, isProject && open ? editId : null);
  const noun = isProject ? 'project' : 'area';
  const waitingLinks = isProject && editId !== null && !links.data;
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? (withTitle ? `Edit ${noun}` : `Edit ${noun} details`) : `New ${noun}`}
    >
      {waitingLinks ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : (
        <ContainerForm
          key={editId ?? 'new'}
          kind={kind}
          spaceId={spaceId}
          editing={editing ?? null}
          withTitle={withTitle || !editing}
          defaultDeadline={defaultDeadline}
          linkedAreas={links.data?.areas}
          onRefetchLinks={() => void links.refetch()}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Modal>
  );
}

/** The fields of the dialog; mounted each time the dialog opens, so it starts from the object. */
function ContainerForm({
  kind,
  spaceId,
  editing,
  linkedAreas,
  onRefetchLinks,
  onClose,
  withTitle,
  defaultDeadline,
}: {
  kind: ContainerKind;
  spaceId: string;
  editing: Editable | null;
  withTitle: boolean;
  defaultDeadline?: string;
  linkedAreas: { id: string; linkId: string }[] | undefined;
  onRefetchLinks: () => void;
  onClose: () => void;
}) {
  const ids = useId();
  const isProject = kind === 'project';
  const create = useCreateContainer(spaceId, kind);
  const update = useUpdateContainer(spaceId, kind, editing?.id ?? '');
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, isProject);
  const nameOf = useUserName(spaceId);

  const initial = editing ? baseOf(editing) : null;
  const [base, setBase] = useState<Base | null>(initial);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [deadline, setDeadline] = useState(initial?.deadline ?? defaultDeadline ?? '');
  const [areaIds, setAreaIds] = useState<string[]>(() =>
    linkedAreas
      ? linkedAreas.map((a) => a.id)
      : editing && 'areas' in editing
        ? (editing.areas ?? []).map((a) => a.id)
        : [],
  );
  const [error, setError] = useState<string | null>(null);

  const pending = create.isPending || update.isPending;
  const noun = isProject ? 'project' : 'area';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (withTitle && (t.length < 1 || t.length > 200)) {
      setError('Enter a title of 1 to 200 characters.');
      return;
    }
    setError(null);
    const dl = deadline === '' ? null : deadline;
    if (!editing || !base) {
      create.mutate(
        { title: t, description, deadline: isProject ? dl : undefined, areaIds },
        {
          onSuccess: onClose,
          onError: () => setError(`Couldn’t create the ${noun}. Try again.`),
        },
      );
      return;
    }
    const changes: UpdateInput['changes'] = {};
    if (withTitle && t !== base.title) changes.title = t;
    if (description !== base.description) changes.description = description;
    if (isProject && dl !== base.deadline) changes.deadline = dl;
    const linked = linkedAreas ?? [];
    const input: UpdateInput = {
      baseVersion: base.version,
      changes,
      addAreaIds: isProject ? areaIds.filter((id) => !linked.some((l) => l.id === id)) : [],
      removeLinkIds: isProject
        ? linked.filter((l) => !areaIds.includes(l.id)).map((l) => l.linkId)
        : [],
    };
    update.mutate(input, {
      onSuccess: onClose,
      onError: (err) => {
        if (err instanceof LinkUpdateError) {
          // the fields are saved: the next save starts from the new version
          if (err.saved) setBase(baseOf(err.saved));
          onRefetchLinks();
          setError('Saved, but the areas couldn’t be updated. Try again.');
          return;
        }
        const conflict = conflictOf(err, isProject ? Project : Area);
        if (!conflict) {
          setError('Couldn’t save. Try again.');
          return;
        }
        const fresh = baseOf(conflict.current);
        setBase(fresh);
        setTitle(fresh.title);
        setDescription(fresh.description);
        setDeadline(fresh.deadline ?? '');
        onRefetchLinks();
        showToast(
          `Updated by ${nameOf(conflict.current.updatedBy)} — your change was not applied`,
          {
            tone: 'error',
          },
        );
      },
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      {withTitle && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-title`} className="text-sm font-medium">
            Title
          </label>
          <TextInput
            id={`${ids}-title`}
            value={title}
            maxLength={200}
            required
            autoFocus
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${ids}-error` : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-description`} className="text-sm font-medium">
          Description
        </label>
        <TextArea
          id={`${ids}-description`}
          rows={3}
          maxLength={10000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      {isProject && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-deadline`} className="text-sm font-medium">
            Deadline
          </label>
          <DatePicker id={`${ids}-deadline`} value={deadline} onValueChange={setDeadline} />
        </div>
      )}
      {isProject && (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium" aria-hidden="true">
            Areas
          </span>
          {/* the one multi-select picker of projects and areas (decision 6, PR 13) */}
          <MultiPicker
            label="Areas"
            placeholder="Search areas"
            options={itemsOf(areas.data).map((a) => ({ id: a.id, title: a.title }))}
            selected={areaIds}
            loading={areas.isPending}
            empty="No areas yet."
            onToggle={(id, on) =>
              setAreaIds((old) => (on ? [...old, id] : old.filter((x) => x !== id)))
            }
          />
        </div>
      )}
      {error && (
        <p id={`${ids}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {editing ? 'Save' : `Create ${noun}`}
        </Button>
      </div>
    </form>
  );
}

/**
 * Archive confirmation (decision 4): when linked items would be left without another active project
 * or area (`archive-preview` `unique`), choose keep in Resources, archive them too or move them to the
 * Inbox.
 */
export function ArchiveDialog({
  kind,
  spaceId,
  target,
  onClose,
  onArchived,
}: {
  kind: ContainerKind;
  spaceId: string;
  target: { id: string; title: string; version: number } | null;
  onClose: () => void;
  /** Called once the archive was sent (a page leaves for the list). */
  onArchived?: () => void;
}) {
  const preview = useArchivePreview(kind, target?.id ?? null);
  const archive = useArchiveContainer(spaceId, kind);
  const [choice, setChoice] = useState<{ id: string | undefined; value: LinkedItemsAction }>({
    id: undefined,
    value: 'keep',
  });
  // a new target starts with "keep"
  const chosen = choice.id === target?.id ? choice.value : 'keep';
  const close = () => {
    setChoice({ id: undefined, value: 'keep' });
    onClose();
  };
  const unique = preview.data?.unique ?? 0;
  const noun = kind === 'project' ? 'project' : 'area';
  const options: { value: LinkedItemsAction; label: string }[] = [
    { value: 'keep', label: 'Keep them in Resources' },
    { value: 'archive', label: 'Archive them too' },
    { value: 'inbox', label: 'Move them to the Inbox' },
  ];
  return (
    <Modal
      open={target !== null}
      onOpenChange={(o) => !o && close()}
      title={`Archive ${noun}?`}
      description={`“${target?.title ?? ''}” becomes read only and is hidden from your lists. You can unarchive it from the Archive.`}
    >
      {preview.isPending ? (
        <p className="text-sm text-muted" aria-busy="true">
          Checking linked items…
        </p>
      ) : unique > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm">
            {unique === 1
              ? '1 linked item is not linked anywhere else.'
              : `${unique} linked items are not linked anywhere else.`}
          </legend>
          {options.map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-sm">
              <Radio
                name="linked-items"
                value={o.value}
                checked={chosen === o.value}
                onChange={() => setChoice({ id: target?.id, value: o.value })}
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={preview.isPending}
          onClick={() => {
            if (!target) return;
            archive.mutate({
              id: target.id,
              baseVersion: target.version,
              linkedItems: unique > 0 ? chosen : 'keep',
            });
            close();
            onArchived?.();
          }}
        >
          Archive
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Quick Project ↔ Area linking dialog (with inline creation of new projects or areas).
 */
export function LinkContainersDialog({
  kind,
  spaceId,
  target,
  onClose,
}: {
  kind: ContainerKind;
  spaceId: string;
  target: { id: string; title: string } | null;
  onClose: () => void;
}) {
  const isProject = kind === 'project';
  const targetId = target?.id ?? null;
  const projectLinks = useProjectLinks(spaceId, isProject ? targetId : null);
  const areaLinks = useAreaLinks(spaceId, !isProject ? targetId : null);
  const linked = isProject ? projectLinks.data?.areas : areaLinks.data?.projects;
  const loadingLinks = targetId !== null && linked === undefined;
  return (
    <Modal
      open={target !== null}
      onOpenChange={(o) => !o && onClose()}
      title={
        target
          ? isProject
            ? `Link areas to “${target.title}”`
            : `Link projects to “${target.title}”`
          : ''
      }
    >
      {loadingLinks || !target ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : (
        <LinkContainersForm
          key={target.id}
          kind={kind}
          spaceId={spaceId}
          target={target}
          linked={linked ?? []}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function LinkContainersForm({
  kind,
  spaceId,
  target,
  linked,
  onClose,
}: {
  kind: ContainerKind;
  spaceId: string;
  target: { id: string; title: string };
  linked: { id: string; title: string; linkId: string }[];
  onClose: () => void;
}) {
  const isProject = kind === 'project';
  const targetKind: ContainerKind = isProject ? 'area' : 'project';
  const targetLabel = isProject ? 'Areas' : 'Projects';
  const targetNoun = isProject ? 'area' : 'project';
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, isProject);
  const projects = useProjectsList(
    spaceId,
    { status: 'active', sort: 'title', order: 'asc' },
    !isProject,
  );
  const list = isProject ? areas : projects;
  const createTarget = useCreateContainer(spaceId, targetKind);
  const updateLinks = useUpdateContainerLinks(spaceId, kind, target.id);

  const [selected, setSelected] = useState<string[]>(() => linked.map((l) => l.id));
  const [created, setCreated] = useState<{ id: string; title: string }[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [error, setError] = useState<string | null>(null);

  const existing = itemsOf<{ id: string; title: string }>(list.data);
  const byId = new Map<string, { id: string; title: string }>();
  for (const item of existing) byId.set(item.id, item);
  for (const item of linked) if (!byId.has(item.id)) byId.set(item.id, item);
  for (const item of created) if (!byId.has(item.id)) byId.set(item.id, item);
  const options = [...byId.values()].map((o) => ({ id: o.id, title: o.title }));

  const createInline = () => {
    const t = newTitle.trim();
    if (t.length < 1 || t.length > 200) {
      setError('Enter a title of 1 to 200 characters.');
      return;
    }
    setError(null);
    createTarget.mutate(
      { title: t, description: '' },
      {
        onSuccess: (res) => {
          setCreated((prev) => [...prev, { id: res.id, title: res.title }]);
          setSelected((prev) => (prev.includes(res.id) ? prev : [...prev, res.id]));
          setNewTitle('');
        },
        onError: () => setError(`Couldn’t create the ${targetNoun}. Try again.`),
      },
    );
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const addIds = selected.filter((id) => !linked.some((l) => l.id === id));
    const removeLinkIds = linked.filter((l) => !selected.includes(l.id)).map((l) => l.linkId);
    if (addIds.length === 0 && removeLinkIds.length === 0) {
      onClose();
      return;
    }
    updateLinks.mutate(
      { addIds, removeLinkIds },
      {
        onSuccess: onClose,
        onError: () =>
          setError(`Couldn’t update the linked ${targetLabel.toLowerCase()}. Try again.`),
      },
    );
  };

  const busy = createTarget.isPending || updateLinks.isPending;

  return (
    <form onSubmit={save} className="flex flex-col gap-4" noValidate>
      <MultiPicker
        label={targetLabel}
        options={options}
        selected={selected}
        alwaysOpen
        loading={list.isPending}
        empty={`No ${targetLabel.toLowerCase()} yet.`}
        onToggle={(id, on) =>
          setSelected((prev) => (on ? [...prev, id] : prev.filter((x) => x !== id)))
        }
      />
      <div className="flex items-center gap-2">
        <TextInput
          aria-label={`New ${targetNoun} name`}
          placeholder={`New ${targetNoun}…`}
          value={newTitle}
          maxLength={200}
          disabled={busy}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              createInline();
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          disabled={busy || newTitle.trim().length === 0}
          onClick={createInline}
        >
          Add {targetNoun}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}
