import { expect, test, type Page, type Route } from '@playwright/test';
import { API, APP, e2eDocument, e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// Pre-deploy fixes (docs/web-gaps.md B2, B3, B4, B8, B9 and the safety items): the search place
// filter from `home`, the leave confirmation on unsent document edits, a failed description save
// keeping the text, the invite "Not now", the missing-email screen and a project 404 screen. Mocked
// API: these routes are registered after `mockApi`, so they run first and fall back to it.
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
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TOKEN = 'e2e-invite-token-predeploy-0123456789abcdef0123456789ab';

/** `fn` answers a request (or returns undefined to fall back to `mockApi`). */
async function extraRoutes(
  page: Page,
  fn: (
    method: string,
    url: URL,
    body: unknown,
  ) => { status: number; body?: unknown } | Promise<'fallback'> | undefined,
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
    if (r instanceof Promise) {
      await r;
      return route.fallback();
    }
    return json(route, r.status, r.body);
  });
}

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

test('search: the place filter tells the Inbox from the Resources root (home)', async ({
  page,
}) => {
  await mockApi(page);
  const hit = (n: number, title: string, home: string) => ({
    type: 'task',
    id: id(6000 + n),
    spaceId: FAMILY,
    spaceName: 'Family',
    title,
    home,
    folderId: null,
    homePath: [],
    archived: false,
  });
  await extraRoutes(page, (method, url) => {
    if (url.pathname === '/api/search' && method === 'GET')
      return {
        status: 200,
        body: {
          items: [hit(1, 'Milk in the inbox', 'inbox'), hit(2, 'Milk at the root', 'resources')],
          nextCursor: null,
          textSearched: true,
        },
      };
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/search?q=milk`);
  const results = page.getByRole('region', { name: 'Search results' });
  await expect(results.getByRole('listitem')).toHaveCount(2);
  const places = page.getByRole('group', { name: 'Places' });
  await places.getByRole('button', { name: 'Inbox' }).click();
  await expect(results.getByRole('listitem')).toHaveCount(1);
  await expect(results.getByRole('link', { name: /in the inbox/ })).toBeVisible();
  await places.getByRole('button', { name: 'Inbox' }).click();
  await places.getByRole('button', { name: 'Resources' }).click();
  await expect(results.getByRole('listitem')).toHaveCount(1);
  await expect(results.getByRole('link', { name: /at the root/ })).toBeVisible();
});

test('document: leaving with an unsent title asks first (and beforeunload is armed)', async ({
  page,
}) => {
  const doc = e2eDocument(1, 'Seeds');
  await mockApi(page, { documents: [doc] });
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await extraRoutes(page, (method, url) => {
    // the title PATCH hangs until released: the change stays unsent
    if (method === 'PATCH' && url.pathname === `/api/documents/${String(doc.id)}`)
      return held.then(() => 'fallback' as const);
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/documents/${String(doc.id)}`);
  const title = page.getByRole('textbox', { name: 'Title' });
  await expect(title).toHaveValue('Seeds');
  await title.fill('Seeds and bulbs');
  await title.press('Enter');
  const armed = () =>
    page.evaluate(() => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    });
  await expect.poll(armed).toBe(true);
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').first().click();
  const dialog = page.getByRole('dialog', { name: 'You have unsent changes. Leave anyway?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${String(doc.id)}$`));
  // once the save went through nothing is asked
  release();
  await expect.poll(armed).toBe(false);
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').first().click();
  await expect(page).not.toHaveURL(new RegExp(`/documents/${String(doc.id)}$`));
});

test('task panel: a failed description save keeps the typed text with Not saved — Retry', async ({
  page,
}) => {
  const task = e2eTask(1, 'Buy milk');
  await mockApi(page, { tasks: [task] });
  let fail = true;
  await extraRoutes(page, (method, url) => {
    if (method === 'PATCH' && url.pathname === `/api/tasks/${task.id}` && fail)
      return { status: 500, body: { error: 'internal_error' } };
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/tasks/${task.id}`);
  const panel = page.getByRole('dialog', { name: 'Task details' });
  const box = panel.getByRole('textbox', { name: 'Description' });
  await box.fill('Two litres, oat if possible');
  await panel.getByRole('textbox', { name: 'Title' }).focus();
  await expect(panel.getByText('Not saved —')).toBeVisible();
  await expect(panel.getByText('Two litres, oat if possible')).toBeVisible();
  fail = false;
  await panel.getByRole('button', { name: 'Retry saving the description' }).click();
  await expect(panel.getByText('Not saved —')).toHaveCount(0);
  await expect(panel.getByText('Two litres, oat if possible')).toBeVisible();
});

test('invite: "Not now" goes to my spaces and leaves the invite pending', async ({ page }) => {
  await mockApi(page);
  let accepted = 0;
  await extraRoutes(page, (method, url) => {
    if (url.pathname === `/api/invites/${TOKEN}` && method === 'GET')
      return {
        status: 200,
        body: {
          spaceId: id(4242),
          spaceName: 'Garden club',
          inviterName: 'Sam Lee',
          inviterAvatarUrl: null,
          role: 'editor',
          expiresAt: '2027-01-01T10:00:00.000Z',
        },
      };
    if (url.pathname === '/api/invites/accept') {
      accepted += 1;
      return { status: 500, body: { error: 'internal_error' } };
    }
    return undefined;
  });
  await page.goto(`/invite/${TOKEN}`);
  await expect(page.getByRole('button', { name: 'Join Garden club' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Decline/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page).toHaveURL(/\/s\/[^/]+\/inbox$/);
  expect(accepted).toBe(0);
});

test('403 missing_email: the missing-email screen, no Retry', async ({ page }) => {
  await mockApi(page);
  await extraRoutes(page, (method, url) => {
    if ((url.pathname === '/api/me' || url.pathname === '/api/spaces') && method === 'GET')
      return { status: 403, body: { error: 'missing_email' } };
    return undefined;
  });
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Your account has no email address.' }),
  ).toBeVisible();
  await expect(page.getByText(/Organizer needs an email to sign you in/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'account console' })).toHaveAttribute(
    'href',
    /\/account$/,
  );
  await expect(page.getByRole('button', { name: 'Try another account' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
});

test('a project that no longer exists shows its screen, not "Couldn’t load"', async ({ page }) => {
  await mockApi(page);
  const gone = id(1999);
  await extraRoutes(page, (method, url) => {
    if (url.pathname.startsWith(`/api/projects/${gone}`))
      return { status: 404, body: { error: 'not_found' } };
    if (url.pathname === '/api/items/resolve' && method === 'POST')
      return { status: 200, body: { items: [{ id: gone, status: 'purged' }] } };
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/projects/${gone}`);
  await expect(page.getByText('This project no longer exists')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to Projects' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
});
