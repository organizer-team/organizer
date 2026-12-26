# Web gaps before the first deployment

Audit of the open web conditions of every story in `docs/user-stories.md` (2026-12-25, branch
`docs/web-gaps`, after `feat/web-remaining`). Each open condition was checked against `apps/web/src`
(and `apps/api/src` where the API decides). No code was changed. Paths are relative to `apps/web/src`
unless they start with `docs/`, `apps/` or `db/`.

Classes:

- **Before deploy**: without it a user loses data, hits a dead end, sees wrong information, or there is a
  security or privacy problem.
- **Later**: convenience, polish, power-user features, rare edge cases with a safe fallback.
- **Mobile only**: the condition applies to the mobile app.
- **Already done**: the code meets it; the story's Web status line was updated.

Counting unit: one table row. A row groups the open conditions of one story that share a class and a
reason (for example "c5, c6 texts").

## 1. Summary

| Class         | Rows |
| ------------- | ---: |
| Before deploy |   10 |
| Later         |  118 |
| Mobile only   |    8 |
| Already done  |   13 |
| **Total**     |  149 |

### Before-deploy list

Nine items (B1–B9) for 10 rows: B4 covers the TK-06 and EV-02 rows.

| #   | Item                                                                                                                            | Story          | Why                                                                                          | Size | API/DB change           |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------- | ---- | ----------------------- |
| B1  | Inbox "Link to…" only links (the item stays in the Inbox); new "Link & file" (Shift+L) links and moves to the Resources root    | PA-02 c4       | Today "Link to…" moves the item out of the Inbox: the action does something else than it says | S–M  | no                      |
| B2  | `home` in `GET /api/search` results; the place filter uses it                                                                   | NV-05          | Resources-root items are filtered as Inbox: wrong results                                    | S    | yes (API + shared Zod)  |
| B3  | Leave confirmation on the document page while edits or a title save are not confirmed (tab close, reload, in-app navigation)    | DC-07          | No local persistence of the Yjs document: leaving loses the unsent text                      | S    | no                      |
| B4  | Keep the typed description when its save fails or conflicts (task panel; event panel description the same)                      | TK-06 c6, EV-02 (2 rows) | The panel replaces the draft with the server value: the typed text is gone                  | S–M  | no                      |
| B5  | Tick the open Keycloak client boxes (public client, flows, PKCE S256, audience mapper, refresh rotation, token lifespan)          | (deploy)       | Security settings of the sign-in; without the audience mapper every request is 401          | S    | no (Keycloak config)    |
| B6  | Publish the Privacy policy and Terms texts at `/privacy` and `/terms`                                                           | ST-07 c2       | Both pages are placeholders ("This page will be published before the launch")                | S    | no (content)            |
| B7  | Schedule `purge_trash('30 days')` on the server                                                                                 | TR-05 c2       | Trash and deleted spaces say "deleted forever in N days" but nothing purges: wrong, privacy  | S    | no (function exists)    |
| B8 | "Decline" / "Not now" on the invite screen, going to `/` | SP-11 c4 | The invite screen is a bare frame with only "Join": no way out | S | no |
| B9 | Screen for 403 `missing_email` with "Sign in with another account" and "Sign out" | ON-02 c2 | "Couldn't load spaces" with a Retry that never succeeds, no sign-out | S | no |

B8 and B9 are web dead ends found in review; B5–B7 are not web code; B5 and B7 are server and Keycloak setup, B6 is text the project owner writes.

### Status (2026-12-25, branch `fix/web-predeploy`)

