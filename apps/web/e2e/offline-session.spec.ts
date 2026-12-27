import { expect, test } from '@playwright/test';
import { mockApi, mockOidc, PERSONAL, signedIn, USER_KEY } from './mock.ts';

test.use({ viewport: { width: 1440, height: 900 } });

/** ADR-027: the refresh token is an offline token; it outlives the SSO session. */
test('after 2 hours idle with the SSO session gone the app refreshes silently', async ({
  page,
}) => {
  await page.clock.install();
  await signedIn(page);
  const oidc = await mockOidc(page, { expiresIn: 300, ssoExpired: true });
  await mockApi(page);
  await page.goto(`/s/${PERSONAL}/inbox`);
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  const before = await page.evaluate((k) => localStorage.getItem(k), USER_KEY);

  await page.clock.fastForward('02:00:00');
  await expect
    .poll(() => oidc.grants.filter((g) => g === 'refresh_token').length)
    .toBeGreaterThan(0);
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), USER_KEY)).not.toBe(before);
  await page.clock.runFor(3000);
  await expect(page.getByRole('dialog', { name: 'Session expired' })).toHaveCount(0);
  expect(oidc.grants.every((g) => g === 'refresh_token')).toBe(true);
  expect(oidc.authorize).toHaveLength(0);
});

test('sign out revokes the offline token, then ends the session', async ({ page }) => {
  await signedIn(page);
  const oidc = await mockOidc(page);
  await mockApi(page);
  await page.goto('/settings/account');
  const refresh = await page.evaluate(
    (k) => (JSON.parse(localStorage.getItem(k)!) as { refresh_token: string }).refresh_token,
    USER_KEY,
  );
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => oidc.logout.length).toBe(1);
  expect(oidc.revoke).toHaveLength(1);
  expect(oidc.revoke[0]?.get('token')).toBe(refresh);
  expect(oidc.revoke[0]?.get('token_type_hint')).toBe('refresh_token');
  expect(oidc.revoke[0]?.get('client_id')).toBe('organizer');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('status').filter({ hasText: 'couldn’t be reached' })).toHaveCount(0);
});

test('a failed revoke still signs out and shows the note', async ({ page }) => {
  await signedIn(page);
  const oidc = await mockOidc(page, { revokeStatus: 503 });
  await mockApi(page);
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => oidc.logout.length).toBe(1);
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByText('couldn’t be reached', { exact: false })).toBeVisible();
});
