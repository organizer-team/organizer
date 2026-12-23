# @organizer/web

The React + Vite web client (Tailwind v4, shadcn/ui-style components, React Router 7, TanStack
Query). Step 1 (foundation): the app shell, design tokens, Theme and Style, Storybook. No API calls
and no sign-in yet; the space ("Family") and the user are static placeholders (`src/placeholder.ts`).

Run every command from the repository root (`pnpm` or, on this host, `npx -y pnpm@12.28.0`).

## Run and build

- Dev server: `pnpm --filter web dev` (http://localhost:5173).
- Build: `pnpm --filter web build` (typecheck, then `apps/web/dist`); preview: `pnpm --filter web preview`.

## Design tokens, Theme and Style

- Colours, radii, spacing, fonts and the type scale come from `@organizer/tokens`
  (`packages/tokens`); `src/styles.css` imports its generated `tokens.css` (CSS variables) and
  `theme.css` (the Tailwind mapping: `bg-surface`, `text-ink`, `border-border`, …). Tailwind's own
  palette is removed; hex colours in `src` fail a unit test.
- `<html data-theme="light|dark" data-style="calm|vivid">`. Preferences live in
  `src/lib/appearance.ts` (localStorage keys `organizer.theme`, `organizer.style`; step 2 swaps the
  source for `/api/me` preferences). The inline script in `index.html` sets the attributes before
  React renders; keep it in sync.
- Sidebar state: `organizer.sidebarCollapsed` (this device). Cmd/Ctrl+\ toggles the rail.
- Fonts: Inter and Brygada 1918 from `@fontsource` (self-hosted, no Google Fonts requests).

## Storybook

- `pnpm --filter web storybook` (http://localhost:6006); toolbar globals Theme and Style set the
  `<html>` attributes; viewports Desktop 1440, Tablet 960, Narrow 720.
- Build: `pnpm --filter web build-storybook` (`apps/web/storybook-static`).
- A11y checks: `pnpm --filter web test-storybook` runs every story in Chromium through the Vitest
  addon; any axe violation fails (`parameters.a11y.test = 'error'`).

## Tests

- Unit (Vitest, jsdom; part of `pnpm test`): `pnpm --filter web test`.
- End-to-end smoke tests (Playwright, Chromium, `e2e/`): once `pnpm --filter web exec playwright
install chromium`, then `pnpm --filter web e2e` (builds and serves the app on port 4173).
- Token contrast check: `pnpm --filter @organizer/tokens test`.
