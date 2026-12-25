import type { Page, Route } from '@playwright/test';

/**
 * A mocked Keycloak (discovery, authorize, token, end-session) and API for the e2e tests: no real
 * Keycloak in CI. The app is built with these URLs (playwright.config.ts `webServer.env`).
 */
export const AUTHORITY = 'https://auth.e2e.test/realms/myapps';
export const API = 'https://api.e2e.test';
export const APP = 'http://localhost:4173';
export const USER_KEY = `oidc.user:${AUTHORITY}:organizer`;

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** A JWT-shaped token (not signed: the app never verifies tokens, the API does). */
export function jwt(claims: Record<string, unknown>): string {
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claims)}.c2ln`;
}

const cors = {
  'Access-Control-Allow-Origin': APP,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
};

async function json(route: Route, status: number, body: unknown) {
  await route.fulfill({
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function tokens(expiresIn: number) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: AUTHORITY,
    sub: 'sub-alex',
    aud: 'organizer',
    iat: now,
    exp: now + expiresIn,
  };
  return {
    access_token: jwt({ ...claims, azp: 'organizer', typ: 'Bearer' }),
    id_token: jwt({ ...claims, name: 'Alex Morgan', email: 'alex@example.com' }),
    refresh_token: `refresh-${now}-${Math.random()}`,
    token_type: 'Bearer',
    expires_in: expiresIn,
    scope: 'openid profile email',
  };
}

export interface OidcMock {
  /** Authorize requests seen (their query). */
  authorize: URLSearchParams[];
  /** Grant types posted to the token endpoint. */
  grants: string[];
  /** End-session requests seen. */
  logout: URLSearchParams[];
}

export async function mockOidc(
  page: Page,
  opts: { expiresIn?: number; refreshFails?: boolean } = {},
): Promise<OidcMock> {
  const seen: OidcMock = { authorize: [], grants: [], logout: [] };
  await page.route(`${AUTHORITY}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.endsWith('/.well-known/openid-configuration')) {
      const base = `${AUTHORITY}/protocol/openid-connect`;
      return json(route, 200, {
        issuer: AUTHORITY,
        authorization_endpoint: `${base}/auth`,
        token_endpoint: `${base}/token`,
        end_session_endpoint: `${base}/logout`,
        userinfo_endpoint: `${base}/userinfo`,
        jwks_uri: `${base}/certs`,
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname.endsWith('/auth')) {
      seen.authorize.push(url.searchParams);
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', 'code-1');
      back.searchParams.set('state', url.searchParams.get('state')!);
      return route.fulfill({ status: 302, headers: { Location: back.toString() } });
    }
    if (url.pathname.endsWith('/token')) {
      const form = new URLSearchParams(req.postData() ?? '');
      const grant = form.get('grant_type') ?? '';
      seen.grants.push(grant);
      if (grant === 'refresh_token' && opts.refreshFails)
        return json(route, 400, { error: 'invalid_grant' });
      return json(route, 200, tokens(opts.expiresIn ?? 300));
    }
    if (url.pathname.endsWith('/logout')) {
      seen.logout.push(url.searchParams);
      const to = url.searchParams.get('post_logout_redirect_uri') ?? `${APP}/`;
      return route.fulfill({ status: 302, headers: { Location: to } });
    }
    return route.fulfill({ status: 404, headers: cors });
  });
  return seen;
}

