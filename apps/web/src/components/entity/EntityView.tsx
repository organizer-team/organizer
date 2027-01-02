import type { ParaRole, ProjectStatus, RegistryEntity } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import {
  Archive,
  ArchiveRestore,
  Calendar as CalendarIcon,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  History,
  Link2,
  MapPin,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useCalendars } from '../../api/calendars.ts';
import {
  useArchiveEntity,
  useDeleteEntity,
  useEntities,
  useEntity,
  useEntityRevisions,
  useRestoreEntity,
  useUnarchiveEntity,
  useUpdateEntity,
} from '../../api/entities.ts';
import { useMe } from '../../api/hooks.ts';
import { useCreateLink, useDeleteLink, useEntityLinks } from '../../api/links.ts';
import {
  useCreateTaskTimeLog,
  useDeleteTaskTimeLog,
  useEntityTaskExecutionLogs,
  useEntityTaskInstances,
  useEntityTaskTimeLogs,
  useTaskStatuses,
  useUpdateTaskInstance,
} from '../../api/tasks.ts';
import { memberColor } from '../../collab/colors.ts';
import { useCollabSession, useCollabState } from '../../collab/context.tsx';
import { useAppearance } from '../../lib/appearance.ts';
import { showToast } from '../../lib/toast.ts';
import { cn } from '../../lib/utils.ts';
import { DocumentEditor } from '../document/DocumentEditor.tsx';
import { AvatarStack } from '../ui/avatar-stack.tsx';
import { Breadcrumbs } from '../ui/breadcrumbs.tsx';
import { Button, IconButton } from '../ui/button.tsx';
import { Checkbox, TextInput } from '../ui/field.tsx';
import { InlineTitle } from '../ui/inline-title.tsx';
import { PresenceAvatars, SyncBadge, type SyncState } from '../ui/presence-avatars.tsx';
import { AddPropertyButton, PropertyRow } from '../ui/property-row.tsx';
import { RepeatPicker } from '../ui/repeat-picker.tsx';
import { Select } from '../ui/select.tsx';
import { Sheet } from '../ui/sheet.tsx';
import { StatusSelect, type StatusOption } from '../ui/status-select.tsx';
import { TimeLogWidget, type TimeLogEntry } from '../ui/time-log-widget.tsx';

export interface EntityViewProps {
  entityId: string;
  spaceId: string;
  mode?: 'sheet' | 'page';
  readOnly?: boolean;
  onClose?: () => void;
  onExpand?: () => void;
  onCollapse?: () => void;
}

const ROLE_LABELS: Record<ParaRole, string> = {
  inbox: 'Inbox',
  project: 'Projects',
  area: 'Areas',
  resource: 'Resources',
};

const ROLE_PATHS: Record<ParaRole, string> = {
  inbox: 'inbox',
  project: 'projects',
  area: 'areas',
  resource: 'resources',
};

function EntityEditorBody({ entityId, readOnly }: { entityId: string; readOnly: boolean }) {
  const me = useMe();
  const { resolvedTheme } = useAppearance();
  const session = useCollabSession(entityId);
  const userId = me.data?.id ?? 'local-user';
  const userName = me.data?.displayName ?? 'You';
  const user = useMemo(
    () => ({
      id: userId,
      name: userName,
      color: memberColor(userId, resolvedTheme),
    }),
    [userId, userName, resolvedTheme],
  );

  if (!session) {
    return (
      <div className="rounded-xl border border-border-card bg-surface-raised p-4 text-sm text-muted">
        Initializing editor…
      </div>
    );
  }

  return <DocumentEditor session={session} user={user} readOnly={readOnly} />;
}

