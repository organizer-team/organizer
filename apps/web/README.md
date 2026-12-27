# @organizer/web

The React + Vite web client (Tailwind v4, shadcn/ui-style components, React Router 7, TanStack
Query). Step 1: the app shell, design tokens, Theme and Style, Storybook. Step 2: sign-in
(Authorization Code + PKCE with Keycloak), the API client and the real user and spaces; the content
screens (Inbox, Projects, …), Search and New are still placeholders. Step 3: Projects, Areas, the
project and area pages, the Tasks view and live updates. Step 4: the task panel (details, repeat and
link editors, quick add, global Add → Task). Step 5: Agenda, Calendar and the event panel. Step 6:
the document editor and version history. Step 7, phase 1: Inbox, Resources, Archive and Trash. Search,
space settings, members and invites, and the account screens are still placeholders.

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
  (`src/auth/session.tsx`). Scope `openid profile email offline_access` (`OIDC_SCOPE` in
  `@organizer/shared` `oidc.ts`); `kc_idp_hint=google|github` per button.
- Sign-in lifetime (ADR-027): with `offline_access` the refresh token is an offline token, bound to
  a Keycloak offline session instead of the SSO session. A refresh (the `refresh_token` grant at the
  token endpoint only, never an iframe or `prompt=none`) therefore works after hours of inactivity or
  a sleeping device, until the realm's Offline Session Idle (time without a refresh) or Offline Session
  Max passes, or the session is revoked; then the refresh fails with `invalid_grant` and the app
  shows "Session expired" as before. If Keycloak does not grant `offline_access` (token `scope`
  without it), the app keeps the normal refresh token (lifetime = the SSO session) and logs one
  console warning per page session; sign-in never fails because of it.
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
  1 hour). Sign-out: the refresh token is revoked at Keycloak's revocation endpoint (discovery
  `revocation_endpoint`, `token_type_hint=refresh_token`; `revokeRefreshToken` in `@organizer/shared`,
  under the refresh Web Lock so it is the latest token), then the stored user is removed, the other
  tabs are told, then end-session with `id_token_hint` and `post_logout_redirect_uri`. A failed
  revoke (network, non-2xx, 5 s timeout) never blocks the sign-out: a note waits in sessionStorage
  (`organizer.signout-note`, `src/auth/signout-note.ts`) and the sign-in screen shows it once.
  "Try another account" and account deletion revoke the same way (no note) before dropping the tokens.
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
  `TaskPanelRoute`). Since the 2026-12-26 design alignment it is the task sheet: a full-height overlay
  (`components/ui/sheet.tsx`, scrim, 460 px on the right, full width below 768 px) over the current
  screen instead of a side panel beside the list; a click on the scrim closes it. Opening from a row
  pushes one entry, so browser Back closes it; a direct link opens the list with the sheet. Esc closes
  (Esc in the title reverts first, Esc in a popover closes only the popover); focus moves into the sheet,
  stays inside (Tab trap) and returns to the row.
