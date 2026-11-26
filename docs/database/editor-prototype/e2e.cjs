// End-to-end check: two browsers co-edit one document with toggle blocks.
// Requires: `npm run server` and `npm run dev` running.
const { chromium } = require('playwright');

const assert = (cond, msg) => {
  if (!cond) { console.error('FAILED:', msg); process.exitCode = 1; throw new Error(msg); }
  console.log('ok:', msg);
};
const types = (doc) => doc.map((b) => b.type + ':' + (b.children || []).map((c) => c.type).join(','));

(async () => {
  const browser = await chromium.launch();
  const room = 'e2e-' + Date.now();
  const open = async (user) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('pageerror', user, e.message));
    await page.goto(`http://localhost:5173/?doc=${room}&user=${user}`);
    await page.waitForFunction(() => window.editor && window.provider && window.provider.synced);
    return page;
  };
  const a = await open('alice');
  const b = await open('bob');

  // 1. Alice builds a document with every block kind Sergey asked about.
  await a.evaluate(() => {
    window.editor.replaceBlocks(window.editor.document, [
      { type: 'heading', props: { level: 1 }, content: 'Project notes' },
      { type: 'toggleListItem', content: 'Toggle with children',
        children: [{ type: 'paragraph', content: 'hidden child' },
                   { type: 'bulletListItem', content: 'nested bullet' }] },
      { type: 'heading', props: { level: 2, isToggleable: true }, content: 'Toggle heading',
        children: [{ type: 'numberedListItem', content: 'first' }] },
      { type: 'checkListItem', props: { checked: true }, content: 'done item' },
      { type: 'bulletListItem', content: 'plain bullet' },
    ]);
  });
  await b.waitForFunction(() => window.editor.document.some((x) => x.type === 'toggleListItem'));
  const docA = await a.evaluate(() => window.editor.document);
  const docB = await b.evaluate(() => window.editor.document);
  assert(JSON.stringify(types(docA)) === JSON.stringify(types(docB)), 'Bob sees the same block tree: ' + types(docB).join(' | '));
  const toggle = docB.find((x) => x.type === 'toggleListItem');
  assert(toggle.children.length === 2, 'toggleListItem keeps its nested children');
  const th = docB.find((x) => x.type === 'heading' && x.props.isToggleable);
  assert(th && th.children.length === 1, 'toggleable heading keeps its children');

  // 2. Bob edits through the real UI: slash menu -> Toggle List.
  await b.evaluate(() => {
    const last = window.editor.document.at(-1);
    window.editor.setTextCursorPosition(last, 'end');
    window.editor.insertBlocks([{ type: 'paragraph', content: '' }], last, 'after');
    window.editor.setTextCursorPosition(window.editor.document.at(-1), 'start');
    window.editor.focus();
  });
  await b.keyboard.type('/toggle');
  await b.waitForSelector('text=Toggle List', { timeout: 10000 });
  await b.screenshot({ path: 'slash-menu.png' });
  await b.keyboard.press('Enter');
  await b.keyboard.type('Created from the slash menu');
  await a.waitForFunction(() => window.editor.document.some((x) => x.type === 'toggleListItem'
    && JSON.stringify(x.content).includes('slash menu')), null, { timeout: 5000 });
  assert(true, 'a toggle created via the slash menu in one browser appears in the other');

  // 3. Concurrent edits to different blocks merge.
  await Promise.all([
    a.evaluate(() => window.editor.updateBlock(window.editor.document[0], { content: 'Project notes (alice)' })),
    b.evaluate(() => window.editor.updateBlock(window.editor.document.at(-1), { content: 'Edited by bob' })),
  ]);
  await a.waitForFunction(() => JSON.stringify(window.editor.document).includes('Edited by bob'));
  await b.waitForFunction(() => JSON.stringify(window.editor.document).includes('(alice)'));
  assert(true, 'concurrent edits from two users both survive');

  // 4. Collapsing a toggle is a view state: the child is hidden in the DOM, the document is unchanged.
  const before = JSON.stringify(await a.evaluate(() => window.editor.document));
  const btn = a.locator('.bn-toggle-button').first();
  const visibleBefore = await a.locator('text=hidden child').isVisible().catch(() => false);
  await btn.click();
  const visibleAfter = await a.locator('text=hidden child').isVisible().catch(() => false);
  assert(visibleBefore !== visibleAfter, `clicking the toggle arrow changes child visibility (${visibleBefore} -> ${visibleAfter})`);
  const after = JSON.stringify(await a.evaluate(() => window.editor.document));
  assert(before === after, 'collapsing does not change the stored block tree');

  // 5. Persistence: the server stores the Yjs state; a fresh client sees the same document.
  await new Promise((r) => setTimeout(r, 1500));
  const c = await open('carol');
  await c.waitForFunction(() => window.editor.document.some((x) => x.type === 'toggleListItem'));
  const docC = await c.evaluate(() => window.editor.document);
  assert(JSON.stringify(types(docC)) === JSON.stringify(types(await a.evaluate(() => window.editor.document))),
    'a client that joins later loads the stored document');

  // 6. The JSON that would go into documents.content.
  await c.evaluate(() => {
    document.title = 'x';
  });
  await a.screenshot({ path: 'editor-with-toggles.png' });
  require('fs').writeFileSync('sample-content.json', JSON.stringify(docC.map(function strip(b) {
    return { id: b.id, type: b.type, props: b.props, content: b.content, children: b.children.map(strip) };
  }), null, 2));
  assert(true, 'block tree exported as JSON (documents.content)');

  await browser.close();
  console.log('E2E PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
