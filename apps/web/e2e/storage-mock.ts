import type { Page, Route } from '@playwright/test';
import { API, APP, FAMILY } from './mock.ts';

/**
 * The storage routes of the mocked API (Inbox, Resources, folders, moves, archive, trash, link batch)
 * for the e2e specs of plan section 5, step 7. Registered after `mockApi`, so these handlers run
 * first; anything else falls back to `mockApi`'s routes.
 */
const TS = '2026-12-01T10:00:00.000Z';
const cors = {
  'Access-Control-Allow-Origin': APP,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = (uuid: string) => ({
  id: uuid,
  spaceId: FAMILY,
  version: 1,
  createdAt: TS,
  updatedAt: TS,
  createdBy: null,
  updatedBy: null,
  archivedAt: null as string | null,
  archivedBy: null,
});

export interface StorageItem extends Record<string, unknown> {
  type: 'document' | 'task' | 'event';
  id: string;
  title: string;
  home: 'inbox' | 'resources';
  folderId: string | null;
  archivedAt: string | null;
  deletedAt?: string | null;
}
export interface StorageFolder extends Record<string, unknown> {
  id: string;
  parentId: string | null;
  title: string;
  deletedAt?: string | null;
}

export function storageTask(n: number, title: string): StorageItem {
  return {
    ...base(id(3500 + n)),
    type: 'task',
    home: 'inbox',
    folderId: null,
    title,
    description: '',
    status: 'todo',
    done: false,
    completedAt: null,
    completedBy: null,
    dueDate: null,
    assigneeId: null,
    priority: 0,
    position: `a${n}`,
    repeatRule: null,
    repeatStart: null,
    repeatMode: 'by_schedule',
    repeatCount: 0,
    completionsCount: 0,
    lastCompletedAt: null,
  };
}

export function storageDoc(n: number, title: string, folderId: string | null = null): StorageItem {
  return {
    ...base(id(8500 + n)),
    type: 'document',
    home: folderId ? 'resources' : 'inbox',
    folderId,
    title,
    description: '',
    position: `a${n}`,
  };
}

export function storageFolder(
  n: number,
  title: string,
  parentId: string | null = null,
): StorageFolder {
  return { ...base(id(7500 + n)), parentId, title, position: `a${n}` };
}

export interface StorageState {
  items: StorageItem[];
  folders: StorageFolder[];
  links: { id: string; from: unknown; to: { type: string; id: string } }[];
  writes: { method: string; path: string; body: unknown }[];
}

const plural = { documents: 'document', tasks: 'task', events: 'event' } as const;

export async function mockStorage(
  page: Page,
  init: {
    items?: StorageItem[];
    folders?: StorageFolder[];
    /** Titles of link owners (project and area ids) for the item chips. */
    titles?: Record<string, string>;
  } = {},
): Promise<StorageState> {
  const state: StorageState = {
    items: init.items ?? [],
    folders: init.folders ?? [],
    links: [],
    writes: [],
  };
  const live = <T extends { deletedAt?: string | null }>(x: T) => !x.deletedAt;
  const reply = (route: Route, status: number, body?: unknown) =>
    route.fulfill({
      status,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: body === undefined ? '' : JSON.stringify(body),
    });
  const page_ = (items: unknown[]) => ({ items, nextCursor: null });
  const strip = (i: StorageItem) => {
    const copy: Record<string, unknown> = { ...i };
    delete copy.deletedAt;
    return copy;
  };
  /** An item's direct links to projects and areas (folder links are not listed). */
  const linksOf = (itemId: string) =>
    state.links
      .filter((l) => l.to.id === itemId)
      .map((l) => l.from as { type: string; id: string })
      .filter((from) => from.type === 'project' || from.type === 'area')
      .map((from) => ({
        id: from.id,
        title: init.titles?.[from.id] ?? 'Linked',
        kind: from.type,
      }));
  const folderOut = (f: StorageFolder) => {
    const copy: Record<string, unknown> = { ...f };
    delete copy.deletedAt;
    return copy;
  };

  await page.route(`${API}/api/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    if (method === 'OPTIONS') return route.fallback();
    const body = (method === 'GET' || method === 'DELETE' ? null : req.postDataJSON()) as Record<
      string,
      unknown
    > | null;
    const write = () => state.writes.push({ method, path, body });

    if (/^\/api\/spaces\/[^/]+\/inbox$/.test(path))
      return reply(
        route,
        200,
        page_(
          state.items
            .filter((i) => live(i) && !i.archivedAt && i.home === 'inbox')
            .map((i) => ({ ...strip(i), links: linksOf(i.id) })),
        ),
      );
    if (/^\/api\/spaces\/[^/]+\/folders$/.test(path))
      return reply(route, 200, {
        folders: state.folders.filter(live).map((f) => ({
          id: f.id,
          parentId: f.parentId,
          title: f.title,
          position: f.position,
        })),
      });
    if (/^\/api\/spaces\/[^/]+\/resources$/.test(path)) {
      const folderId = url.searchParams.get('folderId');
      if (folderId && !state.folders.some((f) => f.id === folderId && live(f)))
        return reply(route, 404, { error: 'not_found' });
      return reply(
        route,
        200,
        page_([
          ...state.folders
            .filter((f) => live(f) && f.parentId === folderId)
            .map((f) => ({
              entry: 'folder',
              ...folderOut(f),
              folderCount: state.folders.filter((c) => live(c) && c.parentId === f.id).length,
              itemCount: state.items.filter(
                (i) => live(i) && !i.archivedAt && i.home === 'resources' && i.folderId === f.id,
              ).length,
            })),
          ...state.items
            .filter(
              (i) => live(i) && !i.archivedAt && i.home === 'resources' && i.folderId === folderId,
            )
            .map((i) => ({ entry: 'item', ...strip(i), links: linksOf(i.id) })),
        ]),
      );
    }
    if (/^\/api\/spaces\/[^/]+\/archive$/.test(path))
      return reply(
        route,
        200,
        page_(
          state.items
            .filter((i) => live(i) && i.archivedAt)
            .map((i) => ({
              type: i.type,
              id: i.id,
              title: i.title,
              archivedAt: i.archivedAt,
              archivedBy: null,
            })),
        ),
      );
    if (/^\/api\/spaces\/[^/]+\/trash$/.test(path)) {
      const entry = (
        type: string,
        x: { id: string; title: string; deletedAt?: string | null },
      ) => ({
        type,
        id: x.id,
        title: x.title,
        deletedAt: x.deletedAt,
        deletedBy: '00000000-0000-4000-8000-0000000000aa',
        purgeAt: new Date(Date.parse(String(x.deletedAt)) + 30 * 86_400_000).toISOString(),
      });
      return reply(
        route,
        200,
        page_([
          ...state.folders.filter((f) => f.deletedAt).map((f) => entry('folder', f)),
          ...state.items.filter((i) => i.deletedAt).map((i) => entry(i.type, i)),
        ]),
      );
    }
    if (path === '/api/links/batch' && method === 'POST') {
      write();
      const add = (body?.add ?? []) as { from: unknown; to: { type: string; id: string } }[];
      const remove = (body?.remove ?? []) as string[];
      const results = [
        ...add.map((a) => {
          const link = { id: id(9700 + state.links.length + 1), from: a.from, to: a.to };
          state.links.push(link);
          return { ok: true, link: { ...link, spaceId: FAMILY, position: 'a0' } };
        }),
        ...remove.map((r) => {
          state.links = state.links.filter((l) => l.id !== r);
          return { ok: true };
        }),
      ];
      return reply(route, 200, { results });
    }
    const itemLinks = /^\/api\/(documents|tasks|events)\/([^/]+)\/links$/.exec(path);
    if (itemLinks && method === 'GET') {
      const i = state.items.find((x) => x.id === itemLinks[2]);
      if (!i) return route.fallback();
      const chips = (type: string) =>
        state.links
          .filter((l) => l.to.id === i.id && (l.from as { type: string }).type === type)
          .map((l, n) => {
            const from = l.from as { type: string; id: string };
            return {
              linkId: l.id,
              position: `a${n}`,
              type,
              id: from.id,
              title: init.titles?.[from.id] ?? 'Linked',
              archived: false,
              ...(type === 'project' ? { status: 'active' } : {}),
            };
          });
      return reply(route, 200, {
        home: { type: i.home, folderPath: [] },
        projects: chips('project'),
        areas: chips('area'),
      });
    }
    const folder = /^\/api\/folders\/([^/]+)(\/[a-z]+)?$/.exec(path);
    if (folder) {
      const f = state.folders.find((x) => x.id === folder[1]);
      if (!f) return reply(route, 404, { error: 'not_found' });
      const action = folder[2] ?? '';
      if (action === '' && method === 'DELETE') {
        write();
        f.deletedAt = new Date().toISOString();
        return reply(route, 204);
      }
      if (action === '/restore' && method === 'POST') {
        write();
        f.deletedAt = null;
        return reply(route, 200, folderOut(f));
      }
      if (action === '/move' && method === 'POST') {
        write();
        f.parentId = (body?.parentId as string | null) ?? null;
        return reply(route, 200, folderOut(f));
      }
      return route.fallback();
    }
    // Delete (to the Trash) from a list; an archived item stays archived (ADR-021)
    const trashed = /^\/api\/(documents|tasks|events)\/([^/]+)$/.exec(path);
    if (trashed && method === 'DELETE') {
      const i = state.items.find(
        (x) => x.id === trashed[2] && x.type === plural[trashed[1] as keyof typeof plural],
      );
      if (!i || i.deletedAt) return route.fallback();
      write();
      i.deletedAt = new Date().toISOString();
      return reply(route, 204);
    }
    const item =
      /^\/api\/(documents|tasks|events)\/([^/]+)\/(move|archive|unarchive|restore)$/.exec(path);
    if (item && method === 'POST') {
      const i = state.items.find(
        (x) => x.id === item[2] && x.type === plural[item[1] as keyof typeof plural],
      );
      if (!i) return route.fallback();
      write();
      if (item[3] === 'move') {
        if (body?.home === 'inbox') Object.assign(i, { home: 'inbox', folderId: null });
        // tasks and events have no folder: only between the Inbox and Tasks / Calendar (ADR-037)
        else if (i.type !== 'document') {
          if (
            body?.folderId !== undefined ||
            body?.home !== (i.type === 'task' ? 'tasks' : 'calendar')
          )
            return reply(route, 400, { error: 'invalid_request' });
          Object.assign(i, { home: body.home, folderId: null });
        } else if (body?.folderId) Object.assign(i, { home: 'resources', folderId: body.folderId });
        else Object.assign(i, { home: 'resources', folderId: null });
      }
      if (item[3] === 'archive') i.archivedAt = new Date().toISOString();
      if (item[3] === 'unarchive') i.archivedAt = null;
      if (item[3] === 'restore') i.deletedAt = null;
      return reply(route, 200, strip(i));
    }
    return route.fallback();
  });
  return state;
}
