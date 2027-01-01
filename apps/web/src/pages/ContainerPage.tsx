import { InInboxMarker } from '../components/item/InInboxMarker.tsx';
import { useOptionalSendTo, useSendToShortcut } from '../components/SendToProvider.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import type { SendableItem } from '../lib/send-to.ts';
import { useItemMenu } from '../components/item/ItemMenu.tsx';
import type { LinkedItem } from '@organizer/shared';
import { generateKeyBetween } from 'fractional-indexing';
import { CalendarDays, FileText, Inbox, Plus } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  useArea,
  useLinkProjectArea,
  useProject,
  useProjectStatus,
  useQuickAdd,
  useReorderLink,
  useUnlinkItem,
  useUnlinkProjectArea,
  type QuickAddKind,
} from '../api/pages.ts';
import {
  itemsOf,
  useAreaLinks,
  useAreasList,
  useDeleteContainer,
  useProjectLinks,
  conflictOf,
  useProjectsList,
  useUpdateContainer,
  type ContainerKind,
} from '../api/para.ts';
import { Area, inboxEntryLabel, Project } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { entityKey } from '../api/keys.ts';
import { markPending } from '../lib/optimistic.ts';
import { useUserName } from '../components/ContainerDialogs.tsx';
import { TitleField } from '../components/task/TaskPanel.tsx';
import { documentPath, useCreateDocument } from '../api/documents.ts';
import { isNotFound, useSetTaskStatus } from '../api/task.ts';
import { useQuickCheck } from '../api/tasks.ts';
import { useAuthors } from '../api/authors.ts';
import { Avatar } from '../components/Avatar.tsx';
import { ArchiveDialog, ContainerDialog } from '../components/ContainerDialogs.tsx';
import { AskDateDialog } from '../components/task/AskDateDialog.tsx';
import { LinkExistingDialog, type LinkableKind } from '../components/LinkExistingDialog.tsx';
import { ContainerUnavailable } from '../components/storage/Unavailable.tsx';
import { eventPanelUrl, PanelLayout, usePanelLink } from '../components/task/PanelLayout.tsx';
import { QuickAddTask } from '../components/task/QuickAddTask.tsx';
import { SortableList } from '../components/SortableList.tsx';
import { Button, HeaderAction, segmentedGroup, segmentedItem } from '../components/ui/button.tsx';
import { Modal } from '../components/ui/dialog.tsx';
import { deviceTimeZone, todayLocal } from '../lib/dates.ts';
import { linkedDocumentMeta, linkedEventMeta, linkedTaskMeta } from '../lib/container-meta.ts';
import { useCanEdit } from '../lib/role.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { cn } from '../lib/utils.ts';
import { rowControl, rowTap, rowTarget } from '../components/ui/row.tsx';
import { DeadlineBadge, EntryMenu } from './ContainersPage.tsx';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';
import { TaskRowMenu } from './TasksPage.tsx';
import { Checkbox, TextInput } from '../components/ui/field.tsx';
import { Select } from '../components/ui/select.tsx';

// The project page (decision 3) and the area page (decision 2).

export function ProjectPage() {
  return <ContainerPage kind="project" />;
}