function EntityViewContent({
  entity,
  spaceId,
  mode,
  readOnly,
  onExpand,
  onCollapse,
}: {
  entity: RegistryEntity;
  spaceId: string;
  mode: 'sheet' | 'page';
  readOnly: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const navigate = useNavigate();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [execLogsOpen, setExecLogsOpen] = useState(false);
  const [editorActive, setEditorActive] = useState(false);
  const [taskTraitAdded, setTaskTraitAdded] = useState(false);
  const [calendarTraitAdded, setCalendarTraitAdded] = useState(false);

  const effectiveReadOnly = readOnly || entity.archivedAt !== null || entity.deletedAt !== null;
  const showTaskTrait = entity.isTask || taskTraitAdded;
  const showCalendarTrait = entity.event !== null || calendarTraitAdded;

  const updateEntity = useUpdateEntity(entity.id);
  const archiveEntity = useArchiveEntity(entity.id);
  const unarchiveEntity = useUnarchiveEntity(entity.id);
  const deleteEntity = useDeleteEntity(entity.id);
  const restoreEntity = useRestoreEntity(entity.id);

  const revisionsQuery = useEntityRevisions(entity.id, {}, { enabled: historyOpen });
  const linksQuery = useEntityLinks(entity.id);
  const createLink = useCreateLink();
  const deleteLink = useDeleteLink({ sourceId: entity.id, spaceId });

  const projectsQuery = useEntities(
    spaceId,
    { paraRole: 'project' },
    { enabled: !effectiveReadOnly },
  );
  const areasQuery = useEntities(spaceId, { paraRole: 'area' }, { enabled: !effectiveReadOnly });

  const statusesQuery = useTaskStatuses(spaceId, { enabled: showTaskTrait });
  const instancesQuery = useEntityTaskInstances(entity.id, {}, { enabled: showTaskTrait });
  const updateInstance = useUpdateTaskInstance();
  const timeLogsQuery = useEntityTaskTimeLogs(entity.id, {}, { enabled: showTaskTrait });
  const createTimeLog = useCreateTaskTimeLog(entity.id);
  const deleteTimeLog = useDeleteTaskTimeLog(entity.id);
  const execLogsQuery = useEntityTaskExecutionLogs(
    entity.id,
    {},
    { enabled: showTaskTrait && execLogsOpen },
  );

  const calendarsQuery = useCalendars(spaceId, { enabled: showCalendarTrait });

  // Collab state (only active when editor is initialized)
  const session = useCollabSession(editorActive ? entity.id : null);
  const collabState = useCollabState(session);
  const peers = session?.getPeers() ?? [];

  const syncState: SyncState = updateEntity.isPending
    ? 'syncing'
    : updateEntity.isError
      ? 'error'
      : collabState.status === 'offline'
        ? 'offline'
        : collabState.status === 'connecting' || collabState.status === 'reconnecting'
          ? 'syncing'
          : 'synced';

  const statusOptions: StatusOption[] = (statusesQuery.data?.statuses ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    category: s.category,
  }));

  const activeInstance = instancesQuery.data?.pages[0]?.items[0];
  const timeLogEntries: TimeLogEntry[] = (
    timeLogsQuery.data?.pages.flatMap((p) => p.items) ?? []
  ).map((log) => ({
    id: log.id,
    durationMinutes: Math.max(1, Math.round(log.durationSeconds / 60)),
    note: log.note ?? undefined,
    loggedAt: log.startedAt,
  }));

  const linkTargets = useMemo(() => {
    const projects = projectsQuery.data?.pages.flatMap((p) => p.items) ?? [];
    const areas = areasQuery.data?.pages.flatMap((p) => p.items) ?? [];
    return [...projects, ...areas].filter((e) => e.id !== entity.id);
  }, [projectsQuery.data, areasQuery.data, entity.id]);

  const links = linksQuery.data?.links ?? [];

  const handleCopyLink = () => {
    const url = `${window.location.origin}/s/${spaceId}/e/${entity.id}`;
    void navigator.clipboard?.writeText(url);
    showToast('Link copied');
  };

  const handleArchiveToggle = () => {
    if (entity.archivedAt) {
      unarchiveEntity.mutate({ baseVersion: entity.version });
    } else {
      archiveEntity.mutate({ baseVersion: entity.version });
    }
  };

  const handleDelete = () => {
    deleteEntity.mutate(
      { baseVersion: entity.version },
      {
        onSuccess: (deleted) => {
          showToast('Moved to Trash', {
            action: {
              label: 'Undo',
              onClick: () => restoreEntity.mutate({ baseVersion: deleted.version }),
            },
          });
        },
      },
    );
  };

  const handleAddTaskTrait = () => {
    setTaskTraitAdded(true);
    if (!entity.isTask) {
      updateEntity.mutate({ baseVersion: entity.version, isTask: true });
    }
  };

  const handleAddCalendarTrait = () => {
    setCalendarTraitAdded(true);
    const defaultCal =
      calendarsQuery.data?.calendars.find((c) => c.isDefault) ?? calendarsQuery.data?.calendars[0];
    if (!entity.event && defaultCal) {
      const today = new Date().toISOString().slice(0, 10);
      updateEntity.mutate({
        baseVersion: entity.version,
        event: {
          calendarId: defaultCal.id,
          allDay: true,
          startDate: today,
          endDate: today,
        },
      });
    }
  };

  const topBar = (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
      <Breadcrumbs
        items={[
          {
            label: ROLE_LABELS[entity.paraRole],
            onClick: () => void navigate(`/s/${spaceId}/${ROLE_PATHS[entity.paraRole]}`),
          },
          { label: entity.title || 'Untitled' },
        ]}
      />
      <div className="flex items-center gap-1.5">
        <PresenceAvatars
          collaborators={peers.map((p) => ({
            id: p.id,
            name: p.name,
            avatarUrl: p.avatarUrl,
          }))}
        />
        <SyncBadge state={syncState} />
        {mode === 'sheet' && (
          <IconButton
            aria-label="Expand to full page"
            onClick={() => {
              if (onExpand) onExpand();
              else void navigate(`/s/${spaceId}/e/${entity.id}`);
            }}
          >
            <Maximize2 className="size-4" aria-hidden="true" />
          </IconButton>
        )}
        {mode === 'page' && onCollapse && (
          <IconButton aria-label="Collapse to sheet" onClick={onCollapse}>
            <Minimize2 className="size-4" aria-hidden="true" />
          </IconButton>
        )}
        <IconButton
          aria-label="History"
          aria-pressed={historyOpen}
          onClick={() => setHistoryOpen((o) => !o)}
        >
          <History className="size-4" aria-hidden="true" />
        </IconButton>
        <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton aria-label="Entity actions">
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </IconButton>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              align="end"
              className="z-[70] min-w-[180px] rounded-xl border border-border-strong bg-surface-raised p-1 text-sm text-ink shadow-lg"
            >
              <Menu.Item
                onSelect={handleCopyLink}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 outline-none data-[highlighted]:bg-plum-soft"
              >
                <Link2 className="size-4 text-muted" aria-hidden="true" />
                <span>Copy link</span>
              </Menu.Item>
              {!readOnly && (
                <>
                  <Menu.Item
                    onSelect={handleArchiveToggle}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 outline-none data-[highlighted]:bg-plum-soft"
                  >
                    {entity.archivedAt ? (
                      <>
                        <ArchiveRestore className="size-4 text-muted" aria-hidden="true" />
                        <span>Unarchive</span>
                      </>
                    ) : (
                      <>
                        <Archive className="size-4 text-muted" aria-hidden="true" />
                        <span>Archive</span>
                      </>
                    )}
                  </Menu.Item>
                  <Menu.Item
                    onSelect={handleDelete}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-danger outline-none data-[highlighted]:bg-danger-bg"
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                    <span>Delete</span>
                  </Menu.Item>
                </>
              )}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </div>
  );

  return (
    <div
      data-testid="entity-view"
      data-readonly={effectiveReadOnly ? 'true' : 'false'}
      className={cn('flex flex-col gap-5', mode === 'page' && 'mx-auto w-full max-w-3xl')}
    >
      {topBar}

      {entity.archivedAt && (
        <div
          role="status"
          className="rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs text-muted"
        >
          This item is archived and read-only.
        </div>
      )}

      {/* Title */}
      <InlineTitle
        value={entity.title}
        disabled={effectiveReadOnly}
        onSave={async (next) => {
          await updateEntity.mutateAsync({ baseVersion: entity.version, title: next });
        }}
      />

      {/* History panel */}
      {historyOpen && (
        <section
          aria-label="Revision history"
          className="rounded-xl border border-border-card bg-surface-raised p-4"
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-heading">Revision history</h2>
            <IconButton aria-label="Close history" onClick={() => setHistoryOpen(false)}>
              <X className="size-4" aria-hidden="true" />
            </IconButton>
          </div>
          {revisionsQuery.isPending ? (
            <p className="text-xs text-muted">Loading revisions…</p>
          ) : (
            <ul className="m-0 flex flex-col gap-1.5 p-0 text-xs">
              {(revisionsQuery.data?.pages.flatMap((p) => p.items) ?? []).length === 0 ? (
                <li className="list-none text-muted">No revisions yet.</li>
              ) : (
                (revisionsQuery.data?.pages.flatMap((p) => p.items) ?? []).map((rev) => (
                  <li
                    key={rev.version}
                    className="flex list-none items-center justify-between rounded-lg border border-border px-2.5 py-1.5"
                  >
                    <span className="font-medium text-ink">v{rev.version}</span>
                    <span className="text-muted">{rev.createdAt}</span>
                  </li>
                ))
              )}
            </ul>
          )}
        </section>
      )}

      {/* Notion-style Property Rows */}
      <section aria-label="Properties" className="flex flex-col divide-y divide-border/60">
        {/* PARA role */}
        <PropertyRow label="Role" icon={<FolderKanban className="size-4" aria-hidden="true" />}>
          <Select
            compact
            aria-label="PARA role"
            disabled={effectiveReadOnly}
            value={entity.paraRole}
            onValueChange={(paraRole) =>
              updateEntity.mutate({
                baseVersion: entity.version,
                paraRole,
              })
            }
            options={[
              { value: 'inbox', label: 'Inbox' },
              { value: 'project', label: 'Project' },
              { value: 'area', label: 'Area' },
              { value: 'resource', label: 'Resource' },
            ]}
          />
        </PropertyRow>

        {/* Entity links (Projects / Areas) */}
        <PropertyRow label="Links" icon={<Link2 className="size-4" aria-hidden="true" />}>
          <div className="flex flex-wrap items-center gap-1.5">
            {links.map((link) => {
              const otherId = link.sourceId === entity.id ? link.targetId : link.sourceId;
              const target = linkTargets.find((t) => t.id === otherId);
              return (
                <span
                  key={link.id}
                  className="inline-flex items-center gap-1 rounded-full bg-plum-soft px-2.5 py-0.5 text-xs font-medium text-on-plum-soft"
                >
                  <span>{target?.title ?? otherId.slice(0, 8)}</span>
                  {!effectiveReadOnly && (
                    /* eslint-disable-next-line no-restricted-syntax -- raw button: chip remove target */
                    <button
                      type="button"
                      aria-label={`Remove link ${target?.title ?? otherId}`}
                      onClick={() => deleteLink.mutate(link.id)}
                      className="rounded-full p-0.5 hover:bg-surface/40"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </span>
              );
            })}
            {!effectiveReadOnly && linkTargets.length > 0 && (
              <Select
                compact
                aria-label="Add link"
                value=""
                placeholder="+ Link project or area…"
                onValueChange={(targetId) => {
                  if (!targetId) return;
                  createLink.mutate({
                    sourceId: entity.id,
                    targetId,
                  });
                }}
                options={linkTargets.map((t) => ({
                  value: t.id,
                  label: `${t.title} (${t.paraRole})`,
                }))}
              />
            )}
          </div>
        </PropertyRow>

        {/* Project trait */}
        {entity.paraRole === 'project' && (
          <>
            <PropertyRow label="Project status">
              <Select
                compact
                aria-label="Project status"
                disabled={effectiveReadOnly}
                value={entity.project?.projectStatus ?? 'active'}
                onValueChange={(projectStatus: ProjectStatus) =>
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    project: {
                      projectStatus,
                      deadline: entity.project?.deadline ?? null,
                    },
                  })
                }
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'completed', label: 'Completed' },
                ]}
              />
            </PropertyRow>
            <PropertyRow label="Deadline">
              <TextInput
                compact
                type="date"
                aria-label="Project deadline"
                disabled={effectiveReadOnly}
                value={entity.project?.deadline ?? ''}
                onChange={(e) =>
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    project: {
                      projectStatus: entity.project?.projectStatus ?? 'active',
                      deadline: e.target.value || null,
                    },
                  })
                }
              />
            </PropertyRow>
          </>
        )}

        {/* Task trait */}
        {showTaskTrait && (
          <div data-testid="task-trait" className="flex flex-col gap-1 pt-2">
            <PropertyRow
              label="Status"
              icon={<CheckSquare className="size-4" aria-hidden="true" />}
            >
              <StatusSelect
                options={statusOptions}
                value={activeInstance?.statusId ?? statusOptions[0]?.id ?? ''}
                disabled={effectiveReadOnly || !activeInstance}
                onChange={(statusId) => {
                  if (!activeInstance) return;
                  updateInstance.mutate({
                    instanceId: activeInstance.id,
                    body: { baseVersion: activeInstance.version, statusId },
                  });
                }}
              />
            </PropertyRow>
            <PropertyRow label="Due date">
              <TextInput
                compact
                type="date"
                aria-label="Due date"
                disabled={effectiveReadOnly || !activeInstance}
                value={activeInstance?.dueDate ?? ''}
                onChange={(e) => {
                  if (!activeInstance) return;
                  updateInstance.mutate({
                    instanceId: activeInstance.id,
                    body: { baseVersion: activeInstance.version, dueDate: e.target.value || null },
                  });
                }}
              />
            </PropertyRow>
            <PropertyRow label="Assignees">
              <AvatarStack
                people={(activeInstance?.assignees ?? entity.task?.defaultAssigneeIds ?? []).map(
                  (id: string) => ({ id, name: id.slice(0, 6) }),
                )}
                size="sm"
              />
            </PropertyRow>
            <PropertyRow label="Repeat">
              <RepeatPicker
                value={entity.task?.repeatRule ?? null}
                disabled={effectiveReadOnly}
                label="Task repeat"
                onChange={(repeatRule) =>
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    isTask: true,
                    task: { repeatRule },
                  })
                }
              />
            </PropertyRow>
            <div className="py-2">
              <TimeLogWidget
                entries={timeLogEntries}
                disabled={effectiveReadOnly}
                onAddManual={
                  effectiveReadOnly
                    ? undefined
                    : (durationMinutes, note) => {
                        const endedAt = new Date();
                        const startedAt = new Date(endedAt.getTime() - durationMinutes * 60_000);
                        createTimeLog.mutate({
                          startedAt: startedAt.toISOString(),
                          endedAt: endedAt.toISOString(),
                          note: note || null,
                        });
                      }
                }
                onDeleteEntry={
                  effectiveReadOnly ? undefined : (logId) => deleteTimeLog.mutate(logId)
                }
              />
            </div>
            <div className="py-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setExecLogsOpen((o) => !o)}
              >
                {execLogsOpen ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
                <span>Execution history</span>
              </Button>
              {execLogsOpen && (
                <ul className="mt-1.5 flex flex-col gap-1 pl-4 text-xs text-muted">
                  {(execLogsQuery.data?.pages.flatMap((p) => p.items) ?? []).length === 0 ? (
                    <li className="list-none">No execution logs yet.</li>
                  ) : (
                    (execLogsQuery.data?.pages.flatMap((p) => p.items) ?? []).map((log) => (
                      <li key={log.id} className="list-none">
                        {log.toStatusId} · {log.changedAt}
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* Calendar trait */}
        {showCalendarTrait && (
          <div data-testid="calendar-trait" className="flex flex-col gap-1 pt-2">
            <PropertyRow
              label="Calendar"
              icon={<CalendarIcon className="size-4" aria-hidden="true" />}
            >
              <Select
                compact
                aria-label="Calendar"
                disabled={effectiveReadOnly}
                value={entity.event?.calendarId ?? calendarsQuery.data?.calendars[0]?.id ?? ''}
                onValueChange={(calendarId) => {
                  if (!calendarId) return;
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    event: { calendarId },
                  });
                }}
                options={(calendarsQuery.data?.calendars ?? []).map((cal) => ({
                  value: cal.id,
                  label: cal.name,
                }))}
              />
            </PropertyRow>
            <PropertyRow label="All day">
              <Checkbox
                aria-label="All day"
                disabled={effectiveReadOnly}
                checked={entity.event?.allDay ?? true}
                onChange={(e) =>
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    event: { allDay: e.target.checked },
                  })
                }
              />
            </PropertyRow>
            <PropertyRow label="Start">
              <TextInput
                compact
                type={entity.event?.allDay ? 'date' : 'datetime-local'}
                aria-label="Start"
                disabled={effectiveReadOnly}
                value={
                  entity.event?.allDay
                    ? (entity.event.startDate ?? '')
                    : (entity.event?.startLocal?.slice(0, 16) ?? '')
                }
                onChange={(e) => {
                  const val = e.target.value || null;
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    event: entity.event?.allDay
                      ? { startDate: val }
                      : { startLocal: val ? `${val}:00` : null },
                  });
                }}
              />
            </PropertyRow>
            <PropertyRow label="End">
              <TextInput
                compact
                type={entity.event?.allDay ? 'date' : 'datetime-local'}
                aria-label="End"
                disabled={effectiveReadOnly}
                value={
                  entity.event?.allDay
                    ? (entity.event.endDate ?? '')
                    : (entity.event?.endLocal?.slice(0, 16) ?? '')
                }
                onChange={(e) => {
                  const val = e.target.value || null;
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    event: entity.event?.allDay
                      ? { endDate: val }
                      : { endLocal: val ? `${val}:00` : null },
                  });
                }}
              />
            </PropertyRow>
            <PropertyRow label="Repeat">
              <RepeatPicker
                value={entity.event?.rrule ?? null}
                disabled={effectiveReadOnly}
                label="Event repeat"
                onChange={(rrule) =>
                  updateEntity.mutate({
                    baseVersion: entity.version,
                    event: { rrule },
                  })
                }
              />
            </PropertyRow>
            <PropertyRow label="Location" icon={<MapPin className="size-4" aria-hidden="true" />}>
              <TextInput
                key={entity.event?.location ?? ''}
                compact
                type="text"
                aria-label="Location"
                disabled={effectiveReadOnly}
                defaultValue={entity.event?.location ?? ''}
                placeholder="Add location"
                onBlur={(e) => {
                  const next = e.target.value.trim() || null;
                  if (next !== (entity.event?.location ?? null)) {
                    updateEntity.mutate({
                      baseVersion: entity.version,
                      event: { location: next },
                    });
                  }
                }}
              />
            </PropertyRow>
          </div>
        )}

        {/* Trait add buttons */}
        {!effectiveReadOnly && (!showTaskTrait || !showCalendarTrait) && (
          <div className="flex flex-wrap items-center gap-2 pt-2">
            {!showTaskTrait && (
              <AddPropertyButton label="Add task properties" onClick={handleAddTaskTrait} />
            )}
            {!showCalendarTrait && (
              <AddPropertyButton label="Add to calendar" onClick={handleAddCalendarTrait} />
            )}
          </div>
        )}
      </section>

      {/* Body: Lazy-initialized BlockNoteEditor */}
      <section aria-label="Document body" className="border-t border-border pt-4">
        {editorActive ? (
          <EntityEditorBody entityId={entity.id} readOnly={effectiveReadOnly} />
        ) : (
          /* eslint-disable-next-line no-restricted-syntax -- raw button: editor activation target */
          <button
            type="button"
            onClick={() => setEditorActive(true)}
            className="w-full rounded-xl border border-dashed border-border-card bg-surface-raised px-4 py-8 text-left text-sm text-muted transition-colors hover:border-border-strong hover:text-ink"
          >
            {entity.contentText
              ? entity.contentText
              : effectiveReadOnly
                ? 'Click to view document'
                : 'Click to write notes or type “/” for commands…'}
          </button>
        )}
      </section>
    </div>
  );
}