/** Starts signed in: a stored user as oidc-client-ts writes it (shared localStorage). */
export async function signedIn(page: Page) {
  const t = tokens(3600);
  const user = {
    id_token: t.id_token,
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    token_type: 'Bearer',
    scope: t.scope,
    profile: { sub: 'sub-alex', name: 'Alex Morgan' },
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  await page.addInitScript(
    ({ key, value }) => {
      // once per tab, so a sign-out is not undone by the next navigation
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(key, value);
    },
    { key: USER_KEY, value: JSON.stringify(user) },
  );
}

export const PERSONAL = '00000000-0000-4000-8000-000000000001';
export const FAMILY = '00000000-0000-4000-8000-000000000002';

export interface ApiState {
  preferences: { theme: string; weekStart: string; style: string };
  spaces: {
    id: string;
    name: string;
    role: string;
    isPersonal: boolean;
    version: number;
    memberCount: number;
  }[];
  patches: unknown[];
  /** Content of every space (lists step): projects, tasks; requests recorded. */
  projects: Record<string, unknown>[];
  tasks: Record<string, unknown>[];
  /** `POST /api/projects|…/move` and task PATCH bodies, in order. */
  writes: { method: string; path: string; body: unknown }[];
  /** Project → task links (task card step). */
  links: { id: string; projectId: string; taskId: string }[];
  /** Answer every request with this status (e.g. 401). */
  failWith?: number;
}

export async function mockApi(
  page: Page,
  init: {
    theme?: string;
    style?: string;
    failWith?: number;
    /** The Family space's role (default editor). */
    familyRole?: string;
    projects?: Record<string, unknown>[];
    tasks?: Record<string, unknown>[];
  } = {},
): Promise<ApiState> {
  const state: ApiState = {
    preferences: { theme: init.theme ?? 'light', weekStart: 'monday', style: init.style ?? 'calm' },
    spaces: [
      {
        id: FAMILY,
        name: 'Family',
        role: init.familyRole ?? 'editor',
        isPersonal: false,
        version: 1,
        memberCount: 4,
      },
      {
        id: PERSONAL,
        name: 'Personal',
        role: 'owner',
        isPersonal: true,
        version: 1,
        memberCount: 1,
      },
    ],
    patches: [],
    projects: init.projects ?? [],
    tasks: init.tasks ?? [],
    writes: [],
    links: [],
    failWith: init.failWith,
  };
  const me = () => ({
    id: '00000000-0000-4000-8000-0000000000aa',
    name: 'Alex Morgan',
    displayName: 'Alex Morgan',
    customName: null,
    email: 'alex@example.com',
    emailVerified: true,
    avatarUrl: null,
    preferences: state.preferences,
    personalSpaceId: PERSONAL,
  });
  // The live stream stays open (route.fulfill can only send a finished body): `fetch` of
  // `/api/stream` is answered in the page by a ReadableStream; `pushStream` writes a message to it.
  await page.addInitScript((api: string) => {
    const w = window as unknown as {
      __streams: ReadableStreamDefaultController<Uint8Array>[];
      __streamConnects: number;
      __pushStream: (m: unknown) => void;
    };
    w.__streams = [];
    w.__streamConnects = 0;
    const enc = new TextEncoder();
    const send = (c: ReadableStreamDefaultController<Uint8Array>, m: unknown) =>
      c.enqueue(enc.encode(`data: ${JSON.stringify(m)}\n\n`));
    w.__pushStream = (m) => w.__streams.forEach((c) => send(c, m));
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url !== `${api}/api/stream`) return real(input, init);
      w.__streamConnects += 1;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          w.__streams.push(c);
          send(c, { type: 'ready' });
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      );
    };
  }, API);
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (state.failWith) return json(route, state.failWith, { error: 'unauthorized' });
    if (path === '/api/me' && req.method() === 'GET') return json(route, 200, me());
    if (path === '/api/me' && req.method() === 'PATCH') {
      const body = req.postDataJSON() as { preferences?: Partial<ApiState['preferences']> };
      state.patches.push(body);
      state.preferences = { ...state.preferences, ...body.preferences };
      return json(route, 200, me());
    }
    if (path === '/api/spaces' && req.method() === 'GET')
      return json(route, 200, { spaces: state.spaces });
    if (path === '/api/spaces' && req.method() === 'POST') {
      const { name } = req.postDataJSON() as { name: string };
      const id = `00000000-0000-4000-8000-${String(state.spaces.length + 10).padStart(12, '0')}`;
      const space = { id, name, role: 'owner', isPersonal: false, version: 1 };
      state.spaces.push({ ...space, memberCount: 1 });
      return json(route, 201, space);
    }
    const content = await contentRoute(state, req.method(), new URL(req.url()), req.postDataJSON());
    if (content) return json(route, content.status, content.body);
    return json(route, 404, { error: 'not_found' });
  });
  return state;
}