export function AreaPage() {
  return <ContainerPage kind="area" />;
}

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
  useDocumentTitle(
    objectQ.data ? objectQ.data.title.trim() || 'Untitled' : isProject ? 'Project' : 'Area',
  );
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
  /** The project page's filter (P13ProjectInbox, decision 64). */
  const [filter, setFilter] = useState<PageFilter>('all');
  const quick = useQuickCheck(spaceId);
  const setStatus = useSetTaskStatus(spaceId);
  const unlinkItem = useUnlinkItem(spaceId, { type: kind, id });
  const unlinkProjectArea = useUnlinkProjectArea(spaceId, { type: kind, id });
  const itemMenu = useItemMenu(spaceId);
  const sendTo = useOptionalSendTo();
  const [activeSendItem, setActiveSendItem] = useState<SendableItem | null>(null);
  const canDragItems = canEdit && !objectQ.data?.archivedAt;
  useSendToShortcut({
    canEdit: canDragItems,
    getItems: () => (activeSendItem ? [activeSendItem] : []),
  });
  const panelLink = usePanelLink(base);
  const eventLink = usePanelLink(base, 'event');
  const createDocument = useCreateDocument(spaceId);
  const authorOf = useAuthors(spaceId);
  const [linkingKind, setLinkingKind] = useState<LinkableKind | null>(null);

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
        <Button variant="secondary" onClick={() => void objectQ.refetch()}>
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
  const inboxEntries = items.filter((i) => i.type === 'inbox');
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
    <Page width="wide">
      {itemMenu.dialog}
      <PageHeader
        title={object.title}
        titleEditor={
          canEdit && !object.archivedAt ? (
            <ContainerTitle kind={kind} spaceId={spaceId} object={object} />
          ) : undefined
        }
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
            <>
              {project && (
                <HeaderAction
                  disabled={status.isPending}
                  onClick={() =>
                    status.mutate({
                      action: project.status === 'active' ? 'complete' : 'reopen',
                      baseVersion: project.version,
                    })
                  }
                >
                  {project.status === 'active' ? 'Complete' : 'Reopen'}
                </HeaderAction>
              )}
              <EntryMenu
                inHeader
                title={object.title}
                editLabel="Edit details"
                onEdit={() => setEditing(true)}
                onArchive={() => setArchiving(true)}
                onDelete={() => {
                  remove.mutate(object.id);
                  void navigate(listPath);
                }}
              />
            </>
          )
        }
      >
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="rounded-full bg-plum-soft px-2.5 py-1 text-[13px] text-on-plum-soft">
            {project ? (project.status === 'active' ? 'Active' : 'Completed') : 'Area · ongoing'}
          </span>
          {project && <DeadlineBadge deadline={project.deadline} variant="header" />}
          {isProject && (
            <ul aria-label="Areas" className="contents">
              {linkedAreas.map((a) => (
                <li
                  key={a.linkId}
                  className="inline-flex items-center gap-1 rounded-full bg-plum-soft py-0.5 pr-1 pl-2.5 text-[13px] text-on-plum-soft"
                >
                  <Link to={`/s/${spaceId}/areas/${a.id}`} className="hover:underline">
                    Area · {a.title}
                  </Link>
                  {canDragItems && (
                    <UnlinkButton
                      label={`Unlink ${a.title}`}
                      className="size-6 rounded-full"
                      onClick={() =>
                        unlinkProjectArea.mutate({ linkId: a.linkId, projectId: id, areaId: a.id })
                      }
                    />
                  )}
                </li>
              ))}
              {canDragItems && (
                <li>
                  <CompactHeaderButton
                    aria-label="Link existing area"
                    onClick={() => setLinking(true)}
                  >
                    link
                  </CompactHeaderButton>
                </li>
              )}
            </ul>
          )}
        </div>
        {object.description && <p className="mt-2 max-w-prose text-muted">{object.description}</p>}
      </PageHeader>

      {!isProject && (
        <section aria-label="Projects">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-ink">Projects</h2>
            {canDragItems && (
              <CompactHeaderButton
                aria-label="Link existing project"
                onClick={() => setLinking(true)}
              >
                link
              </CompactHeaderButton>
            )}
          </div>
          <ul className="flex flex-col gap-1.5">
            {linkedProjects.map((p) => (
              <li
                key={p.linkId}
                className={cn(
                  'flex min-h-10 items-center gap-3 rounded-lg border border-border-card bg-surface-raised px-3 py-2',
                  rowTap,
                )}
              >
                <span aria-hidden="true" className="h-5 w-1 shrink-0 rounded-full bg-primary" />
                <Link
                  to={`/s/${spaceId}/projects/${p.id}`}
                  className={cn('min-w-0 flex-1 truncate text-sm hover:underline', rowTarget)}
                >
                  {p.title}
                </Link>
                {p.status === 'completed' ? (
                  <span className="shrink-0 text-xs text-muted">Completed</span>
                ) : (
                  p.deadline && <DeadlineBadge deadline={p.deadline} variant="card" />
                )}
                {canDragItems && (
                  <UnlinkButton
                    label={`Unlink ${p.title}`}
                    onClick={() =>
                      unlinkProjectArea.mutate({ linkId: p.linkId, projectId: p.id, areaId: id })
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {isProject && (
        <ProjectFilter
          value={filter}
          onChange={setFilter}
          counts={{
            inbox: inboxEntries.length,
            task: tasks.length,
            document: docs.length,
            event: events.length,
          }}
        />
      )}
      {/* neutral inbox entries linked here: the project's Inbox group, the area's strip */}
      {inboxEntries.length > 0 && (filter === 'all' || filter === 'inbox') && (
        <InboxEntryItems
          canEdit={canDragItems}
          key={id}
          spaceId={spaceId}
          ownerId={id}
          ownerTitle={object.title}
          items={inboxEntries}
          strip={!isProject}
          onUnlink={(item) => unlinkItem.mutate(item)}
        />
      )}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        {(filter === 'all' || filter === 'task') && (
          <ItemSection
            title="Tasks"
            kind="task"
            spaceId={spaceId}
            owner={{ type: kind, id }}
            canEdit={canEdit}
            count={tasks.length}
            heading={
              isProject
                ? `Tasks · ${tasks.length}`
                : `Tasks · ${tasks.filter((t) => t.status !== 'done').length} open`
            }
            action={
              canDragItems && (
                <CompactHeaderButton
                  aria-label="Link existing task"
                  onClick={() => setLinkingKind('task')}
                >
                  link
                </CompactHeaderButton>
              )
            }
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
              className="@container/list flex flex-col divide-y divide-border"
              renderItem={(t, handle) => {
                const taskSendable: SendableItem = {
                  type: 'task',
                  id: t.id,
                  title: t.title,
                  version: t.version ?? 1,
                  home: t.home ?? 'tasks',
                  folderId: null,
                  date: t.dueDate ?? null,
                };
                return (
                  // One line while the list is at least 32 rem wide (2026-12-29): handle 24 +
                  // checkbox 16 + title 16 rem + avatar 24 + ⋯ 36 + gaps ≈ 26 rem, the rest for
                  // the due date and markers (after the title, clipped first). Narrower two lines:
                  // checkbox, title (2 lines), ⋯; the due date and markers under the title.
                  <div
                    draggable={canDragItems}
                    onFocusCapture={() => setActiveSendItem(taskSendable)}
                    onMouseEnter={() => setActiveSendItem(taskSendable)}
                    onDragStart={(e) => sendTo?.startDrag([taskSendable], e)}
                    onDragEnd={() => sendTo?.endDrag()}
                    className={cn(
                      "grid min-h-10 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-start gap-x-2 py-1 [grid-template-areas:'handle_check_main_menu'_'._._meta_meta']",
                      "@min-[32rem]/list:grid-cols-[auto_auto_minmax(16rem,1fr)_auto_auto] @min-[32rem]/list:items-center @min-[32rem]/list:[grid-template-areas:'handle_check_main_meta_menu']",
                      rowTap,
                    )}
                  >
                    <span className="flex [grid-area:handle]">{handle}</span>
                    {canEdit ? (
                      // two lines: a 44 px hit area around the checkbox (the label toggles it)
                      <label
                        data-check-area=""
                        className={cn(
                          'flex shrink-0 [grid-area:check]',
                          rowControl,
                          '@max-[32rem]/list:-m-[14px] @max-[32rem]/list:p-[14px]',
                        )}
                      >
                        <Checkbox
                          className="size-4"
                          checked={t.status === 'done'}
                          aria-label={`Done: ${t.title}`}
                          onChange={() => onCheck(t)}
                        />
                      </label>
                    ) : (
                      <span className="sr-only [grid-area:check]">
                        {t.status === 'done' ? 'Done' : 'Not done'}
                      </span>
                    )}
                    <>
                      <Link
                        {...(() => {
                          const l = panelLink(t.id);
                          return { to: l.to, state: l.state, replace: l.replace };
                        })()}
                        data-task-link={t.id}
                        className={cn(
                          'min-w-0 text-sm hover:underline [grid-area:main]',
                          'line-clamp-2 w-fit max-w-full @min-[32rem]/list:line-clamp-1 @min-[32rem]/list:break-all',
                          rowTarget,
                          t.status === 'done' && 'text-muted line-through',
                        )}
                      >
                        {t.title}
                      </Link>
                      {(() => {
                        const meta = linkedTaskMeta(t, { withRule: !isProject });
                        // the markers may be clipped on one line; the due date and the assignee
                        // never are
                        const markers = [
                          t.home === 'inbox' && (
                            <span key="inbox" className={cn('shrink-0', rowControl)}>
                              <InInboxMarker spaceId={spaceId} id={t.id} title={t.title} />
                            </span>
                          ),
                          t.status === 'in_progress' && (
                            <span key="status" className="shrink-0 text-xs text-muted">
                              In progress
                            </span>
                          ),
                        ].filter(Boolean);
                        const fixed = [
                          meta.text && (
                            <span
                              key="meta"
                              data-part="due"
                              className={cn(
                                'shrink-0 text-xs',
                                meta.overdue ? 'font-semibold text-danger' : 'text-muted',
                              )}
                            >
                              {meta.text}
                            </span>
                          ),
                          isProject && t.assigneeId && (
                            <span
                              key="assignee"
                              className="shrink-0"
                              title={authorOf(t.assigneeId).name}
                            >
                              <Avatar
                                name={authorOf(t.assigneeId).name}
                                url={authorOf(t.assigneeId).avatarUrl}
                                className="size-6 text-[10px]"
                              />
                            </span>
                          ),
                        ].filter(Boolean);
                        // the second line only when it has something to show; one line: one cell
                        // after the title
                        return (
                          markers.length + fixed.length > 0 && (
                            <div
                              data-part="meta"
                              className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 [grid-area:meta] @min-[32rem]/list:mt-0 @min-[32rem]/list:flex-nowrap @min-[32rem]/list:justify-end"
                            >
                              {markers.length > 0 && (
                                <span
                                  data-part="markers"
                                  className="flex min-w-0 flex-wrap items-center gap-1.5 @min-[32rem]/list:flex-nowrap @min-[32rem]/list:overflow-hidden"
                                >
                                  {markers}
                                </span>
                              )}
                              {fixed}
                            </div>
                          )
                        );
                      })()}
                    </>
                    {canEdit && t.status !== undefined && t.version !== undefined && (
                      <span
                        className={cn('flex items-center gap-0.5', rowControl, '[grid-area:menu]')}
                      >
                        {canDragItems && (
                          <UnlinkButton
                            label={`Unlink ${t.title}`}
                            onClick={() => unlinkItem.mutate(t)}
                          />
                        )}
                        <TaskRowMenu
                          title={t.title}
                          status={t.status}
                          onStatus={(status) =>
                            setStatus.mutate({ id: t.id, version: t.version ?? 1, status })
                          }
                          removeLabel={isProject ? 'Remove from project' : 'Remove from area'}
                          onRemove={() => unlinkItem.mutate(t)}
                          extra={itemMenu.items(
                            {
                              type: 'task',
                              id: t.id,
                              title: t.title,
                              version: t.version,
                              home: t.home ?? 'tasks',
                              folderId: null,
                            },
                            {
                              canEdit,
                              dueDate: t.dueDate,
                              changeType: (t.home ?? 'tasks') !== 'inbox',
                            },
                          )}
                        />
                      </span>
                    )}
                  </div>
                );
              }}
            />
          </ItemSection>
        )}
        <div className="flex min-w-0 flex-col gap-6">
          {(filter === 'all' || filter === 'document') && (
            <ItemSection
              title="Documents"
              kind="document"
              spaceId={spaceId}
              owner={{ type: kind, id }}
              canEdit={canEdit}
              count={docs.length}
              inlineAdd={false}
              action={
                canDragItems && (
                  <span className="flex items-center gap-1.5">
                    <CompactHeaderButton
                      aria-label="New document"
                      disabled={createDocument.isPending}
                      onClick={() =>
                        // stored in Resources and linked; opened with the cursor in the title
                        createDocument.mutate(
                          { linkTo: [{ type: kind, id }] },
                          {
                            onSuccess: (d) =>
                              void navigate(documentPath(spaceId, d.id), {
                                state: {
                                  from: { path: base, label: object.title },
                                  focusTitle: true,
                                },
                              }),
                          },
                        )
                      }
                    >
                      new
                    </CompactHeaderButton>
                    <CompactHeaderButton
                      aria-label="Link existing document"
                      onClick={() => setLinkingKind('document')}
                    >
                      link
                    </CompactHeaderButton>
                  </span>
                )
              }
            >
              <DocumentItems
                canEdit={canDragItems}
                spaceId={spaceId}
                items={docs}
                from={{ path: base, label: object.title }}
                onUnlink={(item) => unlinkItem.mutate(item)}
              />
            </ItemSection>
          )}
          {(filter === 'all' || filter === 'event') && (
            <ItemSection
              title="Events"
              kind="event"
              spaceId={spaceId}
              owner={{ type: kind, id }}
              canEdit={canEdit}
              count={events.length}
              inlineAdd={false}
              action={
                canDragItems && (
                  <span className="flex items-center gap-1.5">
                    <CompactHeaderButton
                      aria-label="New event"
                      onClick={() =>
                        void navigate(eventPanelUrl(base, 'new'), { state: { panel: true } })
                      }
                    >
                      new
                    </CompactHeaderButton>
                    <CompactHeaderButton
                      aria-label="Link existing event"
                      onClick={() => setLinkingKind('event')}
                    >
                      link
                    </CompactHeaderButton>
                  </span>
                )
              }
            >
              <ul className="flex flex-col divide-y divide-border">
                {events.map((i) => {
                  const l = eventLink(i.id);
                  const when = linkedEventMeta(i);
                  return (
                    <li
                      key={i.linkId}
                      className={cn('flex min-h-10 items-center gap-3 py-1 text-sm', rowTap)}
                    >
                      {when ? (
                        <span className="w-20 shrink-0 text-xs font-semibold text-ink">
                          {when.date}
                        </span>
                      ) : (
                        <CalendarDays aria-hidden="true" className="size-4 text-muted" />
                      )}
                      <Link
                        to={l.to}
                        state={l.state}
                        replace={l.replace}
                        data-event-link={i.id}
                        className={cn('min-w-0 flex-1 truncate hover:underline', rowTarget)}
                      >
                        {i.title || 'Untitled'}
                      </Link>
                      {i.home === 'inbox' && (
                        <span className={rowControl}>
                          <InInboxMarker
                            spaceId={spaceId}
                            id={i.id}
                            title={i.title || 'Untitled'}
                          />
                        </span>
                      )}
                      {when && (
                        <span className="ml-auto shrink-0 text-xs text-muted">{when.time}</span>
                      )}
                      {canDragItems && (
                        <UnlinkButton
                          label={`Unlink ${i.title || 'Untitled'}`}
                          onClick={() => unlinkItem.mutate(i)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </ItemSection>
          )}
        </div>
      </div>

      <p className="mt-6 text-[13px] text-muted">
        Items created on this page are stored in Resources and linked to {object.title}.
      </p>

      <ContainerDialog
        kind={kind}
        spaceId={spaceId}
        open={editing}
        onOpenChange={setEditing}
        editing={editing ? object : null}
        withTitle={false}
      />
      <ArchiveDialog
        kind={kind}
        spaceId={spaceId}
        target={archiving ? object : null}
        onClose={() => setArchiving(false)}
        onArchived={() => void navigate(listPath)}
      />
      <AskDateDialog task={quick.asking} onClose={quick.cancel} onConfirm={quick.confirm} />
      <LinkExistingDialog
        open={linkingKind !== null}
        onClose={() => setLinkingKind(null)}
        spaceId={spaceId}
        kind={linkingKind ?? 'document'}
        page={{ type: kind, id }}
        exclude={
          linkingKind === 'task'
            ? tasks.map((t) => t.id)
            : linkingKind === 'event'
              ? events.map((e) => e.id)
              : docs.map((d) => d.id)
        }
      />
      <LinkDialog
        open={linking}
        onClose={() => setLinking(false)}
        spaceId={spaceId}
        page={{ type: kind, id }}
        exclude={isProject ? linkedAreas.map((a) => a.id) : linkedProjects.map((p) => p.id)}
      />
    </Page>
  );
}

/** Linked documents: each opens the document page (the breadcrumb comes back to this page). */
function DocumentItems({
  spaceId,
  items,
  from,
  canEdit = false,
  onUnlink,
}: {
  spaceId: string;
  items: LinkedItem[];
  from: { path: string; label: string };
  canEdit?: boolean;
  onUnlink?: (item: LinkedItem) => void;
}) {
  const sendTo = useOptionalSendTo();
  return (
    <ul className="flex flex-col divide-y divide-border">
      {items.map((i) => {
        const sendable: SendableItem = {
          type: 'document',
          id: i.id,
          title: i.title || 'Untitled',
          version: i.version ?? 1,
          home: i.home ?? 'resources',
          folderId: null,
        };
        return (
          <li
            key={i.linkId}
            draggable={canEdit}
            onDragStart={(e) => sendTo?.startDrag([sendable], e)}
            onDragEnd={() => sendTo?.endDrag()}
            className={cn('flex min-h-10 items-center gap-2 py-1.5 text-sm', rowTap)}
          >
            <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <Link
              to={documentPath(spaceId, i.id)}
              state={{ from }}
              className={cn(
                'min-w-0 flex-1 line-clamp-2 break-words hover:underline',
                rowTarget,
                !i.title && 'text-muted',
              )}
            >
              {i.title || 'Untitled'}
            </Link>
            {i.home === 'inbox' && (
              <span className={cn('shrink-0', rowControl)}>
                <InInboxMarker spaceId={spaceId} id={i.id} title={i.title || 'Untitled'} />
              </span>
            )}
            {linkedDocumentMeta(i) && (
              <span className="shrink-0 text-xs text-muted">{linkedDocumentMeta(i)}</span>
            )}
            {canEdit && onUnlink && (
              <UnlinkButton label={`Unlink ${i.title || 'Untitled'}`} onClick={() => onUnlink(i)} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

type PageFilter = 'all' | 'inbox' | 'task' | 'document' | 'event';

const FILTERS: { value: PageFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'inbox', label: 'Inbox' },
  { value: 'task', label: 'Tasks' },
  { value: 'document', label: 'Documents' },
  { value: 'event', label: 'Events' },
];

/**
 * The project page's filter (P13ProjectInbox, decision 64): All / Inbox / Tasks / Documents /
 * Events with their counts; "Inbox" is the neutral inbox entries linked to the project (configured
 * items show under their own type with the "In Inbox" marker).
 */
export function ProjectFilter({
  value,
  onChange,
  counts,
}: {
  value: PageFilter;
  onChange: (v: PageFilter) => void;
  counts: Record<Exclude<PageFilter, 'all'>, number>;
}) {
  return (
    <div role="group" aria-label="Show" className={cn(segmentedGroup, 'mt-4 w-fit flex-wrap')}>
      {FILTERS.map((f) => (
        <Button
          key={f.value}
          variant={null}
          size={null}
          type="button"
          aria-pressed={value === f.value}
          className={segmentedItem(value === f.value)}
          onClick={() => onChange(f.value)}
        >
          {f.label}
          {f.value !== 'all' && (
            <>
              {' '}
              <span className="text-muted">· {counts[f.value]}</span>
            </>
          )}
        </Button>
      ))}
    </div>
  );
}

/** At most this many entries in the area strip / project Inbox group (decision 64, 2026-12-29). */
export const INBOX_STRIP_LIMIT = 5;

/** Per-device Hide/Show of the strip or group, per space and project/area (survives a reload). */
export const inboxStripKey = (spaceId: string, ownerId: string) =>
  `organizer.inboxStrip.${spaceId}.${ownerId}`;

function readStripOpen(key: string): boolean | null {
  try {
    const v = localStorage.getItem(key);
    return v === 'open' ? true : v === 'closed' ? false : null;
  } catch {
    return null;
  }
}

function saveStripOpen(key: string, open: boolean) {
  try {
    localStorage.setItem(key, open ? 'open' : 'closed');
  } catch {
    // Storage unavailable: the choice lasts for this page only.
  }
}

/**
 * Linked inbox entries (capture-classify PR 7, PR 13): shown only when there are some; an entry stays
 * in the Inbox. On a project page the Inbox group; on an area page (`strip`, P13AreaStrip) the
 * "needs filing" strip above the columns. At most 5 entries, newest first (the last linked: the
 * highest position), then "Show all N in Inbox" (the Inbox filtered by `?linked=`). Open by default
 * only when N ≤ 5; Hide/Show is remembered per device (the stored choice wins), read before the
 * first paint. No "In Inbox" marker inside (the context says it); a tap anywhere on a row opens the
 * entry's Inbox panel.
 */
export function InboxEntryItems({
  spaceId,
  ownerId,
  ownerTitle,
  items,
  strip = false,
  canEdit = false,
  onUnlink,
}: {
  spaceId: string;
  /** The project or area: the key of the remembered Hide/Show and the Inbox filter. */
  ownerId: string;
  /** Its title, passed to the filtered Inbox (its "Linked to <title>" chip). */
  ownerTitle?: string;
  items: LinkedItem[];
  strip?: boolean;
  canEdit?: boolean;
  onUnlink?: (item: LinkedItem) => void;
}) {
  const key = inboxStripKey(spaceId, ownerId);
  const total = items.length;
  const [open, setOpen] = useState(() => readStripOpen(key) ?? total <= INBOX_STRIP_LIMIT);
  const toggle = () =>
    setOpen((o) => {
      saveStripOpen(key, !o);
      return !o;
    });
  const listId = useId();
  const sendTo = useOptionalSendTo();
  const newest = [...items]
    .sort((x, y) => (x.position < y.position ? 1 : x.position > y.position ? -1 : 0))
    .slice(0, INBOX_STRIP_LIMIT);
  return (
    <section
      aria-label="Inbox entries"
      className="mt-4 overflow-hidden rounded-xl border border-border-card bg-surface-raised"
    >
      {/* the area's strip has the "needs filing" colour of the In Inbox marker (attention) */}
      <div
        className={cn(
          'flex items-center gap-2 px-4 py-3',
          open && 'border-b border-border',
          strip && 'bg-attention text-attention-ink',
        )}
      >
        <Inbox aria-hidden="true" className={cn('size-4', strip ? 'text-current' : 'text-muted')} />
        <h2 className={cn('text-[15px] font-semibold', strip ? 'text-current' : 'text-ink')}>
          Inbox · {total} <span className="font-normal">not sorted yet</span>
        </h2>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto text-current"
          aria-expanded={open}
          // only while the list is there (collapsed it is not rendered)
          aria-controls={open ? listId : undefined}
          onClick={toggle}
        >
          {open ? 'Hide' : 'Show'}
        </Button>
      </div>
      {open && (
        <div id={listId} className="px-4 py-2">
          <ul className="flex flex-col divide-y divide-border">
            {newest.map((i) => {
              const sendable: SendableItem = {
                type: 'inbox',
                id: i.id,
                title: inboxEntryLabel(i),
                version: i.version ?? 1,
                home: 'inbox',
                folderId: null,
              };
              return (
                <li
                  key={i.linkId}
                  data-inbox-entry={i.id}
                  draggable={canEdit}
                  onDragStart={(e) => sendTo?.startDrag([sendable], e)}
                  onDragEnd={() => sendTo?.endDrag()}
                  className={cn('flex min-h-10 items-center gap-2 py-1 text-sm', rowTap)}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    {/* the row's one target: the entry's Inbox panel (whole-row tap) */}
                    <Link
                      to={`/s/${spaceId}/inbox/items/${i.id}`}
                      className={cn('truncate text-ink', rowTarget)}
                    >
                      {inboxEntryLabel(i)}
                    </Link>
                    <span className="text-xs text-muted">Inbox entry</span>
                  </span>
                  {canEdit && onUnlink && (
                    <UnlinkButton
                      label={`Unlink ${inboxEntryLabel(i)}`}
                      onClick={() => onUnlink(i)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {total > INBOX_STRIP_LIMIT && (
            <Link
              to={`/s/${spaceId}/inbox?linked=${ownerId}`}
              state={ownerTitle ? { linkedTitle: ownerTitle } : undefined}
              className="mt-1 inline-flex min-h-10 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              Show all {total} in Inbox
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

function ItemSection({
  title,
  kind,
  spaceId,
  owner,
  canEdit,
  count,
  heading,
  action,
  addRef,
  inlineAdd = true,
  children,
  add: addRow,
}: {
  title: string;
  kind: QuickAddKind;
  spaceId: string;
  owner: { type: ContainerKind; id: string };
  canEdit: boolean;
  count: number;
  /** The visible heading (Tasks: "Tasks · 7", an area's "Tasks · 4 open"); default the title. */
  heading?: string;
  /** Right of the heading: "+ Add task", "+ New · Link existing", "+ Add event". */
  action?: React.ReactNode;
  /** The add row's wrapper (the header's "+ Add task" focuses its field). */
  addRef?: React.Ref<HTMLDivElement>;
  /** False: no add row under the list (the heading's action adds). */
  inlineAdd?: boolean;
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
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 className="text-[15px] font-semibold text-ink">{heading ?? title}</h2>
        {action}
      </div>
      <div className="px-4 py-3">
        {count === 0 && <p className="text-sm text-muted">Nothing linked yet.</p>}
        {children}
        {canEdit && addRow && (
          <div ref={addRef} className="mt-2">
            {addRow}
          </div>
        )}
        {canEdit && !addRow && inlineAdd && (
          <form onSubmit={submit} className="mt-2 flex gap-2">
            <label htmlFor={id} className="sr-only">
              {label}
            </label>
            <TextInput
              id={id}
              value={text}
              placeholder={`+ ${label}`}
              maxLength={200}
              onChange={(e) => setText(e.target.value)}
              className="min-w-0 flex-1"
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

/** A compact `new` or `link` button in a section heading. */
function CompactHeaderButton({
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { children: React.ReactNode }) {
  return (
    <Button
      variant="secondary"
      size="chip"
      type="button"
      {...props}
      className={cn(
        'rounded-md border-border-card bg-surface px-2.5 text-xs font-medium text-ink',
        className,
      )}
    >
      {children}
    </Button>
  );
}

/** A compact `-` button to unlink an item without triggering the row's link. */
export function UnlinkButton({
  label,
  onClick,
  className,
}: {
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      size={null}
      type="button"
      aria-label={label}
      className={cn(
        'size-7 shrink-0 rounded-md text-sm font-medium text-muted hover:bg-plum-soft hover:text-ink',
        rowControl,
        className,
      )}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      -
    </Button>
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
            <Select
              id={id}
              value={choice || options[0]?.id || ''}
              onValueChange={setChoice}
              options={options.map((o) => ({ value: o.id, label: o.title }))}
            />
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

/**
 * The title saver of a project or area page, with the task sheet's rules (`useTaskSaver`): one
 * save at a time; the base is the newer of the version at focus and the version our own last title
 * save produced (so back-to-back saves never conflict with each other, while someone else's change
 * since the focus still does); the object is marked pending while a save is in flight (a live
 * refetch does not overwrite it); a 409 puts `current` in the cache, says who changed it and
 * refetches.
 */
function useContainerTitleSaver(kind: ContainerKind, spaceId: string, id: string) {
  const update = useUpdateContainer(spaceId, kind, id);
  const qc = useQueryClient();
  const nameOf = useUserName(spaceId);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const own = useRef(0);
  const key = entityKey(kind, id);
  return (title: string, baseVersion: number): Promise<Project | Area | null> => {
    const job = async () => {
      const unmark = markPending(kind, id);
      try {
        const r = await update.mutateAsync({
          baseVersion: Math.max(baseVersion, own.current),
          changes: { title },
        });
        if (r) own.current = r.version;
        return r;
      } catch (e) {
        const c = conflictOf(e, kind === 'project' ? Project : Area);
        if (c) {
          qc.setQueryData(key, c.current);
          showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
            tone: 'error',
          });
        } else showUpdateFailed();
        void qc.invalidateQueries({ queryKey: key, exact: true });
        return null;
      } finally {
        unmark();
      }
    };
    const p = chain.current.then(job, job);
    chain.current = p.catch(() => undefined);
    return p;
  };
}

/**
 * The page title of a project or area, edited in place like the task and document titles
 * (`TitleField`: saved on blur and Enter, Esc reverts, an empty title is refused, a refused save
 * keeps the text with "Not saved — Retry / Use theirs"); `PATCH /api/projects|areas/:id
 * { title, baseVersion }` through `useContainerTitleSaver`.
 */
function ContainerTitle({
  kind,
  spaceId,
  object,
}: {
  kind: ContainerKind;
  spaceId: string;
  object: Project | Area;
}) {
  const save = useContainerTitleSaver(kind, spaceId, object.id);
  const nameOf = useUserName(spaceId);
  return (
    // the inline field's padding sits outside the text column: the text starts where every title does
    <div className="-mx-3">
      <TitleField
        id={`${kind}-title`}
        task={object}
        readOnly={false}
        maxLength={200}
        placeholder={kind === 'project' ? 'Project title' : 'Area title'}
        className="font-heading text-3xl leading-tight font-semibold text-heading"
        changedBy={() => nameOf(object.updatedBy)}
        onSave={save}
      />
    </div>
  );
}
