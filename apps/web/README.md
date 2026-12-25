# @organizer/web

The React + Vite web client (Tailwind v4, shadcn/ui-style components, React Router 7, TanStack
Query). Step 1: the app shell, design tokens, Theme and Style, Storybook. Step 2: sign-in
(Authorization Code + PKCE with Keycloak), the API client and the real user and spaces; the content
screens (Inbox, Projects, …), Search and New are still placeholders. Step 3: Projects, Areas, the
project and area pages, the Tasks view and live updates. Step 4: the task panel (details, repeat and
link editors, quick add, global Add → Task). Step 5: Agenda, Calendar and the event panel. Inbox,
Resources, Archive, Trash, Search and the document editor are still placeholders.

Run every command from the repository root (`pnpm` or, on this host, `npx -y pnpm@12.28.0`).

## Run and build

- Dev server: `pnpm --filter web dev` (http://localhost:5173).
- Build: `pnpm --filter web build` (typecheck, then `apps/web/dist`); preview: `pnpm --filter web preview`.

## Configuration (env)

Vite reads `apps/web/.env`, `.env.local` (never committed) at build time; see `.env.example`. Every
variable has a dev default for http://localhost:5173:

| Variable                    | Default                                     | Meaning                                                                                                           |
| --------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `VITE_API_URL`              | empty (same origin)                         | API origin, no trailing slash. In dev the Vite server forwards `/api` to `http://localhost:3000`.                 |
| `VITE_OIDC_AUTHORITY`       | `https://auth.zettelkast.com/realms/myapps` | Keycloak realm issuer (the API's `OIDC_ISSUER`).                                                                  |
| `VITE_OIDC_CLIENT_ID`       | `organizer`                                 | Public client.                                                                                                    |
| `VITE_OIDC_REDIRECT_URI`    | `<origin>/auth/callback`                    | Must be a valid redirect URI of the client.                                                                       |
| `VITE_COLLAB_URL`           | `ws(s)://<origin>/collab`                   | Co-editing server (Hocuspocus) WebSocket URL. In dev the Vite server forwards `/collab` to `ws://localhost:1234`. |
| `VITE_OIDC_POST_LOGOUT_URI` | `<origin>/`                                 | Must be a valid post-logout redirect URI.                                                                         |

## Running against the local API and the shared Keycloak

1. Keycloak: the `organizer` client must be set up as in `docs/deploy/keycloak-organizer-client.md`
   (redirect URI `http://localhost:5173/auth/callback`, client role `user` in the default roles).
2. API: `pnpm dev:api` with `OIDC_ISSUER` = the realm issuer above, `WEB_BASE_URL=http://localhost:5173`
   and a `DATABASE_URL`; it listens on port 3000. A copy-paste recipe (PostgreSQL container, roles, root
   `.env`) is in the root [`CLAUDE.md`](../../CLAUDE.md), "Run the API locally".
3. Web: `pnpm --filter web dev`, open http://localhost:5173, "Continue with Google" or "… GitHub".

## Sign-in and session

- `oidc-client-ts` + `react-oidc-context` (`src/auth/oidc.tsx`); screens only use `useSession()`
  (`src/auth/session.tsx`). Scope `openid profile email`; `kc_idp_hint=google|github` per button.
- Tokens live in localStorage (`oidc.user:<authority>:organizer`), shared by the tabs. Automatic silent
  renew is off: the app renews 60 s before expiry under one Web Lock (`organizer.token-refresh`,
  `src/auth/refresher.ts`) and skips its refresh when the stored access token is no longer the one it
  wanted to replace, whatever the expiries (refresh-token rotation: a reused refresh token fails).
- Other tabs follow through a `BroadcastChannel` (`organizer.session`, `src/auth/session-channel.ts`:
  `refreshed` with the new user, `signed_out`), with the `storage` event as the fallback and for sign-in;
  a page restored from the back/forward cache re-reads localStorage. A sign-out in one tab signs out all.
- A failed refresh (online) shows "Session expired" with "Sign in again" (the current URL is the
  return target). Any protected URL opened while signed out goes to `/signin` and is reopened after
  the callback (`organizer.returnTo`, same-origin paths only, valid for less than
  1 hour). Sign-out: end-session with `id_token_hint` and `post_logout_redirect_uri`.
- API client: `createApiClient` in `@organizer/shared` (`client.ts`, no DOM or React; reusable by the
  mobile app): 401 → one refresh (for the token that request used) → one retry → session
  expired; 403 `no_access` → the "No access" screen; 503 `auth_unavailable` → "Can't reach the server, retrying…" (after `Retry-After`); a
  network error → "You're offline. Reconnecting…". Hooks: `src/api/hooks.ts`.
- `/` opens the last-used space of this device (`organizer.lastSpaceId`), else the personal space.

## Lists, pages and live updates (step 3)

- Screens: `/s/:spaceId/projects` and `/areas` (`src/pages/ContainersPage.tsx`), `/projects/:id` and
  `/areas/:id` (`ContainerPage.tsx`), `/tasks` (`TasksPage.tsx`); task rows open the task panel (step 4),
  event rows the event panel (step 5), document rows open placeholders. Data hooks:
  `src/api/para.ts`, `pages.ts`, `tasks.ts`; query keys `src/api/keys.ts`
  (`['space', id, <list>]`, `[<kind>, id]`).
- Per-device settings (localStorage, `src/lib/list-prefs.ts`): `organizer.projectsList`,
  `organizer.areasList` (sort, direction, Compact/Detailed), `organizer.tasksList` (sort, direction,
  Hide done, Compact/With descriptions). Quick filters are not stored. Task rows show the linked
  project and area chips (the home only when there are none); With descriptions adds up to 2 lines.
- Lists load 100 per page with the cursor ("Load more", also when scrolled into view). Projects and
  areas ask `include=openTasks&tz=<device zone>`. The header counts are counted from the loaded pages
  ("100+ active"): the API has no total count.
- Manual order: drag a row, or focus its handle and use the arrow keys (Home / End); the new
  `position` is a fractional-index key between the neighbours (`POST …/move`; linked tasks on a page
  `PATCH /api/links/:id`). Handles only in Manual order and only for owners and editors.
- Quick actions are optimistic (`src/lib/optimistic.ts`): checkbox, drag, archive and delete change the
  UI at once and roll back with the toast "Couldn’t update. Try again". Done, Archive and Delete toasts
  have Undo for 5 s (`src/lib/toast.ts`, `components/Toaster.tsx`). A routine in mode "Ask me" opens a
  date picker first. A 409 on an edit keeps the dialog open with the fresh values and shows "Updated by
  <name> — your change was not applied".
- Viewers get no create, edit, drag or checkbox controls; "New …" is disabled with a tooltip.
- Live updates: `createLiveClient` in `@organizer/shared` (fetch with the Bearer header, reconnect with
  backoff, 45 s heartbeat timeout, 30 s polling while down, a fresh token after `token_expired` or 401),
  started by `src/live/connector.ts`; `src/live/live.ts` turns events into query invalidations (skipped
  for an entity with a pending change or an already cached version), shows the sidebar "Live" state and
  a no-access screen on `access_revoked` for the current space.

## Task panel (step 4)

- One `TaskPanel` (`src/components/task/`), nested under the screen's route: `/s/:spaceId/tasks/:taskId`,
  `/s/:spaceId/projects/:id/tasks/:taskId`, `/s/:spaceId/areas/:id/tasks/:taskId` (`PanelLayout`,
  `TaskPanelRoute`). At 1024 px and wider it sits beside the list (the list stays usable, another row
  swaps the content: the history entry is replaced); narrower it replaces the list with "‹ Back". Opening
  from a row pushes one entry, so browser Back closes it; a direct link opens the list with the panel. Esc
  closes (Esc in the title reverts first); focus moves into the panel and back to the row.
- Not found, no access, in Trash: `POST /api/items/resolve` after the 404 picks the ON-05 text.
- Autosave per field, each its own `PATCH` with `baseVersion`, one after another: status, due date
  (date only), assignee, repeat at once; the title on blur or Enter (required, ≤ 200; Esc reverts); the
  description 1 s after the last keystroke and on blur ("Saving…" / "Saved"; plain text, `http(s)://`
  URLs shown as links, never HTML). A focused text field keeps its `baseVersion` from the focus, so a
  change by someone else meanwhile answers 409: the fresh value and "Updated by <name> — your change was
  not applied". A live update never overwrites a focused field; on blur the fresh value shows with
  "Changed by <name>". Viewers and archived tasks: read only. Done on a routine follows the checkbox
  rules (Ask me: the date picker first). Actions: Copy link, Archive, Delete (Undo 5 s).
- Repeat editor (inside the panel): None, Daily, Weekly (weekdays), Monthly (on day N / on the Nth
  weekday, from the due date), Yearly, Custom (every N days/weeks/months/years); By schedule / From
  completion / Ask me; ends Never / On date / After N times; the next 3 due dates from
  `@organizer/rules` (device's local date; `src/lib/repeat.ts`). Done sends `repeatRule`, `repeatMode`,
  `repeatStart` (the due date, else today) and `today` in one PATCH; Back discards.
- Link editor: the space's active projects and areas with a search, current links on top; each checkbox
  links (`POST /api/links`) or unlinks (`DELETE /api/links/:id`) at once.
- `QuickAddTask` ("+ Add task", reusable): Enter creates and clears, Shift+Enter or "Open" creates and
  opens the panel; on a project/area page the task is linked (`linkTo`, stored in Resources), on Tasks
  with Today it is due today, else the API's default (Inbox). Optimistic, rolled back with the toast.
- Global Add → Task: sidebar New → Task or `N` (not in a text field, editors and owners) opens an empty
  panel over the current screen (Tasks, project or area page; elsewhere Tasks); the task is created when
  a title is entered; closing it empty creates nothing.
- Project and area pages: linked tasks have the checkbox (the task is read first for its repeat fields)
  and a row menu (To do / In progress, "Remove from project/area" with Undo = link again at the old
  position). Tasks rows have the same status menu.
- Live: the link lists of project and area pages are keyed by space (`linksKey`), an event invalidates
  only its own space's.

## Agenda, Calendar and the event panel (step 5)

- Agenda `/s/:spaceId/agenda` (`src/pages/AgendaPage.tsx`, `src/api/agenda.ts`):
  `GET /api/spaces/:id/agenda?tz=<device zone>` → Now (the running events, also in Today), Overdue (≤ 50
  and "N more" from `overdueTotal`), Today (the server's order: all-day / multi-day events and
  deadlines, then events, done tasks and routine completions by time, then open tasks; ended events
  dimmed), Tomorrow. Filters People (Everyone / Me / picked members → `assignees`), Scope (whole space
  or picked projects and areas → `links`) and Show Tomorrow, per device and space in localStorage
  (`organizer.agenda.<spaceId>`). Task rows: the checkbox ticks at once while the task is read for its
  repeat fields (`useQuickCheck` in `src/api/tasks.ts`; routines complete, "Ask me" asks the date,
  Cancel rolls back; Undo 5 s); the same instant tick on project and area pages. Quick add (due
  today), "Open Calendar", "New event". The query key holds the local date: the device's midnight
  re-queries; live events refetch it.
- Calendar `/s/:spaceId/calendar?view=week|month|day&date=YYYY-MM-DD` (`src/pages/CalendarPage.tsx`,
  layout `src/lib/calendar-layout.ts`, time helpers `src/lib/time.ts`): `GET …/calendar?from&to&tz`;
  Week (default) and Day: the time grid (48 px per hour), overlaps side by side, all-day and multi-day
  events and task chips (done struck through) in the top band, the current-time line; Month: six weeks.
  The last view is stored per device (`organizer.calendar`); the week starts on the profile's
  `preferences.weekStart` (Settings → Week starts on: Monday / Sunday / Saturday). ≥ 768 px, editors
  and owners: drag an event (15-minute snap, across days) or its bottom edge; focus an event and use
  the arrows (15 min / 1 day), Shift+↑/↓ to resize; drag a task chip to another day
  (`PATCH dueDate`); drag on empty time (or click: one hour) opens a new event with that range. A recurring
  event asks "Only this event / This and following / All events"
  (`PATCH /api/events/:id/occurrences/:key`, `scope`; All events shifts the series by the same difference,
  counted in the event's zone). Moving to another day with All events or This and following rewrites the
  rule in the same body (`rrule`, `lib/rule-shift.ts`): weekly BYDAY swaps the moved weekday, BYMONTHDAY
  takes the new day, an Nth weekday takes the new weekday and week (a fifth week only for a `-1` rule, else
  "Couldn’t move" toast; the event panel does the same when a repeating event's start date changes). All-day and multi-day band items move by days (drag, ←/→). Each move first reads
  the event: if its stored times differ from what was shown, it is rolled back with "Updated by … — your
  change was not applied" and nothing is sent; moves of one event are sent one after another, and the
  focused event keeps keyboard focus. Moves are optimistic, rolled back with the toast; "Event moved" / "Due date changed" with Undo (not
  for "This and following", which splits the series). < 768 px: Day and a list by day, no drag; a tap
  on empty time creates. Viewers: no drag, no create.
- Event panel (`src/components/event/EventPanel.tsx`): the task panel's pattern and routing
  (`…/events/:eventId` under Agenda, Calendar and the project and area pages; `EventPanelRoute`, the
  screen's query string is kept). Title, start / end (shown and entered in the device zone, converted
  to the event's zone), All day, Multi-day, Repeat (the repeat editor with event semantics: no
  completion modes, a timed end date as `…T235959`), Location, Description, links (the link editor),
  menu Copy link / Archive / Delete (Undo). Each field is its own `PATCH` with `baseVersion`; 409, focus
  protection and the not-found texts as in the task panel; a recurring event's panel edits the whole
  series. New → Event, "New event" and "Add event" on project and area pages open an empty panel with
  the next full hour, one hour long (Calendar: the dragged range); the event is created on the first
  title. Participants are not built (events have no participants).
- Repeat preview by mode (tasks): By schedule the schedule dates, From completion the dates as if
  completed today, Ask me "You’ll pick each next date".

## Documents, the editor and version history (step 6)

- Route `/s/:spaceId/documents/:id` (`pages/DocumentPage.tsx`), full width; the breadcrumb goes back
  to where it was opened from (router state `from`, else the space home). Created with "Add document"
  on a project or area page (Resources, linked) or New → Document (sidebar, shortcut `D`); the new
  document opens with the cursor in the title.
- Header: title (saved on blur or Enter, Esc reverts, PATCH with `baseVersion`, a 409 shows a toast and
  the current title), links (the task link editor), the connection indicator (Connected / Reconnecting
  / Offline; edits stay in the local Yjs document and sync on reconnect), the avatars of the people in
  the document (awareness field `organizer`) and the actions menu (Version history, Save version, Copy
  link, Archive, Delete with Undo). Not found, no access, trash and archived use the ON-05 texts.
- Editor (`components/document/DocumentEditor.tsx`): BlockNote with the restricted schema of
  `@organizer/editor/schema` (the same block set the mobile bridge will use) bound to Yjs over
  Hocuspocus (`collab/session.ts`: token refreshed about 60 s before `exp` and the provider reconnected;
  a `token_expired` close reconnects with a fresh token; an access-loss close shows the no-access
  screen). Our own slash menu (`SLASH_MENU_KEYS`); pasting or dropping a file shows "Images are coming
  later" and inserts nothing. Remote cursors in the member's colour (`collaboratorColors` of
  `@organizer/tokens`), the name label only on move and hover. Viewers and archived documents: read
  only, no slash menu, no side handle.
- Version history (`components/document/HistoryPanel.tsx`): side panel (≥ 1024 px, full width below),
  newest first, Load more, contributors, a "manual" mark; a revision opens a read-only preview
  (`GET /api/documents/:id/revisions/:version/content`) with "Back to current" and "Restore this
  version" (collab `{type:"restore"}`; disabled with "Others are editing — restore when you're alone"
  while someone else is connected; viewers cannot restore). Save version sends `{type:"checkpoint"}`
  and shows "Version saved" or, when the reply's `created` is false, "No changes since the last version".
- Recurring events in the event panel: each change (the title on blur or Enter) and Delete ask "Only
  this event / This and following / All events" and use the occurrence routes; Undo restores the
  previous event version, except after "This and following".
- Tests use a fake provider (`collab/fake-provider.ts`, `fakeCollabConnector`); the documents e2e
  spec (`e2e/documents.spec.ts`) runs against the mocked API and an in-process Hocuspocus relay
  (`e2e/collab-relay.ts`, in memory, port 4190; the e2e build sets `VITE_COLLAB_URL` to it).

## Content Security Policy (production)

No third-party scripts; set on the web server (header), for example:

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-<hash of the inline theme script in index.html>';
  style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self';
  connect-src 'self' <API origin> https://auth.zettelkast.com; frame-ancestors 'none';
  base-uri 'self'; form-action 'self' https://auth.zettelkast.com
```

`connect-src`: only the app itself, the API (if on another origin; also SSE) and the collab
`wss://` origin (`VITE_COLLAB_URL`, when not same origin) and Keycloak (discovery, token, end-session). `img-src https:` is for
avatar URLs from the identity provider (`picture`). Recompute the script hash when the inline script
in `index.html` changes.

## Design tokens, Theme and Style

- Colours, radii, spacing, fonts and the type scale come from `@organizer/tokens`
  (`packages/tokens`); `src/styles.css` imports its generated `tokens.css` (CSS variables) and
  `theme.css` (the Tailwind mapping: `bg-surface`, `text-ink`, `border-border`, …). Tailwind's own
  palette is removed; hex colours in `src` fail a unit test.
- `<html data-theme="light|dark" data-style="calm|vivid">`. The source is `GET /api/me`
  `preferences`; a change is `PATCH /api/me` (optimistic; requests go out one after another; a failure
  rolls back only its own change, so the last successful change wins, `src/api/hooks.ts`). localStorage
  (`organizer.theme`, `organizer.style`, `src/lib/appearance.ts`) is only the first-paint cache. The inline script in `index.html` sets the attributes before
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

- Unit (Vitest, jsdom; part of `pnpm test`): `pnpm --filter web test`. Screen tests use MSW
  (`src/test/msw.ts`: the real API client against `http://api.test`, unhandled requests fail).
- Stories of the lists step use an in-memory route table instead of MSW (`src/stories/mock-api.ts`; no
  service worker needed in the browser test run).
- End-to-end tests (Playwright, Chromium, `e2e/`): once `pnpm --filter web exec playwright
install chromium`, then `pnpm --filter web e2e` (builds and serves the app on port 4173). Keycloak and
  the API are mocked with `page.route` (`e2e/mock.ts`, built with `VITE_OIDC_AUTHORITY` /
  `VITE_API_URL` pointing at fake hosts; no real Keycloak).
- Token contrast check: `pnpm --filter @organizer/tokens test`.