- Not found, no access, in Trash: `POST /api/items/resolve` after the 404 picks the ON-05 text.
- Autosave per field, each its own `PATCH` with `baseVersion`, one after another: status, due date
  (date only), assignee, repeat at once; the title on blur or Enter (required, ≤ 200; Esc reverts); the
  description 1 s after the last keystroke and on blur ("Saving…" / "Saved"; plain text, `http(s)://`
  URLs shown as links, never HTML). A focused text field keeps its `baseVersion` from the focus, so a
  change by someone else meanwhile answers 409 with the toast "Updated by <name> — your change was not
  applied". A refused title, description (or, in the event panel, location) save keeps the typed text
  with "Not saved — Retry" (saved again over the latest version) and "Use theirs" (the server's value);
  after a refused description save the automatic saves wait for Retry. A live update never overwrites a focused field; on blur the fresh value shows with
  "Changed by <name>". Viewers and archived tasks: read only. Done on a routine follows the checkbox
  rules (Ask me: the date picker first). Actions: Copy link, Archive, Delete (Undo 5 s).
- Repeat editor (a popover anchored to the Repeat field, `components/ui/popover.tsx`): None, Daily, Weekly (weekdays), Monthly (on day N / on the Nth
  weekday, from the due date), Yearly, Custom (every N days/weeks/months/years); By schedule / From
  completion / Ask me; ends Never / On date / After N times; the next 3 due dates from
  `@organizer/rules` (device's local date; `src/lib/repeat.ts`). Done sends `repeatRule`, `repeatMode`,
  `repeatStart` (the due date, else today) and `today` in one PATCH; Cancel or Esc discards.
- Link editor (a popover anchored to the Links field): the space's active projects and areas with a search, current links on top; each checkbox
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

## Design alignment with the mockups (2026-12-26)

Structure as in `docs/design/mockups/` (pairs in `docs/design/compare/`):

- Task sheet: see "Task panel" above; the event panel uses the same sheet. Repeat and link editors are
  popovers anchored to their fields.
- Settings: a section navigation on the left; every section has its route: `/settings/profile`,
  `/settings/appearance`, `/settings/calendar`, `/settings/account`, `/settings/about`. `/settings`
  redirects to `/settings/profile` from 768 px; below it shows the section list, and a section opens
  with "‹ Back".
- New menu (sidebar `+`, WAdd): six entries with descriptions and letters: Task (T), Document (D),
  Event (E), Project (P), Area (A), Folder (F); while the menu is open the letter picks the entry.
  Project and Area open the create dialogs; Folder creates a folder in the Resources root, or in the
  current folder on a Resources folder page. The global shortcuts N and D stay.
- Inbox: every row has a visible Move button; "Select" in the header starts selection mode (checkboxes,
  a bottom action bar with Link to… / Link & file / Move / Archive); Esc leaves it. Keyboard shortcuts
  unchanged.
- Agenda: a persistent Filters panel on the right from 1280 px (People, Scope, Show Tomorrow); narrower,
  a "Filters" button opens it as an overlay. The NOW card at the top shows the current events with the
  time left and an open action.
- Resources: a grid of folder cards (icon, name, item count) above the item list; dropping items and
  folders on a card works like dropping on a folder row.
- Project and area pages: two columns from 1024 px, tasks on the left, documents and events stacked on
  the right (the area's projects block stays on top); one column below.
- Document editor: a sticky top bar with the breadcrumb (space › Resources › folders, or the project or
  area it was opened from; every segment a link), presence, "Saving…/Saved" and the actions menu; the
  title is large in the body.
- Tasks: the "Sort: … ▾" menu (also on Projects and Areas) and the Status ▾ / Assignee ▾ / Project ▾
  filter dropdowns with the Overdue and Today toggles.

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

## Inbox, Resources, Archive and Trash (step 7, phase 1)

- Data and actions in `api/storage.ts` (keys `['space', id, 'inbox' | 'resources' | 'folders' |
'archive' | 'trash']`, refreshed by live updates of items, folders, projects and areas).
- Inbox `/s/:spaceId/inbox` (`pages/InboxPage.tsx`): `GET …/inbox`, newest first; the add row (Enter: a
  task; `/doc Title`: a document; `/event`: the new event panel; Shift+Enter adds and opens). Row actions
  on hover (the "⋯" menu below 768 px): Link to… (an active project or an area: only
  `POST /api/links/batch`; the row stays and shows its project and area chips from the
  list's `links`, refetched after an action and on every `link.*` live event), Link & file (the same, after a move to the Resources root), Move to… (folder picker, `POST …/move`), Archive (`POST
…/archive` with `baseVersion`). Checkboxes, Shift+click ranges and Select all act on the selection;
  every action shows ONE toast with Undo for all items (unarchive; Link to…: links removed; Link & file:
  links removed and moved back). Keyboard (not in text fields, not while a dialog is open): J/K, X, L,
  Shift+L (Link & file), M, E, Enter, Esc. Tasks and
  events open in their panels over the Inbox, documents on their page.
- Resources `/s/:spaceId/resources`, `/s/:spaceId/resources/f/:folderId` (`pages/ResourcesPage.tsx`):
  breadcrumb from the folder tree (`GET …/folders`), subfolders first, then items and links ("Link"
  badge); sorts Manual (the API's position order), Title, Recently updated, Date created (client side,
  per device, `organizer.resourcesList`; the sorts other than Manual order only the pages loaded so far,
  100 entries each, as the API sorts by position only); New folder, Rename (`baseVersion`), Delete (Undo restores),
  Move to… (a folder cannot be moved into itself or below; a folder move has a toast with Undo, a drop
  onto its current parent sends nothing), HTML drag and drop of items and folders
  onto folder rows and breadcrumb links; refusals (`cycle`, `folder_too_deep`, `parent_trashed`,
  `archived`) are shown as toasts.
- Archive `/s/:spaceId/archive` (`pages/ArchivePage.tsx`): grouped Projects, Areas, Folders, Documents,
  Tasks, Events, newest first; Unarchive says where it went (`movedToInbox`: "restored to Inbox",
  `movedToRoot`: "restored to Resources"); archived objects open read only (folders have no page).
- Trash `/s/:spaceId/trash` (`pages/TrashPage.tsx`): "Deleted by · when · N days left" (folders: items
  inside); Restore (409 `parent_trashed` on an item: "Restore to Inbox" with `{ toInbox: true }`);
  owners: Delete forever (dialog naming it, "This can't be undone") and Empty trash (confirmed).
  "Open in trash" on the ON-05 "in the trash" screens (task panel, document page) for editors and
  owners.
- Document page: "Restore this version?" confirmation ("The current text is kept as a version."), and a
  "Saving… / Saved" indicator (a title save in flight or local edits the co-editing server has not
  confirmed, the provider's unsynced count). While either is pending, in-app navigation asks "You have
  unsent changes. Leave anyway?" (router blocker, `lib/leave-guard.tsx`) and closing or reloading the
  tab triggers `beforeunload`; nothing is asked once everything is synced. Undo of an event change or a cancelled occurrence first
  reads the event: if someone changed it since, nothing is restored ("Changed by <name> since — can't
  undo").
- Stories `Storage/Screens` (every screen, dialog, empty and error state, four Theme × Style); e2e
  `e2e/storage.spec.ts` with `e2e/storage-mock.ts`.

## Search, spaces, members, invites and the account (step 7, phase 2)

- Data in `api/people.ts`; recent items in `lib/recent.ts` (localStorage `organizer.recent`, at most 10,
  recorded when an item is opened from the palette or the results page and when a document loads).
- Search palette (`components/search/SearchPalette.tsx`): Cmd/Ctrl+K anywhere in the shell (not in a
  text input or textarea, not
  inside the document editor, which keeps its own shortcuts) or the sidebar Search button; Esc closes.
  Empty: recent items of the current space and commands (New task / document / event for editors,
  Go to Agenda / Tasks / Projects / Areas / Inbox / Calendar, Switch to <space>). Typing (2+ characters,
  200 ms debounce, NFC-normalised): `GET /api/search?spaceId=` and at most 8 results of the current
  space with the match highlighted; "See all results" opens `/s/:spaceId/search?q=`. Arrow keys and
  Enter work without the mouse.
- Results page `/s/:spaceId/search` (`pages/SearchPage.tsx`): type filters (Tasks, Documents, Events,
  Projects, Areas), place filters (Inbox, Resources, Archive), "All spaces" (the space name per row),
  snippets of document text, Load more; `textSearched: false` shows "Type 3+ characters to search
  document text". The filters are applied to the loaded pages (the API has no type or place filter);
  the place comes from the result's `home` (`inbox`, `resources`; archived rows: Archive). When the
  filters hide every loaded result, up to 5 pages load by themselves, then "No results on the pages
  loaded so far." with Load more. A failed page stops every automatic load and shows "Couldn’t load
  more" with Retry (no request loop).
- Space switcher: switching keeps the current section (Inbox, Agenda, Projects, Areas, Resources,
  Tasks, Calendar, Archive, Trash, Search, Settings), else opens the Inbox.
- Space settings `/s/:spaceId/settings` (`pages/SpaceSettingsPage.tsx`): name (owners; `baseVersion`),
  members with roles (owners change roles and remove after a confirmation), former members on demand,
  invites (owners: email + role → the link shown once with Copy; list with Pending / Accepted / Expired
  / Revoked; Revoke), Leave space and Delete space (owners, the name typed exactly) with the API's
  messages (`last_owner`, …). A personal space shows only its name.
- Deleted spaces `/spaces/deleted` (`pages/DeletedSpacesPage.tsx`): `GET /api/spaces/trash` with Restore.
- Invite `/invite/:token` (`pages/InvitePage.tsx`, outside the shell): signed out a prompt whose
  "Sign in" keeps the link as the return target; signed in the space, inviter and role from
  `GET /api/invites/:token`, "Join <space>" (`POST /api/invites/accept`) and "Not now" (to `/`,
  nothing sent, the invite stays pending; the API has no decline route). Every error code has its
  own screen (`invite_not_found`, `invite_expired`, `invite_revoked`, `invite_used`, `space_deleted`,
  `invite_email_mismatch` with the masked email, `email_not_verified`, `already_member` with a link to
  the space, `personal_space`).
- Profile & settings `/settings`: display name autosaved (600 ms after typing and on blur; empty =
  the sign-in name, `displayName: null`), avatar and email from the sign-in account; Sign out
  (this device: revoke, end-session); Sign out everywhere (`Session.signOutEverywhere()`: revokes this
  device's token, signs out locally and opens the Keycloak account console's Applications page,
  `<authority>/account/applications`, where the user ends Organizer's offline sessions on the other
  devices; organizer tokens cannot call Keycloak's Account REST API, ADR-027); Delete account: explanation, the spaces from
  `GET /api/me/deletion-check` block it, the email typed (case-insensitive), `DELETE /api/me`, then
  `Session.deleteAccount()` drops our tokens only and starts an auth request with
  `kc_action=delete_account`. The callback with `kc_action_status=cancelled|error` shows "Your sign-in
  account was not deleted" ("Delete sign-in account" / "Try again", "Back to sign-in"); a 403
  `account_deleted` from `/api/me` or `/api/spaces` shows "Your Organizer account was deleted." ("Delete sign-in account", "Sign out").
  A 403 `missing_email` shows "Your account has no email address." (`components/MissingEmailScreen.tsx`,
  ON-02 c2) with a link to the Keycloak account console (`<authority>/account`), "Try another account"
  (`Session.switchAccount()`: our tokens dropped, sign-in again with `prompt=login`) and "Sign out"; no
  Retry.
- Stories `People/Screens`; e2e `e2e/people.spec.ts`.

## Safety screens (2026-12-25)

- Every route has an error boundary (`components/RouteError.tsx`, `withErrorBoundaries` in
  `routes.tsx`): "Something went wrong" with "Reload", the error logged with `console.error`; the
  nearest boundary catches, so the shell stays around a broken screen.
- A project, area or folder that answers 404 (`components/storage/Unavailable.tsx`): `POST
/api/items/resolve` picks "This <kind> no longer exists", "You don’t have access to this <kind>" or
  "This <kind> is in the trash" (with "Open in trash" for editors and owners; an archived folder: "This
  folder is archived" with "Open Archive") and a way back; no Retry.
- Cmd/Ctrl+K does not open the palette from a text input or textarea (the palette's own field excepted).
- Stories `Safety/Screens`; e2e `e2e/predeploy.spec.ts`.

## Content Security Policy (production)

No third-party scripts; set on the web server (header), for example:

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-<hash of the inline theme script in index.html>';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.googleusercontent.com https://avatars.githubusercontent.com; font-src 'self';
  connect-src 'self' <API origin> https://auth.zettelkast.com; frame-ancestors 'none';
  base-uri 'self'; form-action 'self' https://auth.zettelkast.com
```

`connect-src`: only the app itself, the API (if on another origin; also SSE) and the collab
`wss://` origin (`VITE_COLLAB_URL`, when not same origin) and Keycloak (discovery, token, revoke, end-session). `img-src` allows only
the avatar hosts of the identity providers (`picture`: Google `*.googleusercontent.com`, GitHub
`avatars.githubusercontent.com`) besides `'self'` and `data:`; an avatar from another host does not
load and `Avatar` shows the initials (`onError`). Add a host here and in both Caddyfiles for a new
identity provider. Recompute the script hash when the inline script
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
