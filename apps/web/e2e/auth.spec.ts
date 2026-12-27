import { expect, test } from '@playwright/test';
import { FAMILY, mockApi, mockOidc, PERSONAL, signedIn, USER_KEY } from './mock.ts';

test.use({ viewport: { width: 1440, height: 900 } });

test('sign-in button → callback → shell with the real user and spaces', async ({ page }) => {
  const oidc = await mockOidc(page);
  await mockApi(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('heading', { name: 'organizer' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${PERSONAL}/inbox$`));
  const q = oidc.authorize[0]!;
  expect(q.get('kc_idp_hint')).toBe('github');
  expect(q.get('code_challenge_method')).toBe('S256');
  expect(q.get('client_id')).toBe('organizer');
  expect(q.get('scope')).toBe('openid profile email offline_access');
  expect(oidc.grants).toEqual(['authorization_code']);
  await expect(page.getByText('Alex Morgan')).toBeVisible();
  await expect(page.getByText('alex@example.com')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Space: ?Personal/ })).toBeVisible();
  // the user is stored in localStorage (shared by tabs)
  expect(await page.evaluate((k) => localStorage.getItem(k) !== null, USER_KEY)).toBe(true);
});

test('after sign-in browser Back never shows the sign-in screen', async ({ page }) => {
  await mockOidc(page);
  await mockApi(page);
  // notes every document that ever renders the provider buttons, however briefly
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.body?.textContent?.includes('Continue with Google'))
        sessionStorage.setItem('e2e.signInSeen', '1');
    }).observe(document, { childList: true, subtree: true });
  });
  const seen = () => page.evaluate(() => sessionStorage.getItem('e2e.signInSeen'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${PERSONAL}/inbox$`));
  expect(await seen()).toBe('1');
  await page.evaluate(() => sessionStorage.removeItem('e2e.signInSeen'));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/s/${PERSONAL}/inbox$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  expect(await seen()).toBeNull();
});

test('protected deep link → sign-in → back to the link', async ({ page }) => {
  await mockOidc(page);
  await mockApi(page);
  await page.goto(`/s/${FAMILY}/tasks?filter=1#x`);
  await expect(page).toHaveURL(/\/signin$/);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks\\?filter=1#x$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
});

test('invite link while signed out comes back after sign-in', async ({ page }) => {
  await mockOidc(page);
  await mockApi(page);
  await page.goto('/invite/tok_abc');
  await expect(page.getByRole('heading', { name: 'You’ve been invited' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(/\/invite\/tok_abc$/);
});

test('session expired: a failing refresh shows the dialog over the screen', async ({ page }) => {
  const oidc = await mockOidc(page, { expiresIn: 30, refreshFails: true });
  await mockApi(page);
  await page.goto(`/s/${FAMILY}/projects`);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  const dialog = page.getByRole('dialog', { name: 'Session expired' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Your session expired. Sign in again to continue.');
  expect(oidc.grants).toContain('refresh_token');
  await dialog.getByRole('button', { name: 'Sign in again' }).click();
  await expect(page).toHaveURL(/\/signin\?again=1$/);
});

test('space switcher lists spaces (personal first) and switches', async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page);
  await page.goto(`/s/${FAMILY}/inbox`);
  await page.getByRole('button', { name: /^Space: ?Family/ }).click();
  const items = page.getByRole('menuitemradio');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Personal');
  await expect(items.nth(1)).toContainText('Family');
  await expect(items.nth(1)).toContainText('Editor · 4 members');
  await items.nth(0).click();
  await expect(page).toHaveURL(new RegExp(`/s/${PERSONAL}/inbox$`));
  // `/` opens the last-used space
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`/s/${PERSONAL}/inbox$`));
});

test('create space', async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  const api = await mockApi(page);
  await page.goto(`/s/${FAMILY}/inbox`);
  await page.getByRole('button', { name: /^Space: ?Family/ }).click();
  await page.getByRole('menuitem', { name: 'Create space' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create space' });
  await dialog.getByLabel('Name').fill('Garden');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toHaveCount(0);
  const created = api.spaces.find((s) => s.name === 'Garden')!;
  await expect(page).toHaveURL(new RegExp(`/s/${created.id}/inbox$`));
  await expect(page.getByRole('button', { name: /^Space: ?Garden/ })).toBeVisible();
});

test('theme and style changes are sent with PATCH and persist after a reload', async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  const api = await mockApi(page);
  await page.goto('/settings/appearance');
  const html = page.locator('html');
  await page.getByLabel('Dark').check();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Vivid').check();
  await expect(html).toHaveAttribute('data-style', 'vivid');
  await expect.poll(() => api.patches.length).toBe(2);
  expect(api.patches).toEqual([
    { preferences: { theme: 'dark' } },
    { preferences: { style: 'vivid' } },
  ]);
  // another device: the cache is empty, /api/me still says dark + vivid
  await page.evaluate(() => {
    localStorage.removeItem('organizer.theme');
    localStorage.removeItem('organizer.style');
  });
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-style', 'vivid');
});

test('sign out ends the session at Keycloak with id_token_hint', async ({ page }) => {
  await signedIn(page);
  const oidc = await mockOidc(page);
  await mockApi(page);
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => oidc.logout.length).toBe(1);
  await expect(page).toHaveURL(/\/signin$/);
  expect(await page.evaluate((k) => localStorage.getItem(k), USER_KEY)).toBeNull();
  expect(oidc.logout[0]?.get('id_token_hint')).toBeTruthy();
  expect(oidc.logout[0]?.get('post_logout_redirect_uri')).toBe('http://localhost:4173/');
});

test('sign out in one tab signs out the other tab', async ({ page, context }) => {
  await signedIn(page);
  const oidc = await mockOidc(page);
  await mockApi(page);
  await page.goto('/settings/account');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();

  // the second tab is signed in through the shared localStorage only: it must not seed it again
  const other = await context.newPage();
  const otherOidc = await mockOidc(other);
  await mockApi(other);
  await other.goto(`/s/${FAMILY}/tasks`);
  await expect(other.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
  await other.evaluate(() => Object.assign(window, { e2eSameDocument: true }));

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(other).toHaveURL(/\/signin$/);
  await expect(other.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  // it followed the other tab: no reload, no request of its own
  expect(await other.evaluate(() => 'e2eSameDocument' in window)).toBe(true);
  expect(otherOidc.logout).toHaveLength(0);
  await expect.poll(() => oidc.logout.length).toBe(1);
  await expect(page).toHaveURL(/\/signin$/);
});
