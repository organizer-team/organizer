#!/usr/bin/env node
// Dev-only renderer of the design mockups (docs/design/mockups/*.dc.html) to PNG.
// Not part of any build. Usage (from the repository root):
//   node tools/mockups/render.mjs [Name ...]     (no names: every artboard)
// Output: docs/design/mockups/png/<Name>.png at the artboard's $preview size.
// See tools/mockups/README.md for the supported subset and its limits.
/* global document, DOMParser, Node -- renderInPage runs in the browser page */
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const srcDir = join(root, 'docs', 'design', 'mockups');
const outDir = join(srcDir, 'png');
// Playwright comes from the web app's dev dependencies (no install of its own).
const require = createRequire(join(root, 'apps', 'web', 'package.json'));
const { chromium } = require('playwright');

const sources = Object.fromEntries(
  readdirSync(srcDir)
    .filter((f) => f.endsWith('.dc.html'))
    .map((f) => [f.replace(/\.dc\.html$/, ''), readFileSync(join(srcDir, f), 'utf8')]),
);
const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(sources).sort();
for (const n of names) if (!sources[n]) throw new Error(`unknown mockup: ${n}`);

/** Runs in the page: expands one artboard into document.body. Returns warnings. */
function renderInPage({ sources, name }) {
  const warnings = [];
  const parsed = {};
  const helmets = new Set();

  class DCLogic {
    constructor(props) {
      this.props = props;
      this.state = undefined;
    }
    setState() {}
  }

  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const parse = (n) => {
    if (parsed[n]) return parsed[n];
    const src = sources[n];
    if (!src) throw new Error(`dc-import of unknown component ${n}`);
    const doc = new DOMParser().parseFromString(src, 'text/html');
    const script = doc.querySelector('script[data-dc-script]');
    const meta = JSON.parse(script?.getAttribute('data-props') || '{}');
    const Component = script
      ? new Function('DCLogic', `${script.textContent}\n;return Component;`)(DCLogic)
      : class extends DCLogic {
          renderVals() {
            return {};
          }
        };
    const xdc = doc.querySelector('x-dc');
    const helmet = xdc.querySelector('helmet');
    if (helmet) helmet.remove();
    return (parsed[n] = { meta, Component, xdc, helmet });
  };

  const lookup = (expr, scope) => {
    const e = expr.trim();
    if (e === 'true') return true;
    if (e === 'false') return false;
    if (e === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(e)) return Number(e);
    if (/^(['"]).*\1$/.test(e)) return e.slice(1, -1);
    if (!/^[\w$]+(\.[\w$]+)*$/.test(e)) {
      warnings.push(`unsupported expression {{${e}}}`);
      return '';
    }
    let v = scope;
    for (const part of e.split('.')) v = v == null ? undefined : v[part];
    return v;
  };
  const whole = /^\s*\{\{([^}]*)\}\}\s*$/;
  const subst = (text, scope) =>
    text.replace(/\{\{([^}]*)\}\}/g, (_, e) => {
      const v = lookup(e, scope);
      return v == null || typeof v === 'function' ? '' : String(v);
    });

  const expandChildren = (node, scope, out) => {
    for (const child of [...node.childNodes]) expand(child, scope, out);
  };

  const expand = (node, scope, out) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.appendChild(document.createTextNode(subst(node.textContent, scope)));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.localName;
    if (tag === 'sc-for') {
      const list = lookup(whole.exec(node.getAttribute('list') || '')?.[1] ?? '', scope);
      const as = node.getAttribute('as') || 'item';
      if (!Array.isArray(list)) {
        warnings.push(`sc-for list ${node.getAttribute('list')} is not an array`);
        return;
      }
      list.forEach((v, i) => expandChildren(node, { ...scope, [as]: v, $index: i }, out));
      return;
    }
    if (tag === 'sc-if') {
      const v = lookup(whole.exec(node.getAttribute('value') || '')?.[1] ?? 'false', scope);
      if (v) expandChildren(node, scope, out);
      return;
    }
    if (tag === 'dc-import') {
      const props = {};
      for (const a of node.attributes) {
        if (a.name === 'name' || a.name.startsWith('hint-')) continue;
        const m = whole.exec(a.value);
        props[camel(a.name)] = m ? lookup(m[1], scope) : subst(a.value, scope);
      }
      const wrap = document.createElement('div');
      wrap.style.display = 'contents';
      wrap.dataset.dc = node.getAttribute('name');
      renderComponent(node.getAttribute('name'), props, wrap);
      out.appendChild(wrap);
      return;
    }
    if (tag.includes('-')) warnings.push(`unknown element <${tag}> kept as is`);
    const el =
      node.namespaceURI && node.namespaceURI !== 'http://www.w3.org/1999/xhtml'
        ? document.createElementNS(node.namespaceURI, node.localName)
        : document.createElement(tag);
    for (const a of node.attributes) {
      const m = whole.exec(a.value);
      if (m) {
        const v = lookup(m[1], scope);
        if (typeof v === 'function') continue; // event handlers: static render
        if (v == null) continue;
        // aria-* states are strings ("true" / "false"); other boolean attributes are present or absent
        if (/^aria-/.test(a.name)) el.setAttribute(a.name, String(v));
        else if (v !== false) el.setAttribute(a.name, v === true ? '' : String(v));
      } else el.setAttribute(a.name, subst(a.value, scope));
    }
    expandChildren(node, scope, tag === 'template' ? el.content : el);
    out.appendChild(el);
  };

  const renderComponent = (n, props, out) => {
    const { meta, Component, xdc, helmet } = parse(n);
    const full = {};
    for (const [k, v] of Object.entries(meta)) {
      if (!k.startsWith('$') && v && 'default' in v) full[k] = v.default;
    }
    Object.assign(full, props);
    const vals = new Component(full).renderVals() || {};
    if (helmet && !helmets.has(n)) {
      helmets.add(n);
      for (const h of helmet.children) document.head.appendChild(h.cloneNode(true));
    }
    expandChildren(xdc, vals, out);
  };

  renderComponent(name, {}, document.body);
  return { warnings, preview: parse(name).meta.$preview || null };
}

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
let failed = 0;
try {
  for (const name of names) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.setContent(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body></body></html>',
      );
      const { warnings, preview } = await page.evaluate(renderInPage, { sources, name });
      // A title like "Tasks at 720 px" names the window width the artboard shows (its $preview
      // is the canvas size, 1440): render at that width so the narrow layout is what you see.
      const atWidth = /<title>[^<]*\bat (\d+) px/.exec(sources[name])?.[1];
      const width = atWidth ? Number(atWidth) : (preview?.width ?? 1440);
      const height = preview?.height ?? 900;
      if (!preview) warnings.push('no $preview size: 1440×900');
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(outDir, `${name}.png`) });
      const unique = [...new Set(warnings)];
      console.log(`${name}: ${width}x${height}${unique.length ? ` (${unique.join('; ')})` : ''}`);
    } catch (err) {
      failed++;
      console.error(`${name}: FAILED ${err.message}`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
