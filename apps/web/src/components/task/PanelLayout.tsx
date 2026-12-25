import { useEffect, useRef, type ReactNode } from 'react';
import {
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  type To,
} from 'react-router';
import { NEW_TASK, type Owner } from '../../api/task.ts';
import { cn } from '../../lib/utils.ts';
import { TaskPanel } from './TaskPanel.tsx';

// The task panel's routing (decision 1): `…/tasks/:taskId` nested under the screen's route. Opening
// from a list pushes one history entry (browser Back closes the panel); a swap replaces it; a direct
// link opens the parent list with the panel.

interface PanelState {
  panel?: boolean;
}

interface PanelContext {
  base: string;
  owner?: Owner;
}

/** The screen's own path (the panel's parent) for a location inside or outside the panel. */
export function panelBase(pathname: string): string {
  const base = pathname.replace(/\/$/, '').replace(/\/tasks\/[^/]+$/, '');
  // the Tasks screen itself: `/s/:spaceId/tasks/:taskId` → `/s/:spaceId/tasks`
  return /^\/s\/[^/]+$/.test(base) && base !== pathname ? `${base}/tasks` : base;
}

/** The panel URL of a task over the screen `base` (Tasks: `…/tasks/:id`, pages: `…/tasks/:id`). */
export function panelUrl(base: string, id: string): string {
  return /^\/s\/[^/]+\/tasks$/.test(base) ? `${base}/${id}` : `${base}/tasks/${id}`;
}

/**
 * Where the global Add → Task opens its empty panel: over the current screen when it has panels
 * (Tasks, a project or area page), else over Tasks.
 */
export function newTaskPath(pathname: string, spaceId: string): string {
  const base = panelBase(pathname);
  if (/^\/s\/[^/]+\/(tasks|projects\/[^/]+|areas\/[^/]+)$/.test(base)) return panelUrl(base, 'new');
  return `/s/${spaceId}/tasks/new`;
}

/** The link props of a task row: push when no panel is open, replace (swap) when one is. */
export function usePanelLink(base: string) {
  const { taskId } = useParams();
  const location = useLocation();
  const open = taskId !== undefined;
  return (id: string): { to: To; state: PanelState; replace: boolean } => ({
    to: panelUrl(base, id),
    state: open ? ((location.state as PanelState | null) ?? {}) : { panel: true },
    replace: open,
  });
}

/**
 * The list screen with the panel route beside it: ≥ 1024 px side by side (the list stays usable);
 * narrower, the panel replaces the list. Focus returns to the task's row when the panel closes.
 */
export function PanelLayout({
  base,
  owner,
  children,
}: {
  base: string;
  owner?: Owner;
  children: ReactNode;
}) {
  const { taskId } = useParams();
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = last.current;
    last.current = taskId;
    if (prev && !taskId) {
      const id = window.setTimeout(() => {
        document.querySelector<HTMLElement>(`[data-task-link="${prev}"]`)?.focus();
      }, 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [taskId]);
  const context: PanelContext = { base, owner };
  return (
    <div className="flex items-start gap-6">
      <div className={cn('min-w-0 flex-1', taskId !== undefined && 'hidden lg:block')}>
        {children}
      </div>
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
    else void navigate(base, { replace: true });
  };
  return (
    <TaskPanel
      spaceId={spaceId}
      taskId={taskId}
      owner={owner}
      onClose={close}
      onRemoved={close}
      onCreated={(id) => {
        if (current.current === openedAt.current)
          void navigate(panelUrl(base, id), { replace: true, state });
      }}
    />
  );
}
