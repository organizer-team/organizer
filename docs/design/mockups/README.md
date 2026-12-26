# Design mockups (source)

Source files of the design canvas the web and mobile screens were designed on. They are the
visual specification for `apps/web` (and later `apps/mobile`).

## Format

Each `*.dc.html` file is one artboard or component:

- The markup between `<x-dc>` and `</x-dc>` is plain HTML with **inline styles**: exact colours,
  sizes, spacing, radii, font sizes and weights are written there and are the reference values.
- `{{name}}` is a value filled from the component's script at the bottom of the file
  (`renderVals()` returns them; data such as menu items, task rows and styles per state live there).
- `<sc-for list="{{x}}" as="y">` repeats its content for each element; `<sc-if value="{{x}}">`
  shows its content when the value is true.
- `<dc-import name="Sidebar" active="tasks">` places another file's component (here
  `Sidebar.dc.html`) with those properties.
- `data-props='{"$preview":{"width":1440,"height":900}}'` gives the artboard's intended size.
- `support.js` (the canvas runtime) is not part of this folder; the files are read as a
  specification, not opened directly.

`canvas.json` lists the artboards and their order. Prefix `W` = web, `M` = mobile; files without
a prefix are shared components or the main web artboards (`Main`, `Tasks`, `Project`,
`Calendar`, `Editor`, `Sidebar`). `Styles.dc.html` shows the four Theme × Style combinations.

## Palette (Calm, Light — the default)

| Role | Value |
| --- | --- |
| Accent (rose) | `#C4567A` |
| Page background | `#FDFBF8`; cards `#FFFFFF` (ivory `#FFF5E6` is used inside the logo mark) |
| Primary action (cobalt) | `#3550C0` |
| Sidebar (lavender) | `#F3ECF6`, border `#E3D8E8`; active item `#FFFFFF` with cobalt text |
| Text (plum) | `#2E1F3F`, secondary `#6B5C7A` |

Fonts: Inter (UI), Brygada 1918 600 (wordmark and page titles).

These values are taken from the files; when in doubt, the inline styles in the `.dc.html` files win.
