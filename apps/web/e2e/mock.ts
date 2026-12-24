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
  /** Answer every request with this status (e.g. 401). */
  failWith?: number;
}

export async function mockApi(
  page: Page,
  init: { theme?: string; style?: string; failWith?: number } = {},
): Promise<ApiState> {
  const state: ApiState = {
    preferences: { theme: init.theme ?? 'light', weekStart: 'monday', style: init.style ?? 'calm' },
    spaces: [
      { id: FAMILY, name: 'Family', role: 'editor', isPersonal: false, version: 1, memberCount: 4 },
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
    return json(route, 404, { error: 'not_found' });
  });
  return state;
}
