import { expect, test, type Page, type Route } from '@playwright/test';
import { API, APP, e2eTask, FAMILY, mockApi, mockOidc, PERSONAL, signedIn } from './mock.ts';

// Phase 2 (plan section 5, step 7): Cmd+K → open a task; create an invite link and accept it in a
// second browser context (another mocked identity); change the display name; account deletion up to
// the Keycloak redirect with kc_action=delete_account. Mocked API: these routes are registered after
// `mockApi`, so they run first and fall back to it.
test.use({ viewport: { width: 1440, height: 900 } });

const cors = {
  'Access-Control-Allow-Origin': APP,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
};
const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const ALEX = '00000000-0000-4000-8000-0000000000aa';
const KIM = '00000000-0000-4000-8000-0000000000bb';
const TOKEN = 'e2e-invite-token-0123456789abcdef0123456789abcdef';

const meOf = (over: Record<string, unknown> = {}) => ({
  id: ALEX,
  name: 'Alex Morgan',
  displayName: 'Alex Morgan',
  customName: null,
  email: 'alex@example.com',
  emailVerified: true,
  avatarUrl: null,
  preferences: { theme: 'light', weekStart: 'monday', style: 'calm' },
  personalSpaceId: PERSONAL,
  ...over,
});

/** `fn` answers a request (or returns undefined to fall back to `mockApi`). */
async function extraRoutes(
  page: Page,
  fn: (method: string, url: URL, body: unknown) => { status: number; body?: unknown } | undefined,
) {
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fallback();
    const url = new URL(req.url());
    let body: unknown = null;
    try {
      body = req.postDataJSON();
    } catch {
      body = null;
    }
    const r = fn(req.method(), url, body);
    if (!r) return route.fallback();
    if (r.status === 204) return route.fulfill({ status: 204, headers: cors });
    return json(route, r.status, r.body);
  });
}

test('Cmd+K → type → open a task', async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  const task = e2eTask(1, 'Buy milk');
  await mockApi(page, { tasks: [task] });
  await extraRoutes(page, (method, url) => {
    if (url.pathname === '/api/search' && method === 'GET')
      return {
        status: 200,
        body: {
          items: [
            {
              type: 'task',
              id: task.id,
              spaceId: FAMILY,
              spaceName: 'Family',
              title: 'Buy milk',
              home: 'inbox',
              folderId: null,
              homePath: [],
              archived: false,
            },
          ],
          nextCursor: null,
          textSearched: true,
        },
      };
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/projects`);
  await expect(page.getByRole('button', { name: /^Space: ?Family/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Search/ })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await dialog.getByRole('combobox', { name: 'Search' }).fill('milk');
  await expect(dialog.getByRole('option', { name: /Buy milk/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks/${task.id}$`));
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Buy milk');
});