- **Done:** B1 ("Link to…" only links, the row keeps a project/area chip; "Link & file", Shift+L, in the
  row actions, the row menu and the selection bar, links and moves to the Resources root; one Undo
  each), B2 (`SearchItem.home` = `inbox | resources | project | area` and `folderId`; archived rows keep
  their real home with `archived: true`; the place filter uses it), B3 (router blocker "You have unsent
  changes. Leave anyway?" and `beforeunload` while a title save is pending or collab has unsynced
  changes), B4 (task and event panels: a failed or conflicting title, description or location save keeps
  the typed text with "Not saved — Retry" and "Use theirs"), B8 ("Not now" to `/`; no decline route in
  the API, so no "Decline"), B9 (the `missing_email` screen with the account console link, "Try another
  account" (`prompt=login`) and "Sign out").
- **Done, safety items:** the search results stop auto-loading after a failed page ("Couldn’t load
  more" with Retry); not-found / no-access / in-trash (and archived, for folders) screens for projects,
  areas and folders with "Open in trash"; an error boundary on every route ("Something went wrong" with
  "Reload", logged with `console.error`); Cmd/Ctrl+K is ignored in text inputs and textareas (not in the
  palette's own field).
- **Open:** B5, B6, B7 (deployment).

## 2. Tables per epic

### Onboarding & sign-in

| Story | Condition (short)                                                   | Class         | Why                                                                 | Size | API/DB | Notes                                                                                     |
| ----- | ------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------- | ---- | ------ | ----------------------------------------------------------------------------------------- |
| ON-01 | c6 `organizer://` callback                                          | Mobile only   | Mobile                                                              | –    | –      |                                                                                           |
| ON-02 | c3 "Sign-in failed. Please try again."                              | Already done  | Shown on a failed start or an `error` return                        | –    | no     | `pages/SignInPage.tsx:68`, `:92`                                                          |
| ON-02 | c4 offline message, not sent to the provider                        | Already done  |                                                                     | –    | no     | `pages/SignInPage.tsx:85`                                                                 |
| ON-02 | c1 cancel at the provider returns without an error                  | Later         | A cancel comes back with `error=` and shows "Sign-in failed"; buttons work | S    | no     | `pages/SignInPage.tsx:68`                                                                 |
| ON-02 | c2 screen for 403 `missing_email` with "Sign in with another account" and "Sign out" | **Before deploy** | Dead end: "Couldn't load spaces" with a Retry that never succeeds, no sign-out | S | no | Done 2026-12-25 (B9). `routes.tsx:136-151`; like `AccountDeletedScreen` (B9) |
| ON-02 | c5 "Organizer is unavailable right now" text                        | Later         | "Couldn't load spaces" + Retry, still signed in                     | S    | no     | `routes.tsx:136`                                                                          |
| ON-03 | c1, c3, c5 personal space created, marked "Personal", one per user  | Already done  | Backend trigger; the switcher marks it                              | –    | no     | `components/SpaceSwitcher.tsx`                                                            |
| ON-03 | c2 empty state with the five "New …" actions and the PARA line      | Later         | Polish; every section has its own empty text (`nav.ts:33-49`)       | M    | no     |                                                                                           |
| ON-03 | c4 "We couldn't set up your account" with Retry                     | Later         | "Couldn't load spaces" + Retry, no broken shell                     | S    | no     | `routes.tsx:149-151`                                                                      |
| ON-04 | c2, c3 notice "The space you used last is no longer available."     | Later         | Falls back to the personal space silently                           | S    | no     |                                                                                           |
| ON-05 | c1–c4 for projects, areas and folders, "Open in trash" for them | Later | Misleading: a 404 shows "Couldn't load this project" with a Retry that cannot help; nothing is lost | S | no | Done 2026-12-25 (safety item). `pages/ContainerPage.tsx:98-104`; reuse the `unavailableText` pattern of `components/task/TaskPanel.tsx:461-478` / `pages/DocumentPage.tsx:54-82`; optional in PR 1 |
| ON-05 | c6 mobile                                                           | Mobile only   |                                                                     | –    | –      |                                                                                           |
| ON-06 | c3 unsaved field edits sent after signing in again                  | Later         | Field edits are saved at once; the document part is covered by B3   | M    | no     | The sign-in is a full redirect                                                            |
| ON-06 | c4 different account: discard with a warning                        | Later         | The redirect reloads the app, no cached data of the first user stays | S    | no     | No persisted query cache                                                                  |
| ON-06 | c5 editor read only while the dialog shows                          | Later         | Edits stay local and sync after sign-in (unless the tab is left: B3) | S    | no     |                                                                                           |
| ON-06 | c6 automated test                                                   | Later         | Implemented                                                         | S    | no     |                                                                                           |
| ON-06 | rare refresh race; sign-out during a refresh                        | Later         | Rare; the worst case is the session-expired dialog                  | S    | no     | `auth/refresher.ts`                                                                       |

### Navigation & app shell

| Story | Condition (short)                                                        | Class        | Why                                                                     | Size | API/DB | Notes                                                                                   |
| ----- | ------------------------------------------------------------------------ | ------------ | ----------------------------------------------------------------------- | ---- | ------ | --------------------------------------------------------------------------------------- |
| NV-01 | c1 sidebar sections, c3 stored collapse, c4 avatar opens settings, c7 ⌘K | Already done |                                                                         | –    | no     | `nav.ts:31-49`, `lib/sidebar.ts:13-32`, `components/Sidebar.tsx:164`, `:288`            |
| NV-01 | c2 Inbox count badge in the rail (collapse and tooltips done)            | Later        | No count anywhere yet (PA-01 c1)                                        | S    | no     | `…/counts` exists in the API                                                            |
| NV-01 | c5 skeleton                                                              | Later        | "Loading…" text instead                                                 | M    | no     |                                                                                         |
| NV-01 | c6 viewer tooltip on "New"                                               | Later        | The entries are disabled, the tooltip text is missing                   | S    | no     | `components/Sidebar.tsx:202-224`                                                        |
| NV-02 | c4 more than 100 spaces                                                  | Later        | Rare                                                                    | S    | no     |                                                                                         |
| NV-02 | c5–c7 live updates of the switcher                                       | Later        | Refetch on focus and on `member.created`/`access_revoked`               | S    | no     |                                                                                         |
| NV-02 | c8 load error in the switcher                                            | Later        | Polish                                                                  | S    | no     |                                                                                         |
| NV-04 | c1 URL per object, c5 back and forward                                   | Already done | Every object has its route                                              | –    | no     | `routes.tsx`                                                                            |
| NV-04 | c4 Copy link with "Link copied"                                          | Already done |                                                                         | –    | no     | task, event, document menus                                                             |
| NV-04 | c4 share sheet                                                           | Mobile only  |                                                                         | –    | –      |                                                                                         |
| NV-04 | c2 home breadcrumbs of tasks and events                                  | Later        | Documents, folders, projects and areas have them; panels do not         | M    | no     | Same as PA-09 c1, TK-02                                                                 |
| NV-04 | c3 "…" collapse of long paths                                            | Later        | Polish                                                                  | S    | no     |                                                                                         |
| NV-04 | c6 breadcrumbs update on a live move                                     | Later        | The page refetches; not checked separately                              | S    | no     |                                                                                         |
| NV-05 | place filter: Resources-root items counted as Inbox                      | **Before deploy** | Wrong results; the result has no `home`                            | S    | yes    | Done 2026-12-25 (B2). `pages/SearchPage.tsx:33-38`; add `home` to `SearchItem` (`packages/shared` `search.ts`, `apps/api/src/content/search.ts`) |
| NV-05 | palette: all spaces, grouping by type, switching the space on open       | Later        | Current space only (step-7 plan); results open by their own URL          | M    | no     | See section 4                                                                           |
| NV-05 | c4, c5 texts, 300 ms debounce                                            | Later        | Polish                                                                  | S    | no     |                                                                                         |
| NV-05 | auto-load keeps requesting `/api/search` in a loop while the server fails | Later | Only when filters hide whole pages and the server keeps failing; S fix | S | no | Done 2026-12-25 (safety item). `pages/SearchPage.tsx:92-95` counts only loaded pages, so a failed page is fetched again and again |
| NV-05 | ⌘/Ctrl+K opens the palette from plain text inputs                        | Later        | Only contenteditable is skipped; harmless                               | S    | no     | Done 2026-12-25 (safety item). `routes.tsx:210-217` |
| NV-06 | c1 Project, Area, Folder in "New"                                        | Later        | "New" has Task, Event, Document; the others on their screens            | S    | no     | `components/Sidebar.tsx:189-230`                                                        |
| NV-06 | c2 home from the open folder / project / area                            | Later        | Quick add rows do it per screen; "New" creates in the Inbox             | S    | no     |                                                                                         |
| NV-06 | c3 document opens with the cursor in the title                           | Later        | Not checked separately                                                  | S    | no     |                                                                                         |
| NV-06 | c4 viewer tooltip; c5, c6 texts                                          | Later        | Disabled; the generic error toast                                       | S    | no     |                                                                                         |
| NV-06 | c4 mobile Add tab                                                        | Mobile only  |                                                                         | –    | –      |                                                                                         |
| NV-07 | projects, areas, folders; c5                                             | Later        | Same as ON-05                                                           | S    | no     | Done 2026-12-25 for projects, areas, folders (safety item).  |
| NV-09 | c1–c4 rail 768–1024, drawer below 768, closes on choose/outside/Esc, stored state back | Already done |                                                          | –    | no     | `lib/sidebar.ts:61-64`, `components/AppShell.tsx:48-86`                                 |
| NV-13 | end line, NOW line, "ends in N min", "Done HH:MM by", "Ended", skeleton, c11 texts | Later | Polish; the data and order are right                                   | M    | no     |                                                                                         |
| NV-14 | types, done and past toggles, Unassigned, former members, Not linked, search, dot, c7, c8 | Later | The API supports them; power-user filters                       | M    | no     |                                                                                         |

### Spaces & sharing

| Story | Condition (short)                                                | Class        | Why                                                         | Size | API/DB | Notes                                           |
| ----- | ---------------------------------------------------------------- | ------------ | ----------------------------------------------------------- | ---- | ------ | ----------------------------------------------- |
| SP-01 | c3 counter, c5 "Invite people", c6 text                          | Later        | Polish                                                      | S    | no     |                                                 |
| SP-02 | c3, c5, c6 texts                                                 | Later        | The button is disabled; API reason shown                    | S    | no     |                                                 |
| SP-02 | c4 conflict choice                                               | Later        | A toast; retyping a name is trivial                         | S    | no     |                                                 |
| SP-03 | Undo in the toast, c5 live for others, c6 text                   | Later        | Restore from Deleted spaces exists                          | S    | no     |                                                 |
| SP-04 | c1 "Space settings" in the switcher menu                         | Already done | The status line was stale                                   | –    | no     | `components/SpaceSwitcher.tsx:118-121`          |
| SP-04 | c3 "New space" button, c4 live role switch, c5 load error text   | Later        | Polish                                                      | S    | no     |                                                 |
| SP-05 | role order, paging over 100, c4 live                             | Later        | The API returns all members                                 | S    | no     |                                                 |
| SP-06 | c3 disabled options, c4 self-demotion warning, c6, c7            | Later        | The API refuses `last_owner`; shown as a toast              | S    | no     |                                                 |
| SP-07 | c1, c3, c4, c5, c6                                               | Later        | Texts; the API refuses the only owner                       | S    | no     |                                                 |
| SP-08 | c3 actions, c5 text                                              | Later        | `last_owner` shown in the dialog                            | S    | no     |                                                 |
| SP-09 | c2, c8 texts, dialog                                             | Later        | Polish                                                      | S    | no     |                                                 |
| SP-09 | c3, c4 checks                                                    | Later        | The API has no such checks                                  | M    | yes    |                                                 |
| SP-10 | created by, accepted by, revoke confirmation, filter, c4, c6, paging | Later    | Polish                                                      | S    | no     |                                                 |
| SP-11 | "Decline" / "Not now" on the invite screen (goes to `/`) | **Before deploy** | Dead end: a bare frame with only "Join", the logo is not a link, no shell | S | no | Done 2026-12-25 (B8: "Not now" only, the API has no decline route). `pages/InvitePage.tsx:86-95`, `:129-146` (B8) |
| SP-12 | exact texts, "Sign in with another account", "Try again", c7, c9 | Later        | Every code has its own screen already                       | S    | no     |                                                 |

### PARA structure

| Story | Condition (short)                                                     | Class             | Why                                                             | Size | API/DB | Notes                                                              |
| ----- | --------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------- | ---- | ------ | ------------------------------------------------------------------ |
| PA-01 | c1, c5 Inbox count in the sidebar                                     | Later             | Convenience                                                     | S    | no     | `GET …/counts` exists, unused                                      |
| PA-01 | c2 totals ("100+ active", "Completed (N)" over 100)                   | Later             | Shows "100+" honestly                                           | S    | yes    | `pages/ContainersPage.tsx:133`; needs a count in the API           |
| PA-01 | c4 nested, expandable tree                                            | Later             | Folder list with breadcrumb instead                             | M    | no     |                                                                    |
| PA-02 | c4 "Link to…" only links; "Link & file" (Shift+L) links and moves     | **Before deploy** | Today it moves the item to the Resources root                   | S–M  | no     | Done 2026-12-25 (B1). `pages/InboxPage.tsx:235`, `:411`, `:440`; `api/storage.ts:323` |
| PA-02 | c1 created by / when, status and assignee in the row                  | Later             | The panel shows them                                            | S    | no     |                                                                    |
| PA-02 | c2 Delete and Done in the row actions                                 | Later             | Both in the item's panel or page                                | S    | no     |                                                                    |
| PA-02 | Move to Inbox; c5 text and create buttons; c8 texts                   | Later             | Polish; see section 4 for c5                                    | S    | no     |                                                                    |
| PA-07 | c2 add/remove at once, c6 viewer chips, c8 archived item read only    | Already done      |                                                                 | –    | no     | `components/task/LinkEditor.tsx`, `components/task/TaskPanel.tsx:658-659` |
| PA-07 | c1 text "Linking never moves…", from the item's menu                  | Later             | "+ Link" in the panel works                                     | S    | no     |                                                                    |
| PA-07 | c4 "<name> is no longer available", c7, c9 texts                      | Later             | The API refuses; generic toast                                  | S    | no     |                                                                    |
| PA-07 | link editor beyond the first 100 projects or areas                    | Later             | Rare; only the first page is listed                             | S    | no     | `components/task/LinkEditor.tsx:37`                                |
| PA-08 | drag reorder inside a list                                            | Later             | Sorts and Move to… exist                                        | M    | no     |                                                                    |
| PA-08 | folder tree, "Add link here", Inbox as a Move to… target, c3, c7      | Later             | Convenience                                                     | M    | no     |                                                                    |
| PA-09 | c2 chip opens, c5 live                                                | Already done      |                                                                 | –    | no     |                                                                    |
| PA-09 | c1 home breadcrumbs in the panel                                      | Later             | Same as NV-04 c2                                                | M    | no     |                                                                    |
| PA-09 | c3 check mark on a completed project, c4 "Archived" label             | Later             | Archived chips are dimmed (`TaskPanel.tsx:912`)                 | S    | no     |                                                                    |
| PA-11 | "Archived on … by …" banner with Unarchive; c8 text                   | Later             | A read-only note is shown; Unarchive in the menu and Archive     | S    | no     |                                                                    |
| PA-12 | section tabs, search, archived by whom, multi-select, Delete          | Later             | Grouped by kind, Load more                                      | M    | no     | API has `section` and `q`                                          |
| PA-13 | c3 restore with links                                                 | Already done      | API restore; the Undo toast                                     | –    | no     | `api/para.ts` (`useDeleteContainer`)                               |
| PA-13 | c1, c2 confirmation texts                                             | Later             | Deleted at once with Undo                                       | S    | no     | `pages/ContainerPage.tsx:182`                                      |
| PA-13 | c4 in-trash screen for others, c5 viewer menus not checked, c6 text   | Later             | Same as ON-05                                                   | S    | no     |                                                                    |

### Documents & co-editing

| Story | Condition (short)                                        | Class             | Why                                                                  | Size | API/DB | Notes                                                              |
| ----- | -------------------------------------------------------- | ----------------- | -------------------------------------------------------------------- | ---- | ------ | ------------------------------------------------------------------ |
| DC-01 | skeleton, opening from search and the tree               | Later             | Polish; search opens documents by URL                                | S    | no     |                                                                    |
| DC-02 | Enter into the first block; c5 Keep theirs / Use mine    | Later             | A title is short to retype                                           | S    | no     |                                                                    |
| DC-03 | Toggle, Image by URL, Link to item                       | Later             | Decided out of step 6                                                | M–L  | no     | See section 4                                                      |
| DC-05 | role in the avatar tooltip                               | Later             | Polish                                                               | S    | no     |                                                                    |
| DC-07 | leave confirmation                                       | **Before deploy** | Unsent text is lost on leave (no IndexedDB persistence)              | S    | no     | Done 2026-12-25 (B3). `collab/session.ts:344` (`unsynced`), `pages/DocumentPage.tsx:518` |
| DC-08 | "Your role changed" texts, in-trash screen on live trash | Later             | Read only / no-access screen already                                 | S    | no     |                                                                    |
| DC-09 | Move to…                                                 | Later             | Inbox and Resources Move to… move documents                          | S    | no     |                                                                    |
| DC-10 | confirmation, title in the texts                         | Later             | Undo exists                                                          | S    | no     |                                                                    |
| DC-11 | link chips, `[[`                                         | Later             | The API is ready (`/api/items/resolve`, search `limit=10`)           | L    | no     |                                                                    |

### Tasks

| Story | Condition (short)                                                | Class             | Why                                                                    | Size | API/DB | Notes                                                                       |
| ----- | ---------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------- | ---- | ------ | --------------------------------------------------------------------------- |
| TK-01 | Inbox and folders, c3, c6, c7, c8, new task on top until refetch | Later             | Inbox quick add exists (`pages/InboxPage.tsx`)                          | S    | no     |                                                                             |
| TK-02 | home breadcrumbs, Move to…, Version history, relative time       | Later             | Convenience                                                            | M    | no     |                                                                             |
| TK-03 | In-progress icon, c4 3 s stay, c6 conflict choice                | Later             | Status is one click to redo                                            | S    | no     |                                                                             |
| TK-04 | "Me" first, avatars and search, c6                               | Later             | Polish                                                                 | S    | no     |                                                                             |
| TK-05 | Today / Tomorrow / Next week, Today highlight                    | Later             | Polish                                                                 | S    | no     |                                                                             |
| TK-06 | c6 keep the typed description on a failed or conflicting save    | **Before deploy** | The draft is replaced by the server value on any failure: text lost    | S–M  | no     | Done 2026-12-25 (B4). `components/task/TaskPanel.tsx:83-92`, `:335-350` |
| TK-06 | c6 full "Keep theirs / Use mine" choice; double-click edit       | Later             | Once B4 keeps the draft, the choice is convenience                      | S    | no     |                                                                             |
| TK-07 | Filters panel (c3), c7, c8 texts                                 | Later             | Quick filters exist                                                    | M    | no     |                                                                             |
| TK-07 | slow Tasks-view db test (30 s timeout)                           | Later             | Test speed, not user facing                                            | S    | no     | `apps/api/src/tasks.db.test.ts:841`                                         |
| TK-08 | Delete/Backspace on a row, c5 text                               | Later             | Delete in the panel                                                    | S    | no     |                                                                             |
| TK-09 | Resources › Routines, c9 error                                   | Later             | Polish                                                                 | S    | no     |                                                                             |
| TK-11 | c1–c3 completion history ("History", "Not completed yet")        | Later             | `GET /api/tasks/:id/completions` exists, no UI; Undo of the last one in the toast | M | no |                                                                             |

### Events

| Story | Condition (short)                                                  | Class        | Why                                                                     | Size | API/DB | Notes                                                    |
| ----- | ------------------------------------------------------------------ | ------------ | ----------------------------------------------------------------------- | ---- | ------ | -------------------------------------------------------- |
| EV-01 | zone picker, "Event created", c5, c6 texts                         | Later        | Device zone used                                                        | S    | no     |                                                          |
| EV-02 | keep the typed description on a failed or conflicting save | **Before deploy** | Part of B4 (same pattern as the task panel) | – | no | Done 2026-12-25 (B4). `components/event/EventPanel.tsx:107-110`, `:173-176`; counted in B4 |
| EV-02 | zone note, home breadcrumbs, Move to…, Version history, conflict choice | Later   | Convenience                                                             | M    | no     |                                                          |
| EV-02 | participants                                                       | Later        | No schema column; see section 4                                         | L    | yes    |                                                          |
| EV-03 | a timed event over midnight in the next column                     | Later        | Drawn in the top band, still visible                                    | M    | no     |                                                          |
| EV-04 | zone note, zone picker                                             | Later        | All times in the device zone, correct                                   | S    | no     |                                                          |
| EV-05 | c4 messages, c5 conflict choice                                    | Later        | Done is disabled for invalid choices                                    | S    | no     |                                                          |
| EV-06 | "modified" mark                                                    | Later        | Polish                                                                  | S    | no     |                                                          |
| EV-07 | "+N more"                                                          | Later        | Day cells grow; nothing is hidden                                       | S    | no     | `pages/CalendarPage.tsx:893-933`                         |
| EV-07 | type filter, task checkboxes, project deadlines, empty text        | Later        | Deadlines are in the Agenda; the API returns them (`projects`)          | S    | no     |                                                          |
| EV-08 | project deadlines in the band                                      | Later        | Same                                                                    | S    | no     |                                                          |
| EV-08 | swipe                                                              | Mobile only  |                                                                         | –    | –      |                                                          |
| EV-09 | empty days in Month and the all-day strip                          | Later        | Week/Day and "New event" work                                           | S    | no     |                                                          |
| EV-10 | c6 text                                                            | Later        | Generic toast                                                           | S    | no     |                                                          |

### Trash

| Story | Condition (short)                                              | Class             | Why                                                                     | Size | API/DB | Notes                                                       |
| ----- | -------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------- | ---- | ------ | ----------------------------------------------------------- |
| TR-01 | section tabs, search, a folder's contents, c5                  | Later             | One list, Load more                                                     | M    | no     | API has `section` and `q`                                   |
| TR-02 | c1–c4 preview of a deleted entry                               | Later             | Restore and look; nothing lost                                          | M    | no     | `GET /api/trash/<kind>/:id` exists, unused; rows are not links (`pages/TrashPage.tsx:125-160`) |
| TR-03 | "Restore folder too", "Open" in the toast, c6 texts            | Later             | The Inbox alternative works                                             | S    | no     |                                                             |
| TR-04 | c2 restore, c3 owners only                                     | Already done      | `/spaces/deleted` from the switcher                                     | –    | no     | `pages/DeletedSpacesPage.tsx`, `components/SpaceSwitcher.tsx:123-125` |
| TR-04 | c1 list inside the switcher with "(N)", c4, c5 texts           | Later             | A menu entry opens the page; see section 4                              | S    | no     |                                                             |
| TR-04 | c6–c9 delete a space forever                                   | Later             | Purged after 30 days (B7); account deletion covers personal data        | S    | no     | API route exists                                            |
| TR-05 | c2 purge after 30 days                                         | **Before deploy** | No scheduled `purge_trash` in `docs/deploy/`                            | S    | no     | Server cron; `db/schema.sql` `purge_trash`                  |
| TR-05 | c1 highlight with ≤ 3 days left; c3, c4                        | Later             | "N days left" is shown (`pages/TrashPage.tsx:40-41`)                    | S    | no     |                                                             |
| TR-06 | N in the Empty trash question, c5 per-entry text               | Later             | Skipped entries are reported                                            | S    | no     |                                                             |

### Version history

| Story | Condition (short)                                                  | Class | Why                                                      | Size | API/DB | Notes                    |
| ----- | ------------------------------------------------------------------ | ----- | -------------------------------------------------------- | ---- | ------ | ------------------------ |
| VH-01 | other kinds, "Restored from", "(former member)", live list         | Later | Documents done; API ready for all kinds                  | M    | no     |                          |
| VH-02 | field comparison, arrow keys                                       | Later | Polish                                                   | M    | no     |                          |
| VH-03 | metadata restore                                                   | Later | Undo toasts cover recent mistakes                        | M    | no     |                          |
| VH-04 | Text / Details tabs, reason texts, "No saved versions yet"         | Later | Polish                                                   | S    | no     |                          |
| VH-05 | names in the disabled text, c4 text                                | Later | Polish                                                   | S    | no     |                          |
| VH-06 | c1–c3 link entries with Undo in project and area history           | Later | No project or area history screen yet; API ready         | M    | no     |                          |
| VH-06 | c4 version restore keeps links                                     | Already done | API (ADR-020)                                     | –    | no     |                          |

### Live updates & conflicts

| Story | Condition (short)                                  | Class | Why                                 | Size | API/DB | Notes |
| ----- | -------------------------------------------------- | ----- | ----------------------------------- | ---- | ------ | ----- |
| LU-04 | an open edit dialog of a removed object            | Later | Rare; the save gets 404 and a toast | S    | no     |       |

### Connection & errors

| Story | Condition (short)                                              | Class        | Why                                                          | Size | API/DB | Notes                                    |
| ----- | -------------------------------------------------------------- | ------------ | ------------------------------------------------------------ | ---- | ------ | ---------------------------------------- |
| CE-01 | mobile                                                         | Mobile only  |                                                              | –    | –      |                                          |
| CE-02 | field edits queue and marks                                    | Later        | Field saves fail with a toast while offline                  | M    | no     |                                          |
| CE-04 | c1–c5 texts, maintenance screen, one toast per error           | Later        | Generic error toasts; no data lost (B4 for descriptions)     | M    | no     |                                          |
| CE-05 | c1–c3 delayed indicator, "Still working…", 30 s timeout        | Later        | Polish                                                       | M    | no     |                                          |
| CE-05 | c4 no duplicate request                                        | Later        | Buttons disable while pending in most dialogs; not audited   | S    | no     |                                          |
| CE-06 | c1–c3 error boundaries, "Copy error details"                   | Later        | No boundary (`main.tsx:17`, router default page); reload works | M  | no     | Error boundary per route done 2026-12-25 (safety item; "Copy error details" open). Worth adding early |
| CE-07 | c1 "A new version is available"                                | Later        | A reload picks up the new build                              | S    | no     |                                          |
| CE-07 | c2, c3                                                         | Mobile only  |                                                              | –    | –      |                                          |

### Settings & account

| Story | Condition (short)                                            | Class             | Why                                                                         | Size | API/DB | Notes                                     |
| ----- | ------------------------------------------------------------ | ----------------- | --------------------------------------------------------------------------- | ---- | ------ | ----------------------------------------- |
| ST-01 | About, c2 load error with Retry                              | Later             | Polish                                                                      | S    | no     |                                           |
| ST-02 | "Managed by Google/GitHub", c3, c5 text                      | Later             | See section 4 for c3                                                        | S    | no     |                                           |
| ST-02 | "already sent" memory not reset when the name changes elsewhere | Later          | Rare: retyping the previous value elsewhere-changed is not sent             | S    | no     | `pages/SettingsPage.tsx:59-74`            |
| ST-05 | c2 unsaved-changes question                                  | Later             | Covered for documents by B3                                                 | S    | no     |                                           |
| ST-06 | per-space actions, c6, c7 texts                              | Later             | Blocking spaces are listed                                                  | S    | no     |                                           |
| ST-07 | c1 About screen with the version and links                   | Later             | The sign-in page links Terms and Privacy                                    | S    | no     | `pages/SignInPage.tsx`                    |
| ST-07 | c2 policy texts at `/privacy`, `/terms`                      | **Before deploy** | Placeholders                                                                | S    | no     | `pages/LegalPage.tsx`; content by owner   |
| ST-07 | c1 build number                                              | Mobile only       |                                                                             | –    | –      |                                           |

### Outside the stories

| Item                                    | Class             | Why                                                                                                           | Size | API/DB | Notes                                                    |
| --------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------- | ---- | ------ | -------------------------------------------------------- |
| Keycloak client checklist, open boxes   | **Before deploy** | Public client, standard flow only, PKCE S256, audience mapper, refresh rotation, 300 s tokens: sign-in security | S    | no     | `docs/deploy/keycloak-organizer-client.md:12-41`         |

## 3. Proposed order of the Before-deploy work

**PR 1 `fix/web-before-deploy` (web, one API change)**

1. B2 search `home`: add `home` (items `inbox | resources`, absent or null for projects, areas,
   folders) to `SearchItem` in `@organizer/shared`, set it in `apps/api/src/content/search.ts`, test in
   `apps/api/src/search.db.test.ts`; `placeOf` in `pages/SearchPage.tsx` uses it.
2. B1 Inbox "Link to…" only links (the row stays, shows the chip); "Link & file" (Shift+L, row action
   and menu) links and moves to the Resources root, one Undo toast for both.
3. B3 leave guard on the document page: `beforeunload` and a router blocker while `unsynced > 0` or a
   title save is pending.
4. B4 keep the typed description on a failed or conflicting save in the task and event panels (the field
   keeps the draft and says it was not saved; Retry saves it with the fresh `baseVersion`).
5. B8 "Decline" / "Not now" on the invite screen (to `/`, nothing sent).
6. B9 the `missing_email` screen (like `AccountDeletedScreen`) with "Sign in with another account" and
   "Sign out".

**PR 2 `docs/deploy-checklist` (no app code)**

7. B5 Keycloak: tick and verify the open boxes in `docs/deploy/keycloak-organizer-client.md`.
8. B7 a cron entry for `purge_trash('30 days')` (as the table owner) in the deploy notes
   (`docs/deploy/organizer-zettelkast.md`) and on the server.
9. B6 the Privacy policy and Terms texts in `pages/LegalPage.tsx` (or static pages); text from the project owner.

Optional Later items for PR 1: the search auto-load stop on error (NV-05, S), the not-found / in-trash
screens with "Open in trash" for projects, areas and folders (ON-05, NV-07, S) and an error boundary
(CE-06, M). Items 1–6 and these safety items (plus Cmd/Ctrl+K in text fields) were done on
2026-12-25 in `fix/web-predeploy` (see the status in section 1).

## 4. Stories whose wording should change (proposals only)

| Story       | Conflict                                                                                         | Proposed wording                                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PA-02 c2    | The decided actions add "Link & file"                                                            | "…I get the actions Move to… (a Resources folder or the Resources root), Link to… (links only), Link & file (Shift+L: links and moves to the Resources root), Archive, Delete, and Done for tasks."                                                                                |
| PA-02 c4    | Today's web "Link to…" moves; decided: it only links                                             | Keep c4 as written and add: "**Given** I choose Link & file, **when** the link is saved, **then** the item moves to the Resources root, leaves the Inbox, and I see 'Linked and filed' with 'Undo'."                                                                             |
| PA-02 c5    | The step-7 plan shows "Inbox is empty — nice" without create buttons                             | Decide one text; if the plan stays: "…then I see 'Inbox is empty — nice' and the quick add row (editors and owners)."                                                                                                                                                            |
| NV-05 c1    | The step-7 plan limits the palette to the current space                                          | "…the palette shows matches of the current space (up to 8); 'All results' opens the results page, which can search all spaces."                                                                                                                                                  |
| DC-03       | Decided for step 6: no Toggle, no images                                                         | Move Toggle and Image to "Could", note "Pasting or dropping a file shows 'Images are coming later'."                                                                                                                                                                              |
| EV-02       | Participants have no schema column                                                               | Drop participants from EV-02 (or move them to "Could" with "needs a schema change").                                                                                                                                                                                              |
| TR-04 c1    | Deleted spaces are a page opened from the switcher                                               | "…I see 'Deleted spaces' at the bottom of the switcher; it opens a page listing the spaces with 'Deleted forever in N days' and 'Restore'."                                                                                                                                       |
| ST-02 c3    | An empty name clears the custom name (the sign-in name is shown) instead of being refused        | "**Given** I clear the display name, **when** it saves, **then** my sign-in name is shown again."                                                                                                                                                                                |
