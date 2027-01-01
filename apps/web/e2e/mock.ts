import type { Page, Route } from '@playwright/test';
import type { Relay } from './collab-relay.ts';

/**
 * A mocked Keycloak (discovery, authorize, token, revoke, end-session) and API for the e2e tests: no real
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

function tokens(expiresIn: number, scope = 'openid profile email offline_access') {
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
    scope,
  };
}

export interface OidcMock {
  /** Authorize requests seen (their query). */
  authorize: URLSearchParams[];
  /** Grant types posted to the token endpoint. */
  grants: string[];
  /** End-session requests seen. */
  logout: URLSearchParams[];
  /** Revocation requests seen (their form). */
  revoke: URLSearchParams[];
}

export async function mockOidc(
  page: Page,
  opts: {
    expiresIn?: number;
    refreshFails?: boolean;
    /** The SSO session is gone: only refresh_token grants (offline tokens) succeed. */
    ssoExpired?: boolean;
    /** The revocation endpoint's status (default 200). */
    revokeStatus?: number;
    /** The scope the token endpoint grants (default with `offline_access`). */
    scope?: string;
  } = {},
): Promise<OidcMock> {
  const seen: OidcMock = { authorize: [], grants: [], logout: [], revoke: [] };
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
        revocation_endpoint: `${base}/revoke`,
        userinfo_endpoint: `${base}/userinfo`,
        jwks_uri: `${base}/certs`,
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname.endsWith('/auth')) {
      seen.authorize.push(url.searchParams);
      if (opts.ssoExpired) return route.fulfill({ status: 200, body: 'Keycloak login page' });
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
      if (grant !== 'refresh_token' && opts.ssoExpired)
        return json(route, 400, { error: 'invalid_grant' });
      return json(route, 200, tokens(opts.expiresIn ?? 300, opts.scope));
    }
    if (url.pathname.endsWith('/revoke')) {
      seen.revoke.push(new URLSearchParams(req.postData() ?? ''));
      return route.fulfill({ status: opts.revokeStatus ?? 200, headers: cors });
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
  /** Events (agenda and calendar step), wall clock in UTC (the e2e browser zone). */
  events: E2eEvent[];
  /** Documents (editor step): metadata; the text is in the collab relay. */
  documents: Record<string, unknown>[];
  /** Project → document links. */
  docLinks: { id: string; projectId: string; docId: string }[];
  /** The in-process collab relay (revisions, preview content), when the spec started one. */
  relay?: Relay;
  /** Inbox items (API shape, `e2eInbox`), areas, archive, trash and Resources root entries. */
  inbox: Record<string, unknown>[];
  areas: Record<string, unknown>[];
  archive: Record<string, unknown>[];
  trash: Record<string, unknown>[];
  resources: Record<string, unknown>[];
  /** Answer every request with this status (e.g. 401). */
  failWith?: number;
  /** The mock's clock (ISO instant) for the agenda's today; default the real time (visual snapshots freeze it). */
  now?: string;
  /** Space members (`GET …/members`) and former members (`?former=true`); default none. */
  members: Record<string, unknown>[];
  formerMembers: Record<string, unknown>[];
  /** `GET /api/search` hits (Zod `SearchItem`), answered for any `q`; default none. */
  search: Record<string, unknown>[];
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
    events?: E2eEvent[];
    documents?: Record<string, unknown>[];
    relay?: Relay;
    inbox?: Record<string, unknown>[];
    areas?: Record<string, unknown>[];
    archive?: Record<string, unknown>[];
    trash?: Record<string, unknown>[];
    resources?: Record<string, unknown>[];
    now?: string;
    members?: Record<string, unknown>[];
    formerMembers?: Record<string, unknown>[];
    search?: Record<string, unknown>[];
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
    events: init.events ?? [],
    documents: init.documents ?? [],
    docLinks: [],
    relay: init.relay,
    inbox: init.inbox ?? [],
    areas: init.areas ?? [],
    archive: init.archive ?? [],
    trash: init.trash ?? [],
    resources: init.resources ?? [],
    failWith: init.failWith,
    now: init.now,
    members: init.members ?? [],
    formerMembers: init.formerMembers ?? [],
    search: init.search ?? [],
  };
  if (init.relay)
    init.relay.bumpVersion = (id) => {
      const d = state.documents.find((x) => x.id === id);
      if (!d) return 1;
      d.version = Number(d.version) + 1;
      return Number(d.version);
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
    // the space switcher's "Deleted spaces" count
    if (path === '/api/spaces/trash' && req.method() === 'GET')
      return json(route, 200, { spaces: [] });
    if (path === '/api/search' && req.method() === 'GET')
      return json(route, 200, { items: state.search, nextCursor: null, textSearched: true });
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
    column: 0,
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
    home: 'tasks',
    folderId: null,
    homePath: [],
    assignee: null,
    repeatRule: null,
    repeatMode: 'by_schedule',
    completedAt: null,
    version: 1,
    createdAt: TS,
    updatedAt: TS,
  };
}