const TS = '2026-12-01T10:00:00.000Z';
const base = (id: string, spaceId: string) => ({
  id,
  spaceId,
  version: 1,
  createdAt: TS,
  updatedAt: TS,
  createdBy: null,
  updatedBy: null,
  archivedAt: null,
  archivedBy: null,
});

/** A project as the API returns it (list entries add the card fields). */
export function e2eProject(n: number, title: string, spaceId = FAMILY) {
  return {
    ...base(`00000000-0000-4000-8000-${String(1000 + n).padStart(12, '0')}`, spaceId),
    title,
    description: '',
    deadline: null,
    status: 'active',
    completedAt: null,
    position: `a${n}`,
    activityAt: TS,
  };
}

/** A Tasks view entry. */
export function e2eTask(n: number, title: string) {
  return {
    id: `00000000-0000-4000-8000-${String(3000 + n).padStart(12, '0')}`,
    title,
    description: '',
    links: [],
    status: 'todo',
    done: false,
    dueDate: null,
    home: 'inbox',
    folderId: null,
    homePath: [],
    assignee: null,
    repeatRule: null,
    repeatMode: 'by_schedule',
    version: 1,
    createdAt: TS,
    updatedAt: TS,
  };
}

const card = { openTasks: [], openTaskCount: 0, docCount: 0, upcomingEventCount: 0, areas: [] };

