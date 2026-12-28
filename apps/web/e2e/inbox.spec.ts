import { expect, test } from '@playwright/test';
import { e2eInbox, e2eProject, FAMILY, mockApi, mockOidc, pushStream, signedIn } from './mock.ts';

// The Inbox and the sidebar counts against Main.dc.html and Sidebar.dc.html: the capture field's
// type dropdown, the row menu, the subtitle and meta lines, and the counts after a change.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const NOW = '2026-12-22T15:30:00.000Z';
const ME = '00000000-0000-4000-8000-0000000000aa';
const ANNA = '00000000-0000-4000-8000-0000000000bb';

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.clock.setFixedTime(new Date(NOW));
});

/** The four mockup rows, added 10 min, 1 h, a day and 2 days before now. */
function inboxRows() {
  const [task, doc, event, due] = e2eInbox();
  const at = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
  return [
    { ...task, createdAt: at(10 * 60_000), createdBy: ME },
    { ...doc, createdAt: at(60 * 60_000), createdBy: ANNA },
    { ...event, createdAt: at(26 * 3_600_000), createdBy: ANNA },
    { ...due, createdAt: at(50 * 3_600_000), createdBy: ME },
  ];
}

async function openInbox(page: import('@playwright/test').Page) {
  const api = await mockApi(page, {
    now: NOW,
    inbox: inboxRows(),
    members: [
      { userId: ME, name: 'Alex Morgan', email: 'a@x.test', avatarUrl: null, role: 'owner' },
      { userId: ANNA, name: 'Anna', email: 'n@x.test', avatarUrl: null, role: 'editor' },
    ],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeVisible();
  return api;
}

test('subtitle, row meta and footer as in the mockup', async ({ page }) => {
  await openInbox(page);
  await expect(page.getByText('4 items waiting to be sorted · newest first')).toBeVisible();
  const list = page.getByRole('region', { name: 'Inbox items' });
  await expect(list.getByText('Task · added 10 min ago by you')).toBeVisible();
  await expect(list.getByText('Document · added 1 h ago by Anna')).toBeVisible();
  await expect(list.getByText('Event · Fri 8 Jan, 15:30 · added yesterday')).toBeVisible();
  await expect(list.getByText('Task · due Tue 22 Dec · added 2 days ago')).toBeVisible();
  // Move to… (a folder) only on the document row: tasks and events have no folder (ADR-037)
  await expect(list.getByRole('button', { name: 'Move to…' })).toHaveCount(1);
  await expect(
    list
      .getByRole('listitem')
      .filter({ hasText: 'Renew bike insurance' })
      .getByRole('button', { name: 'Move to…' }),
  ).toHaveCount(0);
  await expect(
    page.getByText(
      'Items you capture or add here stay here. Move them to Resources, or link them to a project or area.',
    ),
  ).toBeVisible();
});

test('capture type dropdown: Task, Document opens the editor, Event opens the sheet', async ({
  page,
}) => {
  const api = await openInbox(page);
  const input = page.getByLabel('Add to Inbox');
  await expect(input).toHaveAttribute(
    'placeholder',
    'Capture a task, note or event… (Enter to save)',
  );
  await input.fill('Buy stamps');
  await input.press('Enter');
  await expect
    .poll(() => api.writes.find((w) => w.path === '/api/tasks'))
    .toMatchObject({ body: { title: 'Buy stamps', home: 'inbox' } });

  await page.getByRole('button', { name: 'Type: Task' }).click();
  await page.getByRole('menuitemradio', { name: 'Event' }).click();
  await expect(page.getByRole('button', { name: 'Type: Event' })).toBeVisible();
  await input.fill('Dentist');
  await input.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/inbox/events/new$`));
  // the typed text is the new event's title; Enter there creates the event
  const title = page.getByPlaceholder('Event title');
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Dentist');
  await title.press('Enter');
  await expect
    .poll(() => api.writes.find((w) => w.path === '/api/events'))
    .toMatchObject({ body: { title: 'Dentist', home: 'inbox' } });
  await expect(page).toHaveURL(/\/inbox\/events\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Close event' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/inbox$`));

  await page.getByRole('button', { name: 'Type: Event' }).click();
  await page.getByRole('menuitemradio', { name: 'Document' }).click();
  await input.fill('Packing list');
  await input.press('Enter');
  await expect
    .poll(() => api.writes.find((w) => w.path === '/api/documents'))
    .toMatchObject({ body: { title: 'Packing list', home: 'inbox' } });
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/documents/`));
});

test('row menu: Link to…, Link & file, Archive, Delete; Delete has Undo', async ({ page }) => {
  const api = await openInbox(page);
  await page.getByRole('button', { name: 'Actions for Renew bike insurance' }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Link to…',
    'Link & file',
    'Archive',
    'Delete',
  ]);
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByText('Moved “Renew bike insurance” to Trash')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeHidden();
  expect(api.writes.at(-1)).toMatchObject({ method: 'DELETE' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeVisible();
});

test('sidebar counts: shown right of the entries, updated after a task is created and on a live change', async ({
  page,
}) => {
  const api = await openInbox(page);
  const nav = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(nav.getByTestId('count-inbox')).toHaveText('4');
  // a count of 0 is hidden
  await expect(nav.getByTestId('count-tasks')).toHaveCount(0);
  await expect(nav.getByTestId('count-projects')).toHaveCount(0);

  const input = page.getByLabel('Add to Inbox');
  await input.fill('Buy stamps');
  await input.press('Enter');
  await expect(nav.getByTestId('count-tasks')).toHaveText('1');

  // someone else creates a project: the live stream invalidates the counts
  const p = e2eProject(1, 'Garden shed');
  api.projects.push(p);
  await pushStream(page, { type: 'project.created', id: p.id, spaceId: FAMILY, version: 1 });
  await expect(nav.getByTestId('count-projects')).toHaveText('1');

  // hidden in the rail
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(nav.getByTestId('count-inbox')).toHaveCount(0);
});