const card = { openTasks: [], openTaskCount: 0, docCount: 0, upcomingEventCount: 0, areas: [] };

/** An event of the mocked API: timed, in UTC; `rrule` only `FREQ=WEEKLY` (or none). */
export interface E2eEvent {
  id: string;
  title: string;
  startLocal: string;
  endLocal: string;
  rrule: string | null;
  version: number;
  /** Moved occurrences ("Only this event"): key → new local times. */
  exceptions: Record<string, { fields: { startLocal: string; endLocal: string } }>;
  /** An all-day event (2026-12-30): its dates, end inclusive (`startLocal`/`endLocal` unused). */
  allDay?: boolean;
  startDate?: string | null;
  endDate?: string | null;
}

/** An all-day event over `startDate`–`endDate` (end inclusive). */
export function e2eAllDayEvent(
  n: number,
  title: string,
  startDate: string,
  endDate: string,
): E2eEvent {
  return {
    ...e2eEvent(n, title, `${startDate}T00:00`, `${endDate}T00:00`),
    allDay: true,
    startDate,
    endDate,
  };
}

export function e2eEvent(
  n: number,
  title: string,
  startLocal: string,
  endLocal: string,
  rrule: string | null = null,
): E2eEvent {
  return {
    id: `00000000-0000-4000-8000-${String(5000 + n).padStart(12, '0')}`,
    title,
    startLocal,
    endLocal,
    rrule,
    version: 1,
    exceptions: {},
  };
}

const iso = (local: string) => `${local}:00.000Z`;
const addDaysIso = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function fullEvent(e: E2eEvent) {
  return {
    ...base(e.id, FAMILY),
    version: e.version,
    home: 'calendar',
    folderId: null,
    title: e.title,
    description: '',
    ...(e.allDay
      ? {
          allDay: true,
          startLocal: null,
          endLocal: null,
          startDate: e.startDate,
          endDate: e.endDate,
          startsAt: `${e.startDate}T00:00:00.000Z`,
          endsAt: `${addDaysIso(e.endDate ?? '', 1)}T00:00:00.000Z`,
          recurrenceEndsAt: e.rrule ? null : `${addDaysIso(e.endDate ?? '', 1)}T00:00:00.000Z`,
        }
      : {
          allDay: false,
          startLocal: e.startLocal,
          endLocal: e.endLocal,
          startDate: null,
          endDate: null,
          startsAt: iso(e.startLocal),
          endsAt: iso(e.endLocal),
          recurrenceEndsAt: e.rrule ? null : iso(e.endLocal),
        }),
    timezone: 'UTC',
    rrule: e.rrule,
    exceptions: e.exceptions,
    location: null,
    position: 'a0',
  };
}

/** The occurrences of the events overlapping `[from, to)` (dates, UTC). */
function occurrences(state: ApiState, from: string, to: string) {
  const out: Record<string, unknown>[] = [];
  for (const e of state.events) {
    if (e.allDay && e.startDate && e.endDate) {
      if (e.endDate < from || e.startDate >= to) continue;
      out.push({
        eventId: e.id,
        key: e.startDate,
        title: e.title,
        startsAt: `${e.startDate}T00:00:00.000Z`,
        endsAt: `${addDaysIso(e.endDate, 1)}T00:00:00.000Z`,
        allDay: true,
        startDate: e.startDate,
        endDate: e.endDate,
        timezone: 'UTC',
        recurring: false,
        modified: false,
        location: null,
        home: 'calendar',
      });
      continue;
    }
    const span = Date.parse(iso(e.endLocal)) - Date.parse(iso(e.startLocal));
    const starts: string[] = [];
    if (e.rrule) {
      for (let d = e.startLocal.slice(0, 10); d < to; d = addDaysIso(d, 7))
        starts.push(`${d}${e.startLocal.slice(10)}`);
    } else starts.push(e.startLocal);
    for (const key of starts) {
      const moved = e.exceptions[key]?.fields;
      const start = moved?.startLocal ?? key;
      const end =
        moved?.endLocal ?? new Date(Date.parse(iso(key)) + span).toISOString().slice(0, 16);
      if (end.slice(0, 10) < from || start.slice(0, 10) >= to) continue;
      out.push({
        eventId: e.id,
        key,
        title: e.title,
        startsAt: iso(start),
        endsAt: iso(end),
        allDay: false,
        timezone: 'UTC',
        recurring: e.rrule !== null,
        modified: moved !== undefined,
        location: null,
        home: 'calendar',
      });
    }
  }
  return out.sort((a, b) => (String(a.startsAt) < String(b.startsAt) ? -1 : 1));
}