/** Content routes of the lists step; null when not handled. */
async function contentRoute(
  state: ApiState,
  method: string,
  url: URL,
  body: unknown,
): Promise<{ status: number; body: unknown } | null> {
  const path = url.pathname;
  const page = (items: unknown[]) => ({ status: 200, body: { items, nextCursor: null } });
  if (/^\/api\/spaces\/[^/]+\/projects$/.test(path) && method === 'GET') {
    if (url.searchParams.get('status') === 'completed') return page([]);
    const sort = url.searchParams.get('sort');
    const key = (p: Record<string, unknown>) => String(sort === 'title' ? p.title : p.position);
    const items = [...state.projects].sort((a, b) => (key(a) < key(b) ? -1 : 1));
    if (url.searchParams.get('order') === 'desc' && sort !== 'manual') items.reverse();
    return page(items.map((p) => ({ ...p, ...card })));
  }
  if (/^\/api\/spaces\/[^/]+\/(areas|tasks)$/.test(path) && method === 'GET')
    return page(path.endsWith('tasks') ? state.tasks : []);
  if (/^\/api\/spaces\/[^/]+\/members$/.test(path)) return { status: 200, body: { members: [] } };
  if (path === '/api/projects' && method === 'POST') {
    const b = body as {
      spaceId: string;
      title: string;
      description?: string;
      deadline?: string | null;
    };
    const p = {
      ...e2eProject(state.projects.length + 1, b.title, b.spaceId),
      description: b.description ?? '',
      deadline: b.deadline ?? null,
      position: `b${state.projects.length + 1}`,
    };
    state.projects.push(p);
    state.writes.push({ method, path, body });
    return { status: 201, body: p };
  }
  const move = /^\/api\/projects\/([^/]+)\/move$/.exec(path);
  if (move && method === 'POST') {
    const p = state.projects.find((x) => x.id === move[1]);
    if (p) p.position = (body as { position: string }).position;
    state.writes.push({ method, path, body });
    return { status: 200, body: p };
  }
  const fullTask = (t: Record<string, unknown>) => ({
    ...base(String(t.id), FAMILY),
    version: t.version,
    home: t.home ?? 'inbox',
    folderId: null,
    title: t.title,
    description: t.description ?? '',
    status: t.status,
    done: t.status === 'done',
    completedAt: null,
    completedBy: null,
    dueDate: t.dueDate ?? null,
    assigneeId: null,
    priority: 0,
    position: 'a0',
    repeatRule: t.repeatRule ?? null,
    repeatStart: t.repeatStart ?? null,
    repeatMode: t.repeatMode ?? 'by_schedule',
    repeatCount: 0,
  });
  const linkEntry = (l: ApiState['links'][number], other: 'project' | 'task') => {
    if (other === 'project') {
      const p = state.projects.find((x) => x.id === l.projectId)!;
      return {
        linkId: l.id,
        position: 'a0',
        id: p.id,
        title: p.title,
        type: 'project',
        status: 'active',
        archived: false,
      };
    }
    const t = state.tasks.find((x) => x.id === l.taskId)!;
    return {
      linkId: l.id,
      position: 'a0',
      id: t.id,
      title: t.title,
      type: 'task',
      status: t.status,
      version: t.version,
    };
  };
  if (path === '/api/tasks' && method === 'POST') {
    const b = body as { title: string; dueDate?: string; linkTo?: { type: string; id: string }[] };
    const t = { ...e2eTask(state.tasks.length + 100, b.title), dueDate: b.dueDate ?? null };
    state.tasks.unshift(t);
    for (const o of b.linkTo ?? [])
      state.links.push({
        id: `00000000-0000-4000-8000-${String(9000 + state.links.length + 1).padStart(12, '0')}`,
        projectId: o.id,
        taskId: t.id,
      });
    state.writes.push({ method, path, body });
    return { status: 201, body: fullTask(t) };
  }
  const taskLinks = /^\/api\/tasks\/([^/]+)\/links$/.exec(path);
  if (taskLinks && method === 'GET')
    return {
      status: 200,
      body: {
        home: { type: 'inbox', folderPath: [] },
        projects: state.links
          .filter((l) => l.taskId === taskLinks[1])
          .map((l) => linkEntry(l, 'project')),
        areas: [],
      },
    };
  const projectGet = /^\/api\/projects\/([^/]+)$/.exec(path);
  if (projectGet && method === 'GET') {
    const p = state.projects.find((x) => x.id === projectGet[1]);
    return p ? { status: 200, body: p } : { status: 404, body: { error: 'not_found' } };
  }
  const projectLinks = /^\/api\/projects\/([^/]+)\/links$/.exec(path);
  if (projectLinks && method === 'GET')
    return {
      status: 200,
      body: {
        areas: [],
        items: state.links
          .filter((l) => l.projectId === projectLinks[1])
          .map((l) => linkEntry(l, 'task')),
        hiddenArchivedCount: 0,
      },
    };
  if (path === '/api/links' && method === 'POST') {
    const b = body as { from: { id: string }; to: { id: string } };
    const l = {
      id: `00000000-0000-4000-8000-${String(9000 + state.links.length + 1).padStart(12, '0')}`,
      projectId: b.from.id,
      taskId: b.to.id,
    };
    state.links.push(l);
    state.writes.push({ method, path, body });
    return {
      status: 201,
      body: {
        id: '00000000-0000-4000-8000-00000000a001',
        spaceId: FAMILY,
        from: { type: 'project', id: l.projectId },
        to: { type: 'task', id: l.taskId },
        position: 'a0',
      },
    };
  }
  const task = /^\/api\/tasks\/([^/]+)$/.exec(path);
  if (task && method === 'GET') {
    const t = state.tasks.find((x) => x.id === task[1]);
    return t ? { status: 200, body: fullTask(t) } : { status: 404, body: { error: 'not_found' } };
  }
  if (task && method === 'PATCH') {
    const t = state.tasks.find((x) => x.id === task[1]);
    if (!t) return { status: 404, body: { error: 'not_found' } };
    const fields = { ...(body as Record<string, unknown>) };
    delete fields.baseVersion;
    delete fields.today;
    Object.assign(t, fields);
    t.done = t.status === 'done';
    t.version = Number(t.version) + 1;
    state.writes.push({ method, path, body });
    return { status: 200, body: fullTask(t) };
  }
  return null;
}

/** Sends a message on the open mocked live stream(s) of the page. */
export async function pushStream(page: Page, message: unknown): Promise<void> {
  await page.evaluate((m) => {
    (window as unknown as { __pushStream: (m: unknown) => void }).__pushStream(m);
  }, message);
}

/** How many times the page opened the live stream. */
export async function streamConnects(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __streamConnects: number }).__streamConnects);
}
