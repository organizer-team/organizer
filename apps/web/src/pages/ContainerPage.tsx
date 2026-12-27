import type { LinkedItem } from '@organizer/shared';
import { generateKeyBetween } from 'fractional-indexing';
import { CalendarDays, FileText, Link2, Plus } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  useArea,
  useLinkProjectArea,
  useProject,
  useProjectStatus,
  useQuickAdd,
  useReorderLink,
  type QuickAddKind,
} from '../api/pages.ts';
import {
  itemsOf,
  useAreaLinks,
  useAreasList,
  useDeleteContainer,
  useProjectLinks,
  useProjectsList,
  type ContainerKind,
} from '../api/para.ts';
import { documentPath, useCreateDocument } from '../api/documents.ts';
import { isNotFound, useSetTaskStatus, useUnlinkTask } from '../api/task.ts';
import { useQuickCheck } from '../api/tasks.ts';
import { ArchiveDialog, ContainerDialog } from '../components/ContainerDialogs.tsx';
import { AskDateDialog } from '../components/task/AskDateDialog.tsx';
import { ContainerUnavailable } from '../components/storage/Unavailable.tsx';
import { eventPanelUrl, PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import { SortableList } from '../components/SortableList.tsx';
import { Button } from '../components/ui/button.tsx';
import { Modal } from '../components/ui/dialog.tsx';
import { deviceTimeZone, todayLocal } from '../lib/dates.ts';
import { useCanEdit } from '../lib/role.ts';
import { showUpdateFailed } from '../lib/toast.ts';
import { cn } from '../lib/utils.ts';
import { DeadlineBadge, EntryMenu } from './ContainersPage.tsx';
import { PageHeader } from './PageHeader.tsx';
import { TaskRowMenu } from './TasksPage.tsx';

// The project page (decision 3) and the area page (decision 2).

export function ProjectPage() {
  return <ContainerPage kind="project" />;
}

export function AreaPage() {
  return <ContainerPage kind="area" />;
}

const chip =
  'flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs hover:border-border-strong';

function ContainerPage({ kind }: { kind: ContainerKind }) {
  const { spaceId = '', id = '' } = useParams();
  const base = `/s/${spaceId}/${kind === 'project' ? 'projects' : 'areas'}/${id}`;
  return (
    <PanelLayout base={base} owner={{ type: kind, id }}>
      <ContainerContent kind={kind} base={base} />
    </PanelLayout>
  );
}

function ContainerContent({ kind, base }: { kind: ContainerKind; base: string }) {
  const { spaceId = '', id = '' } = useParams();
  const navigate = useNavigate();
  const isProject = kind === 'project';
  const noun = isProject ? 'project' : 'area';
  const listPath = `/s/${spaceId}/${isProject ? 'projects' : 'areas'}`;
  const projectQ = useProject(isProject ? id : '');
  const areaQ = useArea(isProject ? '' : id);
  const objectQ = isProject ? projectQ : areaQ;
  const projectLinks = useProjectLinks(spaceId, isProject ? id : null);
  const areaLinks = useAreaLinks(spaceId, isProject ? null : id);
  const links = isProject ? projectLinks : areaLinks;
  const canEdit = useCanEdit(spaceId);
  const status = useProjectStatus(spaceId, id);
  const remove = useDeleteContainer(spaceId, kind);
  const reorder = useReorderLink(spaceId, { type: kind, id });
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [linking, setLinking] = useState(false);
  const quick = useQuickCheck(spaceId);
  const setStatus = useSetTaskStatus(spaceId);
  const unlink = useUnlinkTask(spaceId, { type: kind, id });
  const panelLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const createDocument = useCreateDocument(spaceId);

  if (objectQ.isPending) {
    return (
      <p aria-busy="true" className="py-8 text-center text-muted">
        Loading…
      </p>
    );
  }
  if (objectQ.isError && isNotFound(objectQ.error))
    return (
      <ContainerUnavailable
        id={id}
        noun={noun}
        back={{ to: listPath, label: isProject ? 'Go to Projects' : 'Go to Areas' }}
      />
    );
  if (objectQ.isError || !objectQ.data) {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-center">
        <p>Couldn’t load this {noun}.</p>
        <Button variant="outline" onClick={() => void objectQ.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  const object = objectQ.data;
  const project = isProject ? projectQ.data : undefined;
  const items: LinkedItem[] = links.data?.items ?? [];
  const tasks = items.filter((i) => i.type === 'task');
  const docs = items.filter((i) => i.type === 'document');
  const events = items.filter((i) => i.type === 'event');
  const linkedAreas = projectLinks.data?.areas ?? [];
  const linkedProjects = areaLinks.data?.projects ?? [];

  // The checkbox of a linked task: the same rules as on Tasks; it ticks at once while the task is read
  // in the background for its repeat fields (a routine completes, "Ask me" picks the date first).
  const onCheck = (item: LinkedItem) =>
    void quick.check({
      id: item.id,
      title: item.title,
      status: item.status ?? 'todo',
      done: item.status === 'done',
      version: item.version,
    });

  const onMoveTask = (taskId: string, toIndex: number) => {
    const moving = tasks.find((t) => t.id === taskId);
    const rest = tasks.filter((t) => t.id !== taskId);
    if (!moving) return;
    try {
      const position = generateKeyBetween(
        rest[toIndex - 1]?.position ?? null,
        rest[toIndex]?.position ?? null,
      );
      reorder.mutate({ linkId: moving.linkId, position });
    } catch {
      showUpdateFailed();
    }
  };

  return (
    <>
      <PageHeader
        title={object.title}
        before={
          <nav aria-label="Breadcrumb" className="mb-2 text-sm text-muted">
            <Link to={listPath} className="hover:underline">
              {isProject ? 'Projects' : 'Areas'}
            </Link>
            <span aria-hidden="true"> / </span>
            <span aria-current="page">{object.title}</span>
          </nav>
        }
        actions={
          canEdit && (
            <div className="flex items-center gap-2">
              {project && (
                <Button
                  variant="outline"
                  disabled={status.isPending}
                  onClick={() =>
                    status.mutate({
                      action: project.status === 'active' ? 'complete' : 'reopen',
                      baseVersion: project.version,
                    })
                  }
                >
                  {project.status === 'active' ? 'Complete' : 'Reopen'}
                </Button>
              )}
              <EntryMenu
                title={object.title}
                onEdit={() => setEditing(true)}
                onArchive={() => setArchiving(true)}
                onDelete={() => {
                  remove.mutate(object.id);
                  void navigate(listPath);
                }}
              />
            </div>
          )
        }
      >
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="rounded-full bg-plum-soft px-2.5 py-1 text-[13px] text-on-plum-soft">
            {project ? (project.status === 'active' ? 'Active' : 'Completed') : 'Area · ongoing'}
          </span>
          {project && <DeadlineBadge deadline={project.deadline} />}
        </div>
        {object.description && <p className="mt-2 max-w-prose text-muted">{object.description}</p>}
      </PageHeader>

      <section aria-label={isProject ? 'Areas' : 'Projects'}>
        <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">
          {isProject ? 'Areas' : 'Projects'}
        </h2>
        <ul className="flex flex-wrap items-center gap-1.5">
          {isProject
            ? linkedAreas.map((a) => (
                <li key={a.linkId}>
                  <Link to={`/s/${spaceId}/areas/${a.id}`} className={chip}>
                    {a.title}
                  </Link>
                </li>
              ))
            : linkedProjects.map((p) => (
                <li key={p.linkId}>
                  <Link to={`/s/${spaceId}/projects/${p.id}`} className={chip}>
                    {p.title}
                    {p.status === 'completed' && <span className="text-muted">· Completed</span>}
                  </Link>
                </li>
              ))}
          {canEdit && (
            <li>
              <Button variant="ghost" size="sm" onClick={() => setLinking(true)}>
                <Link2 aria-hidden="true" />
                {isProject ? 'Link area' : 'Link project'}
              </Button>
            </li>
          )}
        </ul>
      </section>

      <p className="mt-6 text-xs text-muted">
        New items here are stored in Resources and linked to this {noun}.
      </p>
      <div className="mt-2 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <ItemSection
          title="Tasks"
          kind="task"
          spaceId={spaceId}
          owner={{ type: kind, id }}
          canEdit={canEdit}
          count={tasks.length}
          add={
            <QuickAddTask
              spaceId={spaceId}
              defaults={{ linkTo: [{ type: kind, id }] }}
              onOpen={(task) => {
                const l = panelLink(task.id);
                void navigate(l.to, { state: l.state, replace: l.replace });
              }}
            />
          }
        >
          <SortableList
            aria-label="Linked tasks"
            items={tasks}
            getId={(t) => t.id}
            getLabel={(t) => t.title}
            enabled={canEdit}
            onMove={onMoveTask}
            className="flex flex-col divide-y divide-border"
            renderItem={(t, handle) => (
              <div className="flex min-h-10 items-center gap-2 py-1">
                {handle}
                {canEdit ? (
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={t.status === 'done'}
                    aria-label={`Done: ${t.title}`}
                    onChange={() => onCheck(t)}
                  />
                ) : (
                  <span className="sr-only">{t.status === 'done' ? 'Done' : 'Not done'}</span>
                )}
                <Link
                  {...(() => {
                    const l = panelLink(t.id);
                    return { to: l.to, state: l.state, replace: l.replace };
                  })()}
                  data-task-link={t.id}
                  className={cn(
                    'min-w-0 flex-1 truncate text-sm hover:underline',
                    t.status === 'done' && 'text-muted line-through',
                  )}
                >
                  {t.title}
                </Link>
                {t.status === 'in_progress' && (
                  <span className="shrink-0 text-xs text-muted">In progress</span>
                )}
                {canEdit && t.status !== undefined && t.version !== undefined && (
                  <TaskRowMenu
                    title={t.title}
                    status={t.status}
                    onStatus={(status) =>
                      setStatus.mutate({ id: t.id, version: t.version ?? 1, status })
                    }
                    removeLabel={isProject ? 'Remove from project' : 'Remove from area'}
                    onRemove={() => unlink.mutate(t)}
                  />
                )}
              </div>
            )}
          />
        </ItemSection>
        <div className="flex min-w-0 flex-col gap-6">
          <ItemSection
            title="Documents"
            kind="document"
            spaceId={spaceId}
            owner={{ type: kind, id }}
            canEdit={canEdit}
            count={docs.length}
            add={
              <Button
                variant="ghost"
                size="sm"
                disabled={createDocument.isPending}
                onClick={() =>
                  // stored in Resources and linked; opened with the cursor in the title
                  createDocument.mutate(
                    { linkTo: [{ type: kind, id }] },
                    {
                      onSuccess: (d) =>
                        void navigate(documentPath(spaceId, d.id), {
                          state: { from: { path: base, label: object.title }, focusTitle: true },
                        }),
                    },
                  )
                }
              >
                <Plus aria-hidden="true" />
                Add document
              </Button>
            }
          >
            <DocumentItems
              spaceId={spaceId}
              items={docs}
              from={{ path: base, label: object.title }}
            />
          </ItemSection>
          <ItemSection
            title="Events"
            kind="event"
            spaceId={spaceId}
            owner={{ type: kind, id }}
            canEdit={canEdit}
            count={events.length}
            add={
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void navigate(eventPanelUrl(base, 'new'), { state: { panel: true } })
                }
              >
                <Plus aria-hidden="true" />
                Add event
              </Button>
            }
          >
            <ul className="flex flex-col divide-y divide-border">
              {events.map((i) => {
                const l = eventLink(i.id);
                return (
                  <li key={i.linkId} className="flex min-h-10 items-center gap-2 py-1 text-sm">
                    <CalendarDays aria-hidden="true" className="size-4 text-muted" />
                    <Link
                      to={l.to}
                      state={l.state}
                      replace={l.replace}
                      data-event-link={i.id}
                      className="truncate hover:underline"
                    >
                      {i.title || 'Untitled'}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </ItemSection>
        </div>
      </div>

      <ContainerDialog
        kind={kind}
        spaceId={spaceId}
        open={editing}
        onOpenChange={setEditing}
        editing={editing ? object : null}
      />
      <ArchiveDialog
        kind={kind}
        spaceId={spaceId}
        target={archiving ? object : null}
        onClose={() => setArchiving(false)}
        onArchived={() => void navigate(listPath)}
      />
      <AskDateDialog task={quick.asking} onClose={quick.cancel} onConfirm={quick.confirm} />
      <LinkDialog
        open={linking}
        onClose={() => setLinking(false)}
        spaceId={spaceId}
        page={{ type: kind, id }}
        exclude={isProject ? linkedAreas.map((a) => a.id) : linkedProjects.map((p) => p.id)}
      />
    </>
  );
}

/** Linked documents: each opens the document page (the breadcrumb comes back to this page). */
function DocumentItems({
  spaceId,
  items,
  from,
}: {
  spaceId: string;
  items: LinkedItem[];
  from: { path: string; label: string };
}) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {items.map((i) => (
        <li key={i.linkId} className="flex min-h-10 items-center gap-2 py-1 text-sm">
          <FileText aria-hidden="true" className="size-4 text-muted" />
          <Link
            to={documentPath(spaceId, i.id)}
            state={{ from }}
            className={cn('truncate hover:underline', !i.title && 'text-muted')}
          >
            {i.title || 'Untitled'}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ItemSection({
  title,
  kind,
  spaceId,
  owner,
  canEdit,
  count,
  children,
  add: addRow,
}: {
  title: string;
  kind: QuickAddKind;
  spaceId: string;
  owner: { type: ContainerKind; id: string };
  canEdit: boolean;
  count: number;
  children: React.ReactNode;
  /** Replaces the plain quick add row (tasks: the shared `QuickAddTask`). */
  add?: React.ReactNode;
}) {
  const id = useId();
  const add = useQuickAdd(spaceId, owner);
  const [text, setText] = useState('');
  const label = { task: 'Add task', document: 'Add document', event: 'Add event' }[kind];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    // the text stays until the item exists (a failure keeps it for another try)
    add.mutate(
      { kind, title: t, today: todayLocal(), timezone: deviceTimeZone() },
      { onSuccess: () => setText('') },
    );
  };
  return (
    <section
      aria-label={title}
      className="overflow-hidden rounded-xl border border-border-card bg-surface-raised"
    >
      <h2 className="border-b border-border px-4 py-3 text-[15px] font-semibold text-ink">
        {title} <span className="font-normal text-muted">{count}</span>
      </h2>
      <div className="px-4 py-3">
        {count === 0 && <p className="text-sm text-muted">Nothing linked yet.</p>}
        {children}
        {canEdit && addRow && <div className="mt-2">{addRow}</div>}
        {canEdit && !addRow && (
          <form onSubmit={submit} className="mt-2 flex gap-2">
            <label htmlFor={id} className="sr-only">
              {label}
            </label>
            <input
              id={id}
              value={text}
              placeholder={`+ ${label}`}
              maxLength={200}
              onChange={(e) => setText(e.target.value)}
              className="min-w-0 flex-1 h-9 rounded-lg border border-border-strong bg-surface-raised px-3 text-sm text-ink"
            />
            <Button type="submit" size="sm" variant="secondary" aria-label={`Add to ${title}`}>
              <Plus aria-hidden="true" />
            </Button>
          </form>
        )}
      </div>
    </section>
  );
}

function LinkDialog({
  open,
  onClose,
  spaceId,
  page,
  exclude,
}: {
  open: boolean;
  onClose: () => void;
  spaceId: string;
  page: { type: ContainerKind; id: string };
  exclude: string[];
}) {
  const id = useId();
  const isProject = page.type === 'project';
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, open && isProject);
  const projects = useProjectsList(
    spaceId,
    { status: 'active', sort: 'title', order: 'asc' },
    open && !isProject,
  );
  const options = (isProject ? itemsOf(areas.data) : itemsOf(projects.data)).filter(
    (o) => !exclude.includes(o.id),
  );
  const link = useLinkProjectArea(spaceId, page);
  const [choice, setChoice] = useState('');
  const what = isProject ? 'area' : 'project';
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={`Link ${what}`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const other = choice || options[0]?.id;
          if (!other) return;
          link.mutate(
            isProject
              ? { projectId: page.id, areaId: other }
              : { projectId: other, areaId: page.id },
          );
          setChoice('');
          onClose();
        }}
      >
        {options.length === 0 ? (
          <p className="text-sm text-muted">No {what}s to link.</p>
        ) : (
          <>
            <label htmlFor={id} className="text-sm font-medium">
              {isProject ? 'Area' : 'Project'}
            </label>
            <select
              id={id}
              value={choice || options[0]?.id}
              onChange={(e) => setChoice(e.target.value)}
              className="h-9 rounded-lg border border-border-strong bg-surface-raised px-3 text-sm text-ink"
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={options.length === 0}>
            Link
          </Button>
        </div>
      </form>
    </Modal>
  );
}
