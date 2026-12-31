import { useEffect, useRef, type ReactNode } from 'react';
import { KindSwitch } from '../item/KindSwitch.tsx';
import {
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  type To,
} from 'react-router';
import { NEW_TASK, useTask, type Owner } from '../../api/task.ts';
import { useEvent } from '../../api/events.ts';
import { InboxItemPanel } from '../inbox/InboxItemPanel.tsx';
import { EventPanel, type EventPrefill } from '../event/EventPanel.tsx';
import { TaskPanel } from './TaskPanel.tsx';

// The task panel's routing (decision 1): `…/tasks/:taskId` nested under the screen's route. Opening
// from a list pushes one history entry (browser Back closes the panel); a swap replaces it; a direct
// link opens the parent list with the panel.

interface PanelState {
  panel?: boolean;
  /** A new event's times (Calendar drag or tap). */
  prefill?: EventPrefill;
  /** A new task's default due date (Agenda's + button). */
  dueDate?: string;
  /** A new event's title (the Inbox capture with type Event). */
  title?: string;
  /** The occurrence an event panel was opened from (Calendar, Agenda): its key. */
  occurrence?: string;
}

interface PanelContext {
  base: string;
  owner?: Owner;
  /** The Inbox: a new event is created there (`home: 'inbox'`), not in the Calendar (ADR-037). */
  home?: 'inbox';
}

/** The screen's own path (the panel's parent) for a location inside or outside the panel. */
export function panelBase(pathname: string): string {
  const base = pathname
    .replace(/\/$/, '')
    .replace(/\/events\/[^/]+$/, '')
    .replace(/\/tasks\/[^/]+$/, '');
  // the Tasks screen itself: `/s/:spaceId/tasks/:taskId` → `/s/:spaceId/tasks`
  return /^\/s\/[^/]+$/.test(base) && base !== pathname ? `${base}/tasks` : base;
}

/** The panel URL of a task over the screen `base` (Tasks: `…/tasks/:id`, pages: `…/tasks/:id`). */
export function panelUrl(base: string, id: string): string {
  return /^\/s\/[^/]+\/tasks$/.test(base) ? `${base}/${id}` : `${base}/tasks/${id}`;
}

/** The event panel URL over the screen `base`. */
export function eventPanelUrl(base: string, id: string): string {
  return `${base}/events/${id}`;
}

/**
 * Where the global Add → Task opens its empty panel: over the current screen when it has panels
 * (Tasks, Agenda, Calendar, a project or area page), else over Tasks.
 */
export function newTaskPath(pathname: string, spaceId: string): string {
  const base = panelBase(pathname);
  if (/^\/s\/[^/]+\/(tasks|agenda|calendar|projects\/[^/]+|areas\/[^/]+)$/.test(base))
    return panelUrl(base, 'new');
  return `/s/${spaceId}/tasks/new`;
}

/**
 * Where Add → Event opens its empty panel: over Agenda, Calendar or a project or area page, else
 * over Calendar.
 */
export function newEventPath(pathname: string, spaceId: string): string {
  const base = panelBase(pathname);
  if (/^\/s\/[^/]+\/(agenda|calendar|projects\/[^/]+|areas\/[^/]+)$/.test(base))
    return eventPanelUrl(base, 'new');
  return `/s/${spaceId}/calendar/events/new`;
}

/** The link props of a task row: push when no panel is open, replace (swap) when one is. */
export function usePanelLink(base: string, kind: 'task' | 'event' = 'task') {
  const { taskId, eventId } = useParams();
  const location = useLocation();
  const open = taskId !== undefined || eventId !== undefined;
  return (id: string, occurrence?: string): { to: To; state: PanelState; replace: boolean } => ({
    // the screen's query (Calendar: view and date) stays while the panel is open
    to: {
      pathname: kind === 'task' ? panelUrl(base, id) : eventPanelUrl(base, id),
      search: location.search,
    },
    state: {
      panel: open ? (location.state as PanelState | null)?.panel : true,
      ...(occurrence !== undefined ? { occurrence } : {}),
    },
    replace: open,
  });
}

/**
 * The list screen with the panel route over it: the task or event card is an overlay sheet (the
 * screen stays underneath). Focus returns to the task's row when the sheet closes.
 */