/**
 * Unified EntityView for any `registry` row (`inbox`, `project`, `area`, `resource`),
 * rendered either inside a right-hand `Sheet` (460–560 px) or as a full page.
 */
export function EntityView({
  entityId,
  spaceId,
  mode = 'page',
  readOnly = false,
  onClose,
  onExpand,
  onCollapse,
}: EntityViewProps) {
  const sheetRef = useRef<HTMLElement | null>(null);
  const entityQuery = useEntity(entityId);

  const inner = entityQuery.isPending ? (
    <div aria-busy="true" className="py-12 text-center text-sm text-muted">
      Loading entity…
    </div>
  ) : entityQuery.isError || !entityQuery.data ? (
    <div role="alert" className="py-12 text-center text-sm text-danger">
      Couldn&apos;t load this item.
    </div>
  ) : (
    <EntityViewContent
      entity={entityQuery.data}
      spaceId={spaceId}
      mode={mode}
      readOnly={readOnly}
      onExpand={onExpand}
      onCollapse={onCollapse}
    />
  );

  if (mode === 'sheet') {
    return (
      <Sheet
        label={entityQuery.data?.title || 'Entity details'}
        sheetRef={sheetRef}
        onRequestClose={() => onClose?.()}
        header={
          <span className="truncate font-medium text-ink">
            {entityQuery.data?.title ?? 'Details'}
          </span>
        }
        widthClass="max-w-[540px]"
      >
        {inner}
      </Sheet>
    );
  }

  return inner;
}