test('create an invite link and accept it in a second browser context', async ({
  page,
  browser,
}) => {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page, { familyRole: 'owner' });
  const invites: Record<string, unknown>[] = [];
  let accepted = false;
  await extraRoutes(page, (method, url, body) => {
    if (url.pathname === `/api/spaces/${FAMILY}/members` && method === 'GET')
      return {
        status: 200,
        body: {
          members: [
            {
              userId: ALEX,
              name: 'Alex Morgan',
              email: 'alex@example.com',
              avatarUrl: null,
              role: 'owner',
            },
          ],
        },
      };
    if (url.pathname === `/api/spaces/${FAMILY}/invites` && method === 'GET')
      return {
        status: 200,
        body: {
          items: invites.map((i) => ({ ...i, status: accepted ? 'used' : 'pending' })),
          nextCursor: null,
        },
      };
    if (url.pathname === `/api/spaces/${FAMILY}/invites` && method === 'POST') {
      const b = body as { email: string; role: string };
      const inv = {
        id: '00000000-0000-4000-8000-00000000c001',
        email: b.email,
        role: b.role,
        createdAt: '2026-12-25T10:00:00.000Z',
        createdBy: ALEX,
        expiresAt: '2027-01-01T10:00:00.000Z',
      };
      invites.push(inv);
      return { status: 201, body: { ...inv, url: `${APP}/invite/${TOKEN}` } };
    }
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/settings`);
  await page.getByRole('textbox', { name: 'Email' }).fill('kim@example.com');
  await page.getByRole('combobox', { name: 'Role', exact: true }).click();
  await page.getByRole('option', { name: 'Viewer' }).click();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = await page.getByRole('textbox', { name: 'Invite link' }).inputValue();
  expect(link).toBe(`${APP}/invite/${TOKEN}`);

  // the invitee: another identity in its own context
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const kim = await other.newPage();
  await signedIn(kim);
  await mockOidc(kim);
  await mockApi(kim);
  await extraRoutes(kim, (method, url, body) => {
    if (url.pathname === '/api/me' && method === 'GET')
      return {
        status: 200,
        body: meOf({
          id: KIM,
          name: 'Kim Park',
          displayName: 'Kim Park',
          email: 'kim@example.com',
        }),
      };
    if (url.pathname === '/api/spaces' && method === 'GET')
      return {
        status: 200,
        body: {
          spaces: [
            {
              id: PERSONAL,
              name: 'Personal',
              role: 'owner',
              isPersonal: true,
              version: 1,
              memberCount: 1,
            },
            ...(accepted
              ? [
                  {
                    id: FAMILY,
                    name: 'Family',
                    role: 'viewer',
                    isPersonal: false,
                    version: 1,
                    memberCount: 2,
                  },
                ]
              : []),
          ],
        },
      };
    if (url.pathname === `/api/invites/${TOKEN}` && method === 'GET')
      return {
        status: 200,
        body: {
          spaceId: FAMILY,
          spaceName: 'Family',
          inviterName: 'Alex Morgan',
          inviterAvatarUrl: null,
          role: 'viewer',
          expiresAt: '2027-01-01T10:00:00.000Z',
        },
      };
    if (url.pathname === '/api/invites/accept' && method === 'POST') {
      expect((body as { token: string }).token).toBe(TOKEN);
      accepted = true;
      return {
        status: 200,
        body: { id: FAMILY, name: 'Family', role: 'viewer', isPersonal: false, version: 1 },
      };
    }
    return undefined;
  });
  await kim.goto(new URL(link).pathname);
  await expect(kim.getByText('Alex Morgan invited you as viewer.')).toBeVisible();
  await kim.getByRole('button', { name: 'Join Family' }).click();
  await expect(kim).toHaveURL(new RegExp(`/s/${FAMILY}/inbox$`));
  await expect(kim.getByText('You joined Family as viewer')).toBeVisible();
  await other.close();

  await page.reload();
  await expect(page.getByRole('list', { name: 'Invites' }).getByText('Accepted')).toBeVisible();
});

test('change the display name (autosave)', async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page);
  let me: Record<string, unknown> = meOf();
  const patches: unknown[] = [];
  await extraRoutes(page, (method, url, body) => {
    if (url.pathname !== '/api/me') return undefined;
    if (method === 'GET') return { status: 200, body: me };
    if (method === 'PATCH') {
      patches.push(body);
      const d = (body as { displayName?: string | null }).displayName;
      if (d !== undefined)
        me = { ...me, customName: d, name: d ?? 'Alex Morgan', displayName: d ?? 'Alex Morgan' };
      return { status: 200, body: me };
    }
    return undefined;
  });
  await page.goto('/settings');
  const field = page.getByRole('textbox', { name: 'Display name' });
  await field.fill('Lex');
  await expect.poll(() => patches).toContainEqual({ displayName: 'Lex' });
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue('Lex');
});

test('delete account: confirmation up to the Keycloak redirect with kc_action=delete_account', async ({
  page,
}) => {
  await signedIn(page);
  const oidc = await mockOidc(page);
  await mockApi(page);
  let deleted: unknown = null;
  await extraRoutes(page, (method, url, body) => {
    if (url.pathname === '/api/me/deletion-check' && method === 'GET')
      return { status: 200, body: { blockedBy: [] } };
    if (url.pathname === '/api/me' && method === 'DELETE') {
      deleted = body;
      return { status: 204 };
    }
    return undefined;
  });
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  const confirm = dialog.getByRole('button', { name: 'Delete account' });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox', { name: /Type your email/ }).fill('alex@example.com');
  await confirm.click();
  await expect.poll(() => oidc.authorize.length).toBeGreaterThan(0);
  expect(oidc.authorize[0]!.get('kc_action')).toBe('delete_account');
  expect(deleted).toEqual({ confirmEmail: 'alex@example.com' });
  expect(oidc.logout).toHaveLength(0);
});
