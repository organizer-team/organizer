import { expect, test, type Browser, type Page } from '@playwright/test';
import { startRelay, type Relay } from './collab-relay.ts';
import { expectHeaderAligned } from './layout.ts';
import {
  e2eDocument,
  e2eProject,
  FAMILY,
  mockApi,
  mockOidc,
  signedIn,
  type ApiState,
} from './mock.ts';

// The document editor (plan section 5, step 6) against the mocked API and a real Hocuspocus
// server started in this worker (e2e/collab-relay.ts, in memory, no database).
test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ mode: 'serial' });

let relay: Relay;
test.beforeAll(async () => {
  relay = await startRelay();
});
test.afterAll(async () => {
  await relay.stop();
});

const editor = (page: Page) => page.getByRole('combobox', { name: 'Document text' });

async function openPage(browser: Browser, api?: ApiState) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signedIn(page);
  await mockOidc(page);
  const state = await mockApi(page, {
    projects: [e2eProject(1, 'Garden')],
    relay,
    ...(api ? { documents: api.documents } : {}),
  });
  // share the documents and links between contexts (one mocked server)
  if (api) {
    state.documents = api.documents;
    state.docLinks = api.docLinks;
    relay.bumpVersion = (id) => {
      const d = api.documents.find((x) => x.id === id)!;
      d.version = Number(d.version) + 1;
      return Number(d.version);
    };
  }
  return { ctx, page, api: state };
}

async function connected(page: Page) {
  await expect(page.getByRole('status', { name: 'Connection: Connected' })).toBeVisible();
}

test('create a document from a project page, type, reload: content kept', async ({ browser }) => {
  const { ctx, page, api } = await openPage(browser);
  await page.goto(`/s/${FAMILY}/projects/${String(api.projects[0]!.id)}`);
  await page.getByRole('button', { name: 'New document' }).click();
  await expect(page).toHaveURL(/\/documents\//);
  await expect(page.getByRole('textbox', { name: 'Title' })).toBeFocused();
  await page.keyboard.type('Seeds');
  await page.keyboard.press('Enter');
  await connected(page);
  await editor(page).click();
  await page.keyboard.type('Tomatoes and basil');
  // reload only once the relay stored the text (its debounced store), not after a fixed time
  const docId = new URL(page.url()).pathname.split('/').pop()!;
  await expect
    .poll(() => JSON.stringify(relay.storedContent(docId)))
    .toContain('Tomatoes and basil');
  await page.reload();
  await connected(page);
  await expect(editor(page)).toContainText('Tomatoes and basil');
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Seeds');
  expect(api.docLinks).toHaveLength(1);
  await ctx.close();
});

test('two browser contexts see each other’s edits', async ({ browser }) => {
  const a = await openPage(browser);
  a.api.documents.push(e2eDocument(10, 'Shared'));
  const b = await openPage(browser, a.api);
  const url = `/s/${FAMILY}/documents/${String(a.api.documents[0]!.id)}`;
  await a.page.goto(url);
  await b.page.goto(url);
  await connected(a.page);
  await connected(b.page);
  await editor(a.page).click();
  await a.page.keyboard.type('from A');
  await expect(editor(b.page)).toContainText('from A');
  await editor(b.page).click();
  await b.page.keyboard.press('End');
  await b.page.keyboard.type(' and B');
  await expect(editor(a.page)).toContainText('from A and B');
  await a.ctx.close();
  await b.ctx.close();
});

test('Save version and restore it when alone', async ({ browser }) => {
  const { ctx, page, api } = await openPage(browser);
  api.documents.push(e2eDocument(20, 'Versions'));
  await page.goto(`/s/${FAMILY}/documents/${String(api.documents[0]!.id)}`);
  await connected(page);
  const menu = page.getByRole('button', { name: 'Actions for Versions' });
  await editor(page).click();
  await page.keyboard.type('first');
  await menu.click();
  await page.getByRole('menuitem', { name: 'Save version' }).click();
  await expect(page.getByText('Version saved')).toBeVisible();
  await menu.click();
  await page.getByRole('menuitem', { name: 'Save version' }).click();
  await expect(page.getByText('No changes since the last version')).toBeVisible();
  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' second');
  await expect(editor(page)).toContainText('first second');
  await menu.click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  const history = page.getByRole('complementary', { name: 'Version history' });
  await history.getByText('manual').first().click();
  const preview = page.getByRole('region', { name: 'Version preview' });
  await expect(preview).toContainText('first');
  await preview.getByRole('button', { name: 'Restore this version' }).click();
  const confirm = page.getByRole('dialog', { name: 'Restore this version?' });
  await expect(confirm).toContainText('The current text is kept as a version.');
  await confirm.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('Version restored')).toBeVisible();
  await expect(editor(page)).toContainText('first');
  await expect(editor(page)).not.toContainText('second');
  await ctx.close();
});

test('a viewer cannot type', async ({ browser }) => {
  const { ctx, page, api } = await openPage(browser);
  api.spaces[0]!.role = 'viewer';
  api.documents.push(e2eDocument(30, 'Read only'));
  relay.viewerDocs.add(String(api.documents[0]!.id));
  await page.goto(`/s/${FAMILY}/documents/${String(api.documents[0]!.id)}`);
  await expect(page.getByText('View only')).toBeVisible();
  const text = page.getByRole('textbox', { name: 'Document text' });
  await expect(text).toHaveAttribute('contenteditable', 'false');
  await text.click();
  await page.keyboard.type('nope');
  await expect(text).not.toContainText('nope');
  await ctx.close();
});

// Wide windows (2026-12-27): the sticky top bar spans the editor container (760 px, centred), its
// last action ends at the container's right edge; visual snapshots at 1440 and 1920 px.
for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
] as const)
  test(`document page layout at ${width} px`, async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width, height },
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
    });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date('2026-12-22T10:00:00.000Z'));
    await signedIn(page);
    await mockOidc(page);
    const api = await mockApi(page, { relay });
    api.documents.push(e2eDocument(40, `Moving checklist ${width}`));
    await page.goto(`/s/${FAMILY}/documents/${String(api.documents[0]!.id)}`);
    await connected(page);
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(
      `Moving checklist ${width}`,
    );
    await expectHeaderAligned(page);
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(width === 1440 ? 'document.png' : 'document-1920.png', {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixels: 200,
    });
    await ctx.close();
  });
