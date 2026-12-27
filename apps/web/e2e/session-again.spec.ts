import { expect, test, type Page } from '@playwright/test';
import { jwt, mockApi, mockOidc, PERSONAL, USER_KEY } from './mock.ts';

test.use({ viewport: { width: 1440, height: 900 } });

/**
 * A tab whose SSO session ended: the stored user's access token has expired and its refresh token
 * is dead (every refresh_token grant fails with invalid_grant). `extra` are leftovers of an older
 * app version.
 */
async function expiredSession(page: Page, extra: Record<string, string> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: 'x', sub: 'sub-alex', aud: 'organizer', iat: now - 4000, exp: now - 400 };
  const user = {
    id_token: jwt({ ...claims, name: 'Alex Morgan', email: 'alex@example.com' }),
    access_token: jwt({ ...claims, azp: 'organizer', typ: 'Bearer' }),
    refresh_token: 'refresh-dead',
    token_type: 'Bearer',
    scope: 'openid profile email',
    profile: { ...claims, name: 'Alex Morgan' },
    expires_at: now - 400,
  };
  await page.addInitScript(
    ({ key, value, extra }) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      if (localStorage.getItem('e2e.seededOnce')) return;
      localStorage.setItem('e2e.seededOnce', '1');
      localStorage.setItem(key, value);
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    },
    { key: USER_KEY, value: JSON.stringify(user), extra },
  );
}

async function signInAgain(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Session expired' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Sign in again' }).click();
  await expect(page).toHaveURL(/\/signin\?again=1$/);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${PERSONAL}/inbox$`));
}

async function expectNoDialog(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  // stay a while: a late refresh failure of the old token must not reopen it
  await page.waitForTimeout(2500);
  await expect(page.getByRole('dialog', { name: 'Session expired' })).toHaveCount(0);
}

test('session expired → sign in again → the app loads without the dialog', async ({ page }) => {
  const oidc = await mockOidc(page, { expiresIn: 3600, refreshFails: true });
  await mockApi(page);
  await expiredSession(page);
  await page.goto(`/s/${PERSONAL}/inbox`);
  await signInAgain(page);
  await expectNoDialog(page);
  expect(oidc.grants).toContain('authorization_code');
});

test('a second tab left on the old session closes its dialog after the sign-in', async ({
  page,
  context,
}) => {
  await mockOidc(page, { expiresIn: 3600, refreshFails: true });
  await mockApi(page);
  await expiredSession(page);
  await page.goto(`/s/${PERSONAL}/inbox`);
  const other = await context.newPage();
  await mockOidc(other, { expiresIn: 3600, refreshFails: true });
  await mockApi(other);
  await other.goto(`/s/${PERSONAL}/inbox`);
  await expect(other.getByRole('dialog', { name: 'Session expired' })).toBeVisible();
  await page.bringToFront();
  await signInAgain(page);
  await expectNoDialog(page);
  await expect(other.getByRole('dialog', { name: 'Session expired' })).toHaveCount(0);
});

test('leftovers of an older app version cause no dialog after the sign-in', async ({ page }) => {
  await mockOidc(page, { expiresIn: 3600, refreshFails: true });
  await mockApi(page);
  await expiredSession(page, {
    'oidc.user:https://auth.old.test/realms/myapps:organizer': '{"access_token":"old"',
    'oidc.0123456789abcdef': '{"id":"stale-state","created":1}',
    'organizer.session': 'expired',
    'organizer.returnTo': '/old/route',
  });
  await page.goto(`/s/${PERSONAL}/inbox`);
  await signInAgain(page);
  await expectNoDialog(page);
});