/** Projects / areas in a list's order: manual = (column, position); title; others by position. */
function sortCards(cards: Record<string, unknown>[], sort: string | null) {
  const key = (p: Record<string, unknown>) =>
    sort === 'title'
      ? String(p.title)
      : sort === 'manual' || sort === null
        ? `${Number(p.column ?? 0)}:${String(p.position)}`
        : String(p.position);
  return [...cards].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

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
    const items = sortCards(state.projects, sort);
    if (url.searchParams.get('order') === 'desc' && sort !== 'manual') items.reverse();
    return page(items.map((p) => ({ ...p, ...card })));
  }
  if (/^\/api\/spaces\/[^/]+\/areas$/.test(path) && method === 'GET')
    return page(
      sortCards(state.areas, url.searchParams.get('sort')).map((a) => ({
        ...a,
        openTasks: [],
        openTaskCount: 0,
        docCount: 0,
        upcomingEventCount: 0,
        projects: [],
      })),
    );
  if (/^\/api\/spaces\/[^/]+\/tasks$/.test(path) && method === 'GET') {
    // the Tasks view's status and project filters (the other filters are not modelled)
    const status = url.searchParams.get('status')?.split(',');
    const includeDone = url.searchParams.get('includeDone') === 'true';
    const projectId = url.searchParams.get('projectId');
    return page(
      state.tasks.filter((t) => {
        const s = String(t.status);
        if (status ? !status.includes(s) : !includeDone && s === 'done') return false;
        if (projectId && !state.links.some((l) => l.projectId === projectId && l.taskId === t.id))
          return false;
        return true;
      }),
    );
  }
  if (/^\/api\/spaces\/[^/]+\/inbox$/.test(path) && method === 'GET') return page(state.inbox);
  if (/^\/api\/spaces\/[^/]+\/counts$/.test(path) && method === 'GET')
    return {
      status: 200,
      body: {
        inbox: state.inbox.length,
        inboxReady: state.inbox.filter((i) => i.type !== 'inbox').length,
        projects: state.projects.filter((p) => p.status !== 'completed').length,
        areas: state.areas.length,
        tasks: state.tasks.filter((t) => t.status !== 'done').length,
      },
    };
  // Capture and classify (capture-classify PR 12): a neutral entry, its type change (single and
  // batch, the Inbox row switches kind) and Ready (single and batch: it leaves the Inbox)
  const homeOf = (kind: unknown) =>
    kind === 'task' ? 'tasks' : kind === 'event' ? 'calendar' : 'resources';
  const asKind = (row: Record<string, unknown>, kind: string) => {
    const template = e2eInbox(String(row.spaceId)).find((i) => i.type === kind);
    const title =
      String(row.title ?? '') || String(row.description ?? '').split('\n')[0] || 'Untitled';
    const next: Record<string, unknown> =
      kind === 'inbox'
        ? {
            ...base(String(row.id), String(row.spaceId)),
            type: 'inbox',
            home: 'inbox',
            folderId: null,
            title,
            description: '',
            links: row.links ?? [],
          }
        : { ...template, id: row.id, title, links: row.links ?? [] };
    next.version = Number(row.version) + 1;
    state.inbox = state.inbox.map((i) => (i.id === row.id ? next : i));
    return next;
  };
  if (path === '/api/inbox-entries' && method === 'POST') {
    const b = body as { spaceId: string; title?: string; description?: string };
    const n = state.inbox.length + state.writes.length + 1;
    const entry = {
      ...base(`00000000-0000-4000-8000-${String(8800 + n).padStart(12, '0')}`, b.spaceId),
      type: 'inbox',
      home: 'inbox',
      folderId: null,
      title: b.title ?? '',
      description: b.description ?? '',
      links: [],
    };
    state.inbox.unshift(entry);
    state.writes.push({ method, path, body });
    return { status: 201, body: entry };
  }
  const entryGet = /^\/api\/inbox-entries\/([^/]+)$/.exec(path);
  if (entryGet && method === 'GET') {
    const e = state.inbox.find((i) => i.id === entryGet[1]);
    return e ? { status: 200, body: e } : { status: 404, body: { error: 'not_found' } };
  }
  const kindOne = /^\/api\/items\/([0-9a-f-]{36})\/kind$/.exec(path);
  if (kindOne && method === 'POST') {
    const row = state.inbox.find((i) => i.id === kindOne[1]);
    if (!row) return { status: 404, body: { error: 'not_found' } };
    state.writes.push({ method, path, body });
    const previousKind = row.type;
    const item = asKind(row, (body as { kind: string }).kind);
    return { status: 200, body: { item, previousKind, carried: ['title'], warnings: [] } };
  }
  if (path === '/api/items/kind-batch' && method === 'POST') {
    state.writes.push({ method, path, body });
    const b = body as { items: { id: string; kind: string }[] };
    return {
      status: 200,
      body: {
        results: b.items.map((e) => {
          const row = state.inbox.find((i) => i.id === e.id);
          if (!row) return { error: 'not_found' };
          const previousKind = row.type;
          return { ok: true, item: asKind(row, e.kind), previousKind, carried: [], warnings: [] };
        }),
      },
    };
  }
  const sendOne = (e: { id: string; folderId?: string | null }) => {
    const row = state.inbox.find((i) => i.id === e.id);
    if (!row) return { error: 'not_in_inbox' };
    if (row.type === 'inbox') return { error: 'not_classified' };
    state.inbox = state.inbox.filter((i) => i !== row);
    const item: Record<string, unknown> = { ...row };
    delete item.type;
    delete item.links;
    const sent = {
      ...item,
      home: homeOf(row.type),
      folderId: e.folderId ?? null,
      version: Number(row.version) + 1,
    };
    if (row.type === 'task') state.tasks.push(sent);
    return { ok: true, item: sent };
  };
  const sendPath = /^\/api\/items\/([0-9a-f-]{36})\/send$/.exec(path);
  if (sendPath && method === 'POST') {
    state.writes.push({ method, path, body });
    const r = sendOne({ id: sendPath[1]!, ...(body as object) });
    return 'error' in r ? { status: 409, body: r } : { status: 200, body: r.item };
  }
  if (path === '/api/items/send-batch' && method === 'POST') {
    state.writes.push({ method, path, body });
    const b = body as { items: { id: string; folderId?: string | null }[] };
    return { status: 200, body: { results: b.items.map(sendOne) } };
  }
  const itemMove = /^\/api\/(tasks|documents|events)\/([^/]+)\/move$/.exec(path);
  if (itemMove && method === 'POST') {
    state.writes.push({ method, path, body });
    const [, plural, id] = itemMove;
    const b = (body ?? {}) as { home?: string; folderId?: string | null };
    if (b.home === 'inbox') {
      const task = plural === 'tasks' ? state.tasks.find((t) => t.id === id) : undefined;
      if (task) {
        state.tasks = state.tasks.filter((t) => t.id !== id);
        const restored = { ...task, type: 'task', home: 'inbox', folderId: null, links: [] };
        state.inbox = [restored, ...state.inbox];
        return { status: 200, body: restored };
      }
    }
    return { status: 200, body: { id, home: b.home ?? 'inbox', folderId: b.folderId ?? null } };
  }
  // Inbox row menu: Delete (to the Trash) and its Undo (restore) of an Inbox item
  const itemDelete = /^\/api\/(tasks|documents|events|inbox-entries)\/([^/]+)$/.exec(path);
  if (itemDelete && method === 'DELETE' && state.inbox.some((i) => i.id === itemDelete[2])) {
    const gone = state.inbox.find((i) => i.id === itemDelete[2])!;
    state.inbox = state.inbox.filter((i) => i !== gone);
    state.trash.push(gone);
    state.writes.push({ method, path, body: null });
    return { status: 200, body: {} };
  }
  const itemRestore = /^\/api\/(tasks|documents|events|inbox-entries)\/([^/]+)\/restore$/.exec(
    path,
  );
  if (itemRestore && method === 'POST' && state.trash.some((i) => i.id === itemRestore[2])) {
    const back = state.trash.find((i) => i.id === itemRestore[2])!;
    state.trash = state.trash.filter((i) => i !== back);
    state.inbox.unshift(back);
    state.writes.push({ method, path, body });
    return { status: 200, body: back };
  }
  if (/^\/api\/spaces\/[^/]+\/archive$/.test(path) && method === 'GET') return page(state.archive);
  if (/^\/api\/spaces\/[^/]+\/trash$/.test(path) && method === 'GET') return page(state.trash);
  if (/^\/api\/spaces\/[^/]+\/resources$/.test(path) && method === 'GET')
    return page(state.resources);
  if (/^\/api\/spaces\/[^/]+\/folders$/.test(path) && method === 'GET')
    return {
      status: 200,
      body: {
        folders: state.resources
          .filter((e) => e.entry === 'folder')
          .map((f) => ({ id: f.id, parentId: null, title: f.title, position: f.position })),
      },
    };
  if (/^\/api\/spaces\/[^/]+\/members$/.test(path))
    return {
      status: 200,
      body: {
        members: url.searchParams.get('former') === 'true' ? state.formerMembers : state.members,
      },
    };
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
  const move = /^\/api\/(projects|areas)\/([^/]+)\/move$/.exec(path);
  if (move && method === 'POST') {
    const all = move[1] === 'projects' ? state.projects : state.areas;
    const p = all.find((x) => x.id === move[2]);
    const b = body as { position?: string; column?: number };
    if (p) {
      if (b.column !== undefined) p.column = b.column;
      if (b.position !== undefined) p.position = b.position;
      else {
        // a new column without a position appends to it
        const last = all
          .filter((x) => x !== p && x.column === p.column)
          .map((x) => String(x.position))
          .sort()
          .pop();
        p.position = `${last ?? 'a'}V`;
      }
    }
    state.writes.push({ method, path, body });
    return { status: 200, body: p };
  }
  const fullTask = (t: Record<string, unknown>) => ({
    ...base(String(t.id), FAMILY),
    version: t.version,
    home: t.home ?? 'tasks',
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
    completionsCount: ((t.completionLog ?? []) as unknown[]).length,
    lastCompletedAt:
      ((t.completionLog ?? []) as { completedAt?: string }[])[0]?.completedAt ?? null,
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
  const areaGet = /^\/api\/areas\/([^/]+)$/.exec(path);
  if (areaGet && method === 'GET') {
    const a = state.areas.find((x) => x.id === areaGet[1]);
    return a ? { status: 200, body: a } : { status: 404, body: { error: 'not_found' } };
  }
  // an area's linked tasks reuse `links` (owner id in `projectId`)
  const areaLinks = /^\/api\/areas\/([^/]+)\/links$/.exec(path);
  if (areaLinks && method === 'GET')
    return {
      status: 200,
      body: {
        projects: [],
        items: state.links
          .filter((l) => l.projectId === areaLinks[1])
          .map((l) => linkEntry(l, 'task')),
        hiddenArchivedCount: 0,
      },
    };
  const projectLinks = /^\/api\/projects\/([^/]+)\/links$/.exec(path);
  if (projectLinks && method === 'GET')
    return {
      status: 200,
      body: {
        areas: [],
        items: [
          ...state.links
            .filter((l) => l.projectId === projectLinks[1])
            .map((l) => linkEntry(l, 'task')),
          ...state.docLinks
            .filter((l) => l.projectId === projectLinks[1])
            .map((l) => {
              const d = state.documents.find((x) => x.id === l.docId)!;
              return { linkId: l.id, position: 'b0', id: d.id, title: d.title, type: 'document' };
            }),
        ],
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
  // routines (a daily rule only): complete logs a completion and moves the due date one day; only the
  // latest completion is undone, and only while the task is at the version it produced
  const toLogEntry = (
    t: Record<string, unknown>,
    c: Record<string, unknown>,
    overrides: Record<string, unknown> = {},
  ) => {
    const at = String(c.completedAt);
    return {
      id: c.id,
      spaceId: t.spaceId ?? FAMILY,
      taskId: t.id,
      kind: 'completion',
      userId: c.completedBy ?? '00000000-0000-4000-8000-0000000000aa',
      occurredAt: at,
      source: null,
      startedAt: null,
      endedAt: null,
      durationSeconds: null,
      eventId: null,
      completionId: null,
      fromStatus: null,
      toStatus: null,
      dueDate: c.dueDate ?? null,
      nextDueDate: c.nextDueDate ?? null,
      taskVersion: c.taskVersion ?? null,
      voidedAt: null,
      voidedBy: null,
      note: '',
      createdAt: at,
      updatedAt: at,
      ...overrides,
    };
  };
  const completed = /^\/api\/tasks\/([^/]+)\/complete$/.exec(path);
  if (completed && method === 'POST') {
    const t = state.tasks.find((x) => x.id === completed[1]);
    if (!t) return { status: 404, body: { error: 'not_found' } };
    state.writes.push({ method, path, body });
    t.version = Number(t.version) + 1;
    const nowIso = new Date(state.now ?? Date.now()).toISOString();
    const log = (t.completionLog ?? []) as Record<string, unknown>[];
    if (!t.repeatRule) {
      t.status = 'done';
      t.done = true;
      const completion = {
        id: `00000000-0000-4000-8000-${String(8000 + log.length + 1).padStart(12, '0')}`,
        completedAt: nowIso,
        completedBy: '00000000-0000-4000-8000-0000000000aa',
        dueDate: t.dueDate ?? null,
        nextDueDate: null,
        taskVersion: t.version,
      };
      return { status: 200, body: { task: fullTask(t), entry: toLogEntry(t, completion) } };
    }
    const due =
      (t.dueDate as string | null) ??
      (body as { completedOn?: string } | undefined)?.completedOn ??
      nowIso.slice(0, 10);
    const nextDueDate =
      body && typeof body === 'object' && 'nextDueDate' in body
        ? ((body as { nextDueDate: string | null }).nextDueDate ?? null)
        : addDaysIso(due, 1);
    const completion = {
      id: `00000000-0000-4000-8000-${String(8000 + log.length + 1).padStart(12, '0')}`,
      completedAt: nowIso,
      completedBy: '00000000-0000-4000-8000-0000000000aa',
      dueDate: t.dueDate ?? null,
      nextDueDate,
      durationSeconds: 0,
      timeLogCount: 0,
      taskVersion: t.version,
    };
    t.completionLog = [completion, ...log];
    t.dueDate = completion.nextDueDate;
    return { status: 200, body: { task: fullTask(t), entry: toLogEntry(t, completion) } };
  }
  const taskLogList = /^\/api\/tasks\/([^/]+)\/log$/.exec(path);
  if (taskLogList && method === 'GET') {
    const t = state.tasks.find((x) => x.id === taskLogList[1]);
    if (!t) return { status: 404, body: { error: 'not_found' } };
    const limit = Number(url.searchParams.get('limit') ?? 100);
    const log = (t.completionLog ?? []) as Record<string, unknown>[];
    return {
      status: 200,
      body: {
        entries: log.slice(0, limit).map((c) => toLogEntry(t, c)),
        nextCursor: null,
        stats: {
          completions: log.length,
          lastCompletedAt: (log[0]?.completedAt as string | undefined) ?? null,
          totalSeconds: 0,
          unlinkedSeconds: 0,
        },
      },
    };
  }
  const completionList = /^\/api\/tasks\/([^/]+)\/completions$/.exec(path);
  if (completionList && method === 'GET') {
    const t = state.tasks.find((x) => x.id === completionList[1]);
    if (!t) return { status: 404, body: { error: 'not_found' } };
    const limit = Number(url.searchParams.get('limit') ?? 100);
    const log = (t.completionLog ?? []) as Record<string, unknown>[];
    return {
      status: 200,
      body: {
        items: log.slice(0, limit).map((c) => ({ durationSeconds: 0, timeLogCount: 0, ...c })),
        nextCursor: null,
      },
    };
  }
  const undoLog = /^\/api\/task-log\/([^/]+)\/undo$/.exec(path);
  if (undoLog && method === 'POST') {
    let t: Record<string, unknown> | undefined;
    let c: Record<string, unknown> | undefined;
    for (const task of state.tasks) {
      const log = (task.completionLog ?? []) as Record<string, unknown>[];
      const found = log.find((x) => x.id === undoLog[1]);
      if (found) {
        t = task;
        c = found;
        break;
      }
    }
    if (!t || !c) return { status: 404, body: { error: 'not_found' } };
    const log = (t.completionLog ?? []) as Record<string, unknown>[];
    state.writes.push({ method, path, body });
    const baseVersion = (body as { baseVersion?: number } | undefined)?.baseVersion;
    if (
      log[0] !== c ||
      c.taskVersion !== t.version ||
      (baseVersion !== undefined && baseVersion !== t.version)
    )
      return {
        status: 409,
        body: { error: 'conflict', current: fullTask(t), conflictingFields: ['version'] },
      };
    t.completionLog = log.slice(1);
    t.dueDate = c.dueDate;
    t.version = Number(t.version) + 1;
    const nowIso = new Date(state.now ?? Date.now()).toISOString();
    return {
      status: 200,
      body: {
        task: fullTask(t),
        entry: toLogEntry(t, c, {
          voidedAt: nowIso,
          voidedBy: '00000000-0000-4000-8000-0000000000aa',
          updatedAt: nowIso,
        }),
      },
    };
  }
  const taskRead = (t: Record<string, unknown>) => fullTask(t);
  const docs = documentRoute(state, method, path, body);
  if (docs) return docs;
  if (/^\/api\/spaces\/[^/]+\/agenda$/.test(path) && method === 'GET') {
    const nowIso = new Date(state.now ?? Date.now()).toISOString();
    const today = nowIso.slice(0, 10);
    const tomorrow = addDaysIso(today, 1);
    const agendaTask = (t: Record<string, unknown>) => ({
      kind: 'task',
      id: t.id,
      title: t.title,
      status: t.status,
      done: t.status === 'done',
      dueDate: t.dueDate ?? null,
      completedAt: t.completedAt ?? null,
      completedBy: t.completedBy ?? null,
      isRoutine: Boolean(t.repeatRule),
      assignee: null,
      version: t.version,
      home: t.home ?? 'tasks',
      links: t.agendaLinks ?? [],
    });
    // the filters the e2e checks on the rows (types, showDone, showPast); assignees and links are
    // checked on the request
    const q = url.searchParams;
    const types = (q.get('types') ?? 'tasks,events,deadlines').split(',');
    const day = (d: string) => [
      ...occurrences(state, d, addDaysIso(d, 1))
        .map((o) => ({
          ...o,
          kind: 'event',
          id: o.eventId,
          ended: String(o.endsAt) <= nowIso && d === today,
          dayIndex: 1,
          dayCount: 1,
          home: 'calendar',
          links: [],
        }))
        .filter(() => types.includes('events'))
        .filter((e) => q.get('showPast') !== 'false' || !e.ended),
      ...state.projects
        .filter((p) => types.includes('deadlines') && p.deadline === d)
        .map((p) => ({
          kind: 'project_deadline',
          id: p.id,
          title: p.title,
          deadline: p.deadline,
          status: p.status ?? 'active',
          links: [],
        })),
      ...state.tasks
        .filter((t) => types.includes('tasks') && t.dueDate === d)
        .filter((t) => q.get('showDone') !== 'false' || t.status !== 'done')
        .map(agendaTask),
      ...state.tasks
        .filter(() => types.includes('tasks') && q.get('showDone') !== 'false')
        .flatMap((t) =>
          ((t.completionLog ?? []) as Record<string, unknown>[])
            .filter((c) => String(c.completedAt).slice(0, 10) === d)
            .map((c) => ({
              kind: 'routine_completion',
              id: c.id,
              taskId: t.id,
              title: t.title,
              done: true,
              isRoutine: true,
              completedAt: c.completedAt,
              completedBy: c.completedBy,
              dueDate: c.dueDate,
              home: t.home ?? 'tasks',
              links: [],
            })),
        ),
    ];
    // Now: timed occurrences of today in progress at the mock's clock
    const todayRows = day(today);
    const nowRows = todayRows.filter(
      (r) =>
        r.kind === 'event' &&
        !(r as { allDay?: boolean }).allDay &&
        String((r as { startsAt?: string }).startsAt) <= nowIso &&
        String((r as { endsAt?: string }).endsAt) > nowIso,
    );
    return {
      status: 200,
      body: {
        now: nowRows,
        overdue: [],
        overdueTotal: 0,
        today: todayRows,
        tomorrow: url.searchParams.get('showTomorrow') === 'false' ? [] : day(tomorrow),
        truncated: { today: false, tomorrow: false },
      },
    };
  }
  if (/^\/api\/spaces\/[^/]+\/calendar$/.test(path) && method === 'GET') {
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';
    return {
      status: 200,
      body: {
        events: occurrences(state, from, to),
        tasks: state.tasks
          .filter((t) => typeof t.dueDate === 'string' && t.dueDate >= from && t.dueDate < to)
          .map(taskRead),
        projects: [],
      },
    };
  }
  if (path === '/api/events' && method === 'POST') {
    const b = body as {
      title: string;
      startLocal: string;
      endLocal: string;
      allDay?: boolean;
      startDate?: string;
      endDate?: string;
    };
    const e =
      b.allDay && b.startDate && b.endDate
        ? e2eAllDayEvent(state.events.length + 100, b.title, b.startDate, b.endDate)
        : e2eEvent(state.events.length + 100, b.title, b.startLocal, b.endLocal);
    state.events.push(e);
    state.writes.push({ method, path, body });
    return { status: 201, body: fullEvent(e) };
  }
  const eventLinks = /^\/api\/events\/([^/]+)\/links$/.exec(path);
  if (eventLinks && method === 'GET')
    return {
      status: 200,
      body: { home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] },
    };
  const occurrence = /^\/api\/events\/([^/]+)\/occurrences\/([^/]+)$/.exec(path);
  if (occurrence && method === 'PATCH') {
    const e = state.events.find((x) => x.id === occurrence[1]);
    if (!e) return { status: 404, body: { error: 'not_found' } };
    const b = body as { scope: string; startLocal?: string; endLocal?: string };
    const key = decodeURIComponent(occurrence[2]!);
    if (b.scope === 'this' && b.startLocal && b.endLocal)
      e.exceptions[key] = { fields: { startLocal: b.startLocal, endLocal: b.endLocal } };
    e.version += 1;
    state.writes.push({ method, path, body });
    return { status: 200, body: { event: fullEvent(e) } };
  }
  const event = /^\/api\/events\/([^/]+)$/.exec(path);
  if (event && method === 'GET') {
    const e = state.events.find((x) => x.id === event[1]);
    return e ? { status: 200, body: fullEvent(e) } : { status: 404, body: { error: 'not_found' } };
  }
  if (event && method === 'PATCH') {
    const e = state.events.find((x) => x.id === event[1]);
    if (!e) return { status: 404, body: { error: 'not_found' } };
    const fields = { ...(body as Record<string, unknown>) };
    delete fields.baseVersion;
    Object.assign(e, fields);
    e.version += 1;
    state.writes.push({ method, path, body });
    return { status: 200, body: fullEvent(e) };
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

/** A document's metadata as the API returns it. */
export function e2eDocument(n: number, title: string, spaceId = FAMILY) {
  return {
    ...base(`00000000-0000-4000-8000-${String(5000 + n).padStart(12, '0')}`, spaceId),
    home: 'resources',
    folderId: null,
    title,
    description: '',
    position: `a${n}`,
  };
}

/** Document routes (editor step); null when not handled. */
function documentRoute(
  state: ApiState,
  method: string,
  path: string,
  body: unknown,
): { status: number; body: unknown } | null {
  const notFound = { status: 404, body: { error: 'not_found' } };
  if (path === '/api/documents' && method === 'POST') {
    const b = body as { spaceId: string; title: string; linkTo?: { type: string; id: string }[] };
    const d = e2eDocument(state.documents.length + 1, b.title, b.spaceId);
    state.documents.push(d);
    for (const o of b.linkTo ?? [])
      state.docLinks.push({
        id: `00000000-0000-4000-8000-${String(9500 + state.docLinks.length + 1).padStart(12, '0')}`,
        projectId: o.id,
        docId: d.id,
      });
    state.writes.push({ method, path, body });
    return { status: 201, body: d };
  }
  const m = /^\/api\/documents\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return null;
  const d = state.documents.find((x) => x.id === m[1]);
  if (!d) return notFound;
  const rest = m[2] ?? '';
  if (rest === '' && method === 'GET') return { status: 200, body: d };
  if (rest === '' && method === 'PATCH') {
    const fields = { ...(body as Record<string, unknown>) };
    delete fields.baseVersion;
    Object.assign(d, fields);
    d.version = Number(d.version) + 1;
    state.writes.push({ method, path, body });
    return { status: 200, body: d };
  }
  if (rest === '/links' && method === 'GET')
    return {
      status: 200,
      body: {
        home: { type: 'resources', folderPath: [] },
        projects: state.docLinks
          .filter((l) => l.docId === d.id)
          .map((l) => {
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
          }),
        areas: [],
      },
    };
  const revs = state.relay?.revisions.get(String(d.id)) ?? [];
  if (rest === '/revisions' && method === 'GET')
    return {
      status: 200,
      body: {
        items: [...revs].reverse().map((r) => ({
          version: r.version,
          authorIds: ['00000000-0000-4000-8000-0000000000aa'],
          changedFields: ['content'],
          createdAt: r.createdAt,
          kind: r.restore ? 'restore' : 'checkpoint',
          entityKind: 'document',
          ...(r.manual ? { manual: true } : {}),
        })),
        nextCursor: null,
      },
    };
  const content = /^\/revisions\/(\d+)\/content$/.exec(rest);
  if (content && method === 'GET') {
    const version = Number(content[1]);
    return {
      status: 200,
      body: { version, content: state.relay?.contentAt(String(d.id), version) ?? [] },
    };
  }
  return null;
}

/** An area as the API returns it. */
export function e2eArea(n: number, title: string, spaceId = FAMILY) {
  return {
    ...base(`00000000-0000-4000-8000-${String(2000 + n).padStart(12, '0')}`, spaceId),
    title,
    description: '',
    position: `a${n}`,
    column: 0,
    activityAt: TS,
  };
}

/** Realistic Inbox items of a space (sample names only): two tasks, a document and an event. */
export function e2eInbox(spaceId = FAMILY): Record<string, unknown>[] {
  const id = (n: number) => `00000000-0000-4000-8000-${String(7000 + n).padStart(12, '0')}`;
  const item = { home: 'inbox', folderId: null, position: 'a0', links: [] };
  const task = (n: number, title: string, dueDate: string | null) => ({
    ...base(id(n), spaceId),
    ...item,
    type: 'task',
    title,
    description: '',
    status: 'todo',
    done: false,
    completedAt: null,
    completedBy: null,
    dueDate,
    assigneeId: null,
    priority: 0,
    repeatRule: null,
    repeatStart: null,
    repeatMode: 'by_schedule',
    completionsCount: 0,
    lastCompletedAt: null,
  });
  return [
    task(1, 'Renew bike insurance', null),
    {
      ...base(id(2), spaceId),
      ...item,
      type: 'document',
      title: 'Ideas for the kitchen shelves',
      description: '',
    },
    {
      ...base(id(3), spaceId),
      ...item,
      type: 'event',
      title: 'Dentist — Maya',
      description: '',
      allDay: false,
      startLocal: '2027-01-08T15:30',
      endLocal: '2027-01-08T16:00',
      startDate: null,
      endDate: null,
      timezone: 'UTC',
      rrule: null,
      exceptions: {},
      startsAt: '2027-01-08T15:30:00.000Z',
      endsAt: '2027-01-08T16:00:00.000Z',
      recurrenceEndsAt: '2027-01-08T16:00:00.000Z',
      location: null,
    },
    task(4, 'Ask landlord about the radiator', '2026-12-22'),
  ];
}