export function PanelLayout({
  base,
  owner,
  home,
  dock = false,
  children,
}: {
  base: string;
  owner?: Owner;
  home?: 'inbox';
  /** The Calendar from 1024 px: the event panel is docked on the right, the screen narrows. */
  dock?: boolean;
  children: ReactNode;
}) {
  const params = useParams();
  const taskId = params.taskId ?? params.eventId ?? params.itemId;
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = last.current;
    last.current = taskId;
    if (prev && !taskId) {
      const id = window.setTimeout(() => {
        document
          .querySelector<HTMLElement>(
            `[data-task-link="${prev}"], [data-event-link="${prev}"], [data-open="${prev}"]`,
          )
          ?.focus();
      }, 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [taskId]);
  const context: PanelContext = { base, owner, home };
  // one tree whether docked or not (only the classes change), so the screen never remounts
  return (
    <div className={dock ? 'flex min-w-0 items-start gap-4' : 'min-w-0'}>
      <div className={dock ? 'min-w-0 flex-1' : 'contents'}>{children}</div>
      <Outlet context={context} />
    </div>
  );
}

/** The `:taskId` route: the panel with close, create and removal wired to the URL. */
export function TaskPanelRoute() {
  const { spaceId = '', taskId = '' } = useParams();
  const { base, owner } = useOutletContext<PanelContext>();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as PanelState | null) ?? null;
  // the empty panel's task may be created after the panel was closed: then stay where we are
  const current = useRef(location.key);
  useEffect(() => {
    current.current = location.key;
  });
  const openedAt = useRef(location.key);
  useEffect(() => {
    if (taskId === NEW_TASK) openedAt.current = location.key;
  }, [taskId, location.key]);
  const close = () => {
    if (state?.panel) void navigate(-1);
    else void navigate({ pathname: base, search: location.search }, { replace: true });
  };
  const task = useTask(taskId === NEW_TASK ? '' : taskId);
  return (
    <KindSwitch spaceId={spaceId} id={taskId} own="task" onClose={close}>
      {task.data?.home === 'inbox' ? (
        <InboxItemPanel
          spaceId={spaceId}
          item={{ ...task.data, type: 'task', links: [] }}
          onClose={close}
        />
      ) : (
        <TaskPanel
          spaceId={spaceId}
          taskId={taskId}
          owner={owner}
          defaultDueDate={state?.dueDate}
          onClose={close}
          onRemoved={close}
          onCreated={(id) => {
            if (current.current === openedAt.current)
              void navigate(
                { pathname: panelUrl(base, id), search: location.search },
                { replace: true, state },
              );
          }}
        />
      )}
    </KindSwitch>
  );
}

/** The `:eventId` route: the event panel with close, create and removal wired to the URL. */
export function EventPanelRoute() {
  const { spaceId = '', eventId = '' } = useParams();
  const { base, owner, home } = useOutletContext<PanelContext>();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as PanelState | null) ?? null;
  const current = useRef(location.key);
  useEffect(() => {
    current.current = location.key;
  });
  const openedAt = useRef(location.key);
  useEffect(() => {
    if (eventId === 'new') openedAt.current = location.key;
  }, [eventId, location.key]);
  const close = () => {
    if (state?.panel) void navigate(-1);
    else void navigate({ pathname: base, search: location.search }, { replace: true });
  };
  const ev = useEvent(eventId === 'new' ? '' : eventId);
  return (
    <KindSwitch spaceId={spaceId} id={eventId} own="event" onClose={close}>
      {ev.data?.home === 'inbox' ? (
        <InboxItemPanel
          spaceId={spaceId}
          item={{ ...ev.data, type: 'event', links: [] }}
          onClose={close}
        />
      ) : (
        <EventPanel
          spaceId={spaceId}
          eventId={eventId}
          owner={owner}
          home={home}
          prefill={state?.prefill}
          initialTitle={state?.title}
          occurrenceKey={state?.occurrence}
          onClose={close}
          onRemoved={close}
          onCreated={(id) => {
            if (current.current === openedAt.current)
              void navigate(
                { pathname: eventPanelUrl(base, id), search: location.search },
                {
                  replace: true,
                  state: { panel: state?.panel },
                },
              );
          }}
        />
      )}
    </KindSwitch>
  );
}
