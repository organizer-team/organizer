# Mockup renderer (dev only)

Renders the design mockups (`docs/design/mockups/*.dc.html`, format in that folder's README) to
PNG reference images in `docs/design/mockups/png/<Name>.png`. Not part of any build or workspace;
it borrows Playwright (and its Chromium) from `apps/web`'s dev dependencies.

```sh
node tools/mockups/render.mjs            # every artboard
node tools/mockups/render.mjs Main Tasks # only these
```

Needs network access (Google Fonts: Inter, Brygada 1918, loaded by each file's `<helmet>`).

## What it does

In a blank Chromium page, for the artboard and every component it imports:

- evaluates the component script (`class Component extends DCLogic { renderVals() }`) with
  `this.props` = the `data-props` defaults overridden by the `dc-import` attributes
  (kebab-case → camelCase; `"{{true}}"`, `"{{false}}"`, numbers and `"{{name}}"` of the parent's
  values pass the value itself, other attributes are strings with `{{…}}` substituted);
- substitutes `{{path.to.value}}` in text and attributes, expands `<sc-for list as>` (also `$index`)
  and `<sc-if value>`, inlines `<dc-import name>` (in a `display: contents` wrapper);
- copies each file's `<helmet>` (fonts, `body{margin:0}`) into the page head once;
- renders at the `$preview` size, except when the `<title>` says "at N px" (`WSideNarrow` 960,
  `WSideDrawer` 720): the canvas size there is 1440 but the artboard shows that window width.

## Limits

- Static render: `this.state` is always `undefined` and `setState` does nothing, so every artboard
  shows its initial state; event attributes bound to functions (`onClick="{{flip}}"`) are dropped.
- `{{…}}` takes only literals and dotted paths (no expressions); anything else renders empty and is
  printed as a warning. The current files use none.
- No `support.js` runtime: `hint-*` attributes are ignored (an import's size comes from its own
  markup); unknown custom elements are kept as they are, with a warning.
- Fonts come from Google Fonts at render time, so glyph rendering can differ slightly from the app,
  which bundles them with `@fontsource`.

All 63 files currently render without a warning.
