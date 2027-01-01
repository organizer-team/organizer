# Decisions (ADR log): stack and architecture

Stack and application architecture decisions. They continue the numbering of the database log in
[`../database/decisions.md`](../database/decisions.md) (ADR-001 to ADR-005). The overview is in
[`README.md`](README.md). ADR-006 to ADR-015 were accepted on 2026-11-27, the date the proposal was settled
step by step. ADR-016 to ADR-018 are in the database log; ADR-019 onwards (accepted 2026-12-12) design the
backend changes for the user stories and are detailed in [`para-model.md`](para-model.md).
Items marked "guess" are points not checked against code or measurements; they are collected in "Open items" at
the end.

## ADR-006: TypeScript and Fastify

- Status: Accepted
- Date: 2026-11-27

Context: the old MERN code is gone, so nothing needs to stay compatible. The API needs validation, typed
handlers and fast tests.

Decision: TypeScript in every app, with one `packages/shared` holding Zod schemas for requests, responses and
the 409 conflict body. Fastify 5 with Zod gives validation, typed handlers, generated OpenAPI and fast HTTP
tests (`inject()`).

Consequences:

- A build step and a plugin model to learn. Switching cost is zero because the API is rebuilt from scratch.
- Both frameworks run on one thread per process and scale the same way: several copies of a stateless API
  behind the proxy. Fastify handles roughly twice the requests per second in simple benchmarks (approximate),
  but most of each request is database time, so the framework is not the bottleneck.
- With several API copies, each keeps its own LISTEN connection and SSE streams, and a connection pooler
  (PgBouncer in transaction mode, compatible with `set_config(..., true)`) becomes useful (guess, to verify).
  One copy is enough for the first version.

Rejected alternatives:

- Express 5: more familiar, but validation, typing and OpenAPI are add-ons.
- Hono: small, but its edge-runtime advantage does not matter because the database needs a long-lived Node
  process.

## ADR-007: Mobile app with Expo (React Native)

- Status: Accepted
- Date: 2026-11-27

Context: the mobile app is part of the first version, it should feel native, and one developer builds it.

Decision: Expo (React Native) in TypeScript, so types, request schemas and conflict rules are shared with the
server and the web client. Builds and store submission go through EAS Build.

Consequences:

- The block editor (BlockNote, like TipTap) runs only in a browser, so on the phone it runs inside a WebView and
  feels less native than the task and calendar screens. Accepted for the first version.
- Needs developer accounts: Apple (about 99 USD a year) and Google Play (about 25 USD once), prices
  approximate. TestFlight and Android internal testing are enough to start.

Rejected alternatives:

- Flutter: Dart, nothing shared with the rest, and the editor is still in a WebView.
- Native Swift and Kotlin: two apps, unrealistic for one person.
- Kotlin Multiplatform: fewer libraries, and the web is still separate.
- Capacitor around the web client: one UI, but less native feel.
- PWA only: no store listing, and iOS limits.

## ADR-008: Data access with Kysely over plain SQL

- Status: Accepted
- Date: 2026-11-27

Context: the schema, with its triggers and policies, is hand-written SQL, and the database stays the single
source of truth (ADR-002, ADR-003). The team is comfortable with SQL.

Decision: Kysely (typed SQL query builder) on `pg`, with types generated from the live database by
`kysely-codegen`. Every request runs in a transaction that starts with `set local role organizer_app` and
`select set_config('app.user_id', $1, true)`, so RLS sees the user. SQL functions (`accept_invite`,
`restore_revision`, `create_document_checkpoint`) are called directly. Migrations are numbered plain `.sql`
files (dbmate or node-pg-migrate, guess); `schema.sql` becomes migration 0001, later changes are additive.

Consequences:

- SQL-shaped code, and codegen runs after each migration.
- The mobile app and the web client never reach the database; the types they share come from `packages/shared`,
  not from the database.

Rejected alternatives:

- Drizzle: wants to own migrations, while our schema with triggers and policies is hand-written SQL.
- Prisma: fits worst; per-transaction `set_config`, triggers and RLS live outside its schema file.
- Plain `pg`: no type checking of column names.

## ADR-009: Authentication with the shared Keycloak

- Status: Accepted
- Date: 2026-11-27

Context: other apps already use a Keycloak 26 at auth.zettelkast.com, with registration, Google and GitHub
sign-in, password reset and themed pages.

Decision: a new client `organizer` in realm `myapps` of that Keycloak. The web client and the Expo app both use
the authorization code flow with PKCE (Expo via `expo-auth-session`, tokens in SecureStore) and send the access
token in the `Authorization` header. The API checks the signature with `jose` against the realm's public keys,
finds the user by the `sub` claim (creating the row and the personal space on first sign-in; that insert runs as the `organizer_auth` role, since `organizer_app` cannot insert users), and sets
`app.user_id`. Hocuspocus receives the same token in the connection handshake. Invites match on the `email`
claim.

Consequences:

- On the web the token lives in page memory, slightly weaker than an httpOnly cookie. Accepted: lower stakes
  than a finance app.
- Revoking access takes effect when the token expires, usually minutes (guess).
- Login depends on the one Keycloak host.
- Schema change (additive migration): a unique `keycloak_sub` column on `users` and a nullable `password_hash`.
  Note (2026-12-10): done by editing the initial schema `docs/database/schema.sql` in place (no production data yet):
  `password_hash` was dropped entirely and `keycloak_sub` is `not null unique`.
- Guest mode is not needed because anyone can register; see ADR-015.
- Note (2026-12-12): deleting an Organizer account also deletes the user in realm `myapps`: the user
  confirms it on Keycloak's own "Delete account" page (`kc_action=delete_account`, ADR-025); the API holds no
  admin secret. This ends the user's sign-in to every app on the realm. The realm enables the "Delete Account"
  required action and the `account` role `delete-account`, so users of every app on it can delete their account.
- Note (2026-12-24): Keycloak moved from its previous host to auth.zettelkast.com (issuer
  `https://auth.zettelkast.com/realms/myapps`). The old host only redirects (307), is retired in mid-2027 and
  must not be used.

Rejected alternatives:

- BFF (the server keeps the tokens and gives the browser a cookie): safer against script
  injection, but two ways into the API.
- Own sessions with argon2id: about 300 lines of security code we would own (guess).
- Better Auth, Clerk or Auth0: a second user store.

## ADR-010: Hocuspocus as a separate co-editing process

- Status: Accepted
- Date: 2026-11-27

Context: documents are co-edited with BlockNote and Yjs. Hocuspocus is proven in `editor-prototype/`.

Decision: Hocuspocus 4 in its own app, `apps/collab`, sharing `packages/db` with the API.

- `onAuthenticate` checks the token and `has_role(space_id, 'viewer')`, and makes the connection read-only for
  viewers.
- `onLoadDocument` reads `documents.ydoc`.
- `onStoreDocument` writes `ydoc`, `content` and `plain_text` (autosave, no version).
- A timer, the "all left" event and a "Save version" button call `create_document_checkpoint` with that
  session's editors as authors.
- Restore: the API restores a document revision with `restore_revision` and sends `NOTIFY doc_restored`;
  Hocuspocus reloads the state and pushes it to open editors.

Note (2026-12-11): built as decided in ADR-018 (`docs/database/decisions.md`): a dedicated role
`organizer_collab` with `collab_*` functions replaces `has_role` and `create_document_checkpoint`, and content
restore is a stateless message to Hocuspocus (the API restores document metadata only).

Consequences:

- One more process to deploy and watch.
- Guesses to verify first: `@blocknote/server-util` turns Yjs state into blocks in Node without a browser, and
  several Hocuspocus copies would need Redis (not needed at first).

Rejected alternatives:

- Inside the API process: one service fewer, but an API restart drops every editing session. Fine below roughly
  a hundred concurrent editors (guess).
- Hosted Liveblocks or Tiptap Cloud: document text leaves our PostgreSQL and RLS, and cost grows with use.
- y-sweet: documents in S3-style storage, apart from the revisions.

## ADR-011: Live updates through NOTIFY and Server-Sent Events

- Status: Accepted
- Date: 2026-11-27

Context: other clients in a space must see changes to tasks, events and areas. Supersedes the delivery guess in
ADR-005 (WebSocket) with SSE.

Decision: a trigger sends `pg_notify('space_changes', json)` with only the space id, entity type, id and version,
never content. The API holds one LISTEN connection and forwards the notice to the open Server-Sent Events
streams of that space. The client refetches the changed record through the API, so all data still passes RLS.

Consequences:

- SSE is one-way, needs reconnect handling and costs one extra request per change.
- React Native has no SSE built in, so the Expo app needs a small library. A suspended app closes its stream,
  which push notifications would cover later (a separate decision).
- Needs an additive migration for the notify trigger.

Note (2026-12-10): done by editing the initial schema `docs/database/schema.sql` in place (no production data yet).
The channel is `organizer_changes` (not `space_changes`) and the payload is `{space_id, entity, id, op, version}`
(trigger `t9_notify`, function `notify_change`).

Note (2026-12-11): the payload is now `{type, id, spaceId, version}`, members and invites notify too, and
the API delivers it over SSE; see ADR-017 in `docs/database/decisions.md`.

Rejected alternatives:

- A WebSocket channel from the API: two-way traffic is not needed, writes go over REST.
- Polling every few seconds: simplest and usable as a fallback, but delayed and wasteful.
- Hocuspocus: made for Yjs documents, not plain records.

## ADR-012: Two clients, React + Vite web and Expo mobile

- Status: Accepted
- Date: 2026-11-27

Context: the project owner's choice: two clients, not one universal app.

Decision: the web client is a React 19 + Vite app with TanStack Router and Query; the Expo app uses the same
data layer ideas. They share `packages/shared` (types, Zod schemas, API client, query hooks, the `baseVersion`
conflict rules) and one editor package: a small web page with BlockNote and the Hocuspocus provider that the web
client embeds directly and the Expo app loads in a WebView, passing it the token. Edits to tasks send
`baseVersion`; a 409 with the conflicting fields opens a small merge dialog. Offline is not in scope now.

Consequences:

- The task, calendar and list screens are written twice. Plan roughly double the screen work compared with one
  app (rough estimate).
- In exchange the web client has no wrapper limits and the editor needs no special handling there.

Rejected alternatives:

- One universal Expo app (Expo Router) building for iOS, Android and the web, with the editor as an Expo DOM
  component (the earlier recommendation). Less code and no duplicate screens; the web is slightly less polished
  because it runs through react-native-web (guess, to verify with BlockNote).

## ADR-013: Interface kits

- Status: Accepted
- Date: 2026-11-27

Context: two clients (ADR-012) need a consistent look.

Decision: the web client uses Tailwind + shadcn/ui (BlockNote has a shadcn theme, `@blocknote/shadcn`); the Expo
app uses NativeWind (Tailwind classes for React Native). Both read the same design tokens (colors, spacing,
fonts) from `packages/shared`.

Consequences:

- shadcn/ui and NativeWind are separate libraries, so the components are written twice; only the look is
  shared.

Rejected alternatives:

- Mantine on the web: richer out of the box, heavier to restyle; used by the prototype.
- Tamagui in the app: fast but harder to learn.
- React Native Paper in the app: looks like Material and gives less design freedom.

## ADR-014: Hosting on the existing Hetzner host

- Status: Accepted
- Date: 2026-11-27

Context: one host already runs Keycloak and another app.

Decision: a separate stack next to the other app: its own PostgreSQL 16 container (not shared with Keycloak or
the other app, on its own network), `organizer-api`, `organizer-collab` and `organizer-web` (nginx with the
built web client). The host's Caddy routes a new subdomain over the shared edge network: `/api` to the API,
`/collab` to Hocuspocus (WebSocket), the rest to the web container. A nightly `pg_dump` runs with a
weekly restore test, and a simple deploy script handles CI check, backup, start and health check. Mobile builds go through EAS Build.

Consequences:

- One machine carries Keycloak, the other app and organizer, so one outage hits all three.
- The disk is the tighter limit: plan old-image cleanup and backup retention.
- Serverless platforms do not fit, because the API and Hocuspocus need long-lived WebSocket, SSE and LISTEN
  connections.

Rejected alternatives:

- A separate server, or Fly.io or Render with Neon for PostgreSQL: better isolation, more cost and more places
  to operate.

## ADR-015: Drop guest mode

- Status: Accepted
- Date: 2026-11-27

Context: registration through Keycloak is open (ADR-009), so anyone can register.

Decision: guest mode is not needed. `is_guest`, guest expiry and `delete_expired_guests` are to be removed by a
future additive migration. Not done yet.

Note (2026-12-10): guest mode was removed by editing the initial schema docs/database/schema.sql in place (no
production data yet), not by an additive migration.

Consequences:

- Changes ADR-002's guest bullets (guests): the rule that guests cannot invite or be invited no longer applies
  once the guest concept is gone.
- Migration 0001 (today's `schema.sql`) stays as it is; the removal is a new additive migration.
  Note (2026-12-10): superseded by the note above: the removal was made in `schema.sql` in place.

Rejected alternatives:

- Keeping guest mode: not needed, since registration is open.

## ADR-019: PARA data model: spaces, Inbox, projects, areas, folders, item homes

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: decision 21 of [`../user-stories.md`](../user-stories.md) replaces the generic nested areas with
PARA sections (PA-01 to PA-13, D23, D25). Today a space is a row of `areas` without a parent and every item
has an `area_id`. Design: [`para-model.md`](para-model.md) sections a, b, j.

Decision:

- Spaces move to their own table `spaces` (membership, personal flag, space trash). `areas` becomes the flat
  PARA area (title, description, list position). New tables `projects` (title, description, date-only
  deadline, status active/completed) and `folders` (Resources only, nested by `parent_id`, at most 20
  levels, no cycles).
- Inbox is virtual: an item with `home = 'inbox'`; one per space by construction, never renamed or deleted;
  ordered by arrival (`home_changed_at`), newest first.
- Every document, task and event has exactly one home: `home` (`inbox` | `resources`) and `folder_id` (null
  = the Resources root). `area_id`, `parent_document_id`, `parent_task_id` and the unused `links jsonb` go.
- Items created without a place go to Inbox; created inside a project or area, to the Resources root, linked
  at once.
- Superseded 2026-12-28 (in part) by ADR-029 and ADR-030: homes are now `inbox`, `resources` (documents
  only), `tasks` and `calendar`; tasks and events have no `folder_id`; the kind lives in the registry
  `entities` and can change; a typed create without a place: ADR-037. The two bullets above
  stay as the record of the 2026-12-12 decision.
- Titles are trimmed and 1–200 code points (documents 0–200) also in the database; descriptions are plain
  text up to 10 000.
- RLS stays per space role: select viewer, insert and update editor; hard deletes only through security
  definer functions (ADR-024). Composite FKs with `space_id` make cross-space references impossible.

Consequences:

- `db/schema.sql` is rewritten in place (no production data); most of `db/tests.sql`, the API content routes
  and the collab access check change (para-model.md j).
- The nested-area triggers and `area_is_live` disappear; `folder_state` / `item_is_active` replace them.
- The choices the stories left open (spaces table, virtual Inbox, dropped columns, description length,
  folder links, Completed order, no owner hard-delete policy, nesting limit 20) were decided on 2026-12-12.

Rejected alternatives: keeping spaces as top-level rows of `areas` (two meanings of one table, parent tests
in every policy); an Inbox row per space (needs protection triggers for nothing); one shared `items` table
for the three item kinds (a large refactor of working code without a story needing it).

## ADR-020: Links and positions

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: projects and areas hold no items, only many-to-many links (D21); folders hold links to other items
in Resources (PA-08 c6); order is manual in folders, the Resources root, each project and area, and the
Projects and Areas lists (D26); link changes must be listed and undoable (D32, VH-06). Design:
[`para-model.md`](para-model.md) sections b.4, b.5, g, i.2.

Decision:

- `project_areas`: one row per project↔area link with two positions, `project_position` (the project's
  "Areas" order) and `area_position` (the area's "Projects" order). Stored once, ordered from both sides.
- `item_links`: one table for project, area and folder links to documents, tasks and events, with exactly
  one owner column and one target column (real composite FKs, cascade on delete), and `position` in the
  owner's order.
- Superseded 2026-12-28 (in part) by ADR-029 and ADR-034: the target becomes one column `item_id` (FK to
  the registry `entities`; uuids are no longer assumed unique across the item tables), and folders link
  only documents.
- Fractional keys (`is_valid_position`, collate "C") on projects, areas, folders, items and links.
  Reordering and moves do not use `baseVersion`; the last write wins.
- Links are not versioned with their ends (decided 2026-12-12, decision 40 in the user stories). Adds and
  removes are logged in `link_log` (security definer trigger); history of a project or area merges revisions and log entries; each entry can be undone, and the
  undo is logged too. Restoring a version never changes links.
- Live updates: `link.created`, `link.deleted`, `link.updated` with the link id and `version` null.

Consequences:

- Adding and removing different links never conflict (PA-07 c5).
- Every list query must join only active ends (links are kept while an end is archived or trashed).
- Amends ADR-003 (note of 2026-12-12 there): a link change is not a "full snapshot" revision; the log row
  is its record, and version restore never touches links. CLAUDE.md (Domain rules) states this exception;
  it replaces the PA-07 note "versioned with the project/area".

Rejected alternatives: a polymorphic `(type, id)` target without FKs (no cascade, no same-space check);
links inside the project or area snapshot, with `restore_revision` skipping them (possible and D32-safe,
but every tick in the link picker would bump the version of the project, the area and the item, and undo per
link entry would need diffing snapshots); a separate table per owner kind (three copies of the same rules).

## ADR-021: Archive

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: decision 22 and PA-11, PA-12: projects, areas, folders and items can be archived without expiry,
are read only while archived, and archiving a project or area asks what to do with linked items no other
active project or area uses. Design: [`para-model.md`](para-model.md) section c, i.3.

Decision:

- `archived_at` and `archived_by` (set by trigger) on the six content tables. Archiving a folder marks only
  the folder; its contents are archived with it through the folder chain, like the trash.
- Read only is enforced in the database: on an effectively archived row (own `archived_at` or an archived
  folder chain) a before-update trigger refuses every metadata change with 409 `archived`; only unarchive
  and trash are allowed. New links to archived ends are
  refused; collab gives at most viewer access to an archived document. Exemptions: `home`, `folder_id`,
  `position` (and a folder's `parent_id`) may change in the update that clears `archived_at` or
  `deleted_at`, and inside `delete_forever`, `empty_trash`, `purge_trash` through `app.system_move`
  (honoured only for the table owner; the trigger runs with invoker rights).
- `archive_preview` returns the counts of unique and shared linked items; `archive_container` applies
  keep / archive / move to Inbox and archives the project or area in one transaction with a `baseVersion`
  check.
- Unarchive returns an item to its home, or to Inbox when the home folder is archived, trashed or gone.
- Live ops `archived` and `unarchived`.

Consequences:

- Every working view must exclude archived rows and rows under an archived folder.
- Search includes archived rows with a label; the purge never deletes archived rows that are not effectively trashed
  (own `deleted_at` or under a trashed folder).

Rejected alternatives: read only enforced only in the API (the database is the enforcement point, ADR-002);
cascading `archived_at` onto every row under a folder (unarchive would need to know which rows came with
it).

## ADR-022: Routines (repeating tasks)

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: decision 21 (routines) and TK-09 to TK-11: a task with a repeat rule stays one task; on Done the
completion is logged and the task gets its next due date; modes by schedule, from completion, ask; undo of a
completion; due dates are dates only (D20). Design: [`para-model.md`](para-model.md) section e.

Decision:

- Tasks get `due_date date` (replaces `due_at`), `repeat_rule` (the event RRULE subset on dates),
  `repeat_start`, `repeat_mode`, `repeat_count`; statuses are todo, in progress, done.
- `task_completions` logs each completion with the state before it and the task version it produced.
- `POST /api/tasks/:id/complete` is atomic (`complete_task`): the API computes the next date with the same
  rule code as events; the client sends its local date. At the rule's end the task stays done and stops
  repeating.
- Undo is allowed for the latest completion while the task is unchanged since; it writes a new task version
  and removes the log row.
- PATCH `status: done` on a routine is refused (422 `use_complete`).

Consequences:

- Each completion and undo is a normal task revision, so `baseVersion` conflicts work unchanged.
- Version restore restores the rule fields, never completion rows.

Rejected alternatives: one new task per occurrence (the stories want one current task with a history);
computing the next date in SQL (the rule code already exists in TypeScript for events).

## ADR-023: Recurring events and time zones

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: decisions 6 and 7, EV-04 to EV-07: events repeat (daily, weekly on weekdays, monthly, yearly, every
N, end never / on date / after N), can be edited for one occurrence, this and following, or all; times keep
the wall clock of the event's zone; all-day events are plain dates; the calendar shows a date range (D28).
Design: [`para-model.md`](para-model.md) section f, i.5.

Decision:

- Timed events store `start_local`, `end_local` and an IANA `timezone`; all-day events store `start_date`,
  `end_date`. `start_at`, `end_at` (instants of the first occurrence) and `recurrence_end_at` are derived
  for indexing, computed by the API with the expansion's zone code (not by a trigger with `at time zone`).
- `rrule` holds an RRULE subset (FREQ, INTERVAL, BYDAY, BYMONTHDAY, UNTIL or COUNT), checked by the API and
  by a grammar CHECK.
- "Only this event": `exceptions jsonb` keyed by the original local start (cancelled or overridden fields),
  merged per key. "This and following": the series ends with UNTIL and a new event starts at the occurrence,
  with the same home and links.
- Expansion for a date range in the API (`rrule` and `luxon`), at most 1000 occurrences per series
  and 5000 per request; a nonexistent local time moves forward by the DST gap, an ambiguous one takes the
  earlier instant.
- `GET /api/spaces/:id/calendar` returns occurrences, tasks by due date and project deadlines.

Consequences:

- Exceptions share the event's version, revisions and restore.
- Two third-party libraries in the API bundle; DST behaviour is pinned by tests.

Rejected alternatives: storing instants only (a zone change or DST would move the wall-clock time); an
exceptions table (separate versioning and conflict rules); expanding in SQL (no RRULE support in
PostgreSQL 16 without an extension).

## ADR-024: Trash with links, delete forever and empty trash

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: decisions 27, 30, 31, 39 and TR-01 to TR-06: trashing keeps links; restore brings them back; owners
delete forever or empty the trash at once, and the history goes with the item; owners can delete a trashed
space forever from Deleted spaces; the 30-day purge stays; viewers see the trash read only. Design: [`para-model.md`](para-model.md) section d, i.4.

Decision:

- Links are never removed by trashing; list queries hide links whose end is not active.
- Restoring an item whose folder is trashed answers 409 `parent_trashed` with the folder, or restores into
  Inbox with `{ toInbox: true }`.
- `delete_forever` and `empty_trash` (security definer, owner only) lock and re-check each entry (409
  `not_in_trash` if restored meanwhile), move separately trashed items out of a deleted folder to Inbox,
  delete the rows (links and completions cascade) and their revisions and link log rows.
  `purge_trash` uses the same removal after 30 days.
- The owner hard-delete RLS policy on content tables goes; only these functions delete.
- `list_trash` is readable by viewers, by section, with `purgeAt`; trashed entries can be previewed.
- `delete_space_forever(p_space, p_confirm_name)` (security definer; `POST /api/spaces/:id/delete-forever`
  `{ confirmName }` → 204): owner only (403), the space must be in the trash (409 `not_in_trash`), the name
  must match exactly (422 `name_mismatch`), a personal space is refused (422 `personal_space`). It removes
  the space, its content, revisions, link log, invites and memberships at once, with the purge's removal, and
  sends `space.deleted` (members get `access_revoked`).

Consequences:

- Revisions are no longer kept forever for permanently deleted items (amends ADR-016 for decision 31).
- A purged item cannot be told apart from a never-existing id except through `resolve_items`.

Rejected alternatives: deleting links on trash (restore could not bring them back, D27); allowing editors to
delete forever (D30); only the 30-day purge for spaces (owners asked for a manual delete, decision 39);
reusing `DELETE /api/spaces/:id` (it is the soft delete).

## ADR-025: Account deletion with anonymisation, display name and preferences

- Status: Accepted (2026-12-12); implemented (2026-12-16)
- Date: 2026-12-12

Context: decisions 5, 10, 29, 37, 38 and ST-02 to ST-06: an editable display name, theme and first day of week
per account, and account deletion that keeps content in shared spaces with "Deleted user", trashes the
personal space and is blocked while the user is the only owner of a shared space. Today the name is
overwritten from the token on every sign-in, account deletion is a hard delete, and leaving a space clears
assignees. Design: [`para-model.md`](para-model.md) sections i.8, i.9.

Decision:

- `users.idp_name` holds the token name; `users.display_name` (nullable, 1–100) the name set in Organizer;
  the shown name is the first non-null. Preferences in `users.settings` (`theme`, `weekStart`).
- `delete_account()` in one transaction: refuse while sole owner of a live shared space (409 `sole_owner`);
  delete solely owned shared spaces already in the trash; leave all shared spaces; trash the personal space;
  keep the user row as an anonymised tombstone (no sub, email, names, avatar). A new account is created
  only after the Keycloak user is gone; signing up again then gives a new `sub`.
- The Keycloak user is deleted too (decision 38), by the user, without any admin secret in the API. In the
  same transaction `delete_account` inserts the `keycloak_sub` into `deleted_accounts (keycloak_sub text
  primary key, deleted_on date)` (sub and date only; RLS on, no policies, no `organizer_app` access). After
  the 204 the client drops only its own tokens (no RP-initiated logout) and starts an auth request with
  `kc_action=delete_account` (Keycloak 26 "Delete Account" required action). On success Keycloak deletes the
  user and shows its own "account deleted" page, with no redirect (accepted; no custom theme on the shared
  realm). On cancel or error it redirects to the Organizer kc_action return page with
  `kc_action_status=cancelled|error`, which shows "Your sign-in account was not deleted" and never claims
  success. A dismissed mobile sheet gives no outcome; the app goes to sign-in. This is Keycloak 26's
  documented and source behaviour, to confirm on the real realm before release.
- `resolveUser` (as `organizer_auth`) calls `account_deleted(p_sub) returns boolean` (security definer,
  executable by `organizer_auth` only) only when the select by `sub` misses; for a tombstoned `sub` it
  answers 403 `account_deleted` and creates nothing. The sign-in screen then offers "Delete sign-in
  account" (the `kc_action` again).
- An after-insert trigger on `users` (security definer function, since `organizer_auth` has no grants on
  `deleted_accounts`) raises `account_deleted` (SQLSTATE 42501) when `deleted_accounts`
  holds `new.keycloak_sub`. It runs after the unique-index wait with a fresh snapshot, and `keycloak_sub` is
  nulled in the same transaction as the tombstone insert, so a sign-in racing the deletion cannot create
  an orphaned account.
- Tombstones are kept forever: Keycloak never reuses a `sub`, and a still-valid access token of the deleted
  account stays refused. The privacy texts must say the `sub` is kept forever.
- `tasks.assignee_id` references `users`; `space_former_members` keeps former members' names readable, so
  "(former member)" and "Deleted user" can be shown.

Consequences:

- `users.keycloak_sub` and `users.email` become nullable for tombstones; `resolveUser` and the
  `users_select` policy change.
- The personal-space guard allows trashing only inside `delete_account`.
- The realm `myapps` is shared (ADR-009): deleting an account removes the user's sign-in to every app on it.
  ST-06 warns about this on screen.
- If the user cancels Keycloak's page, the Organizer data is gone but the Keycloak account remains; sign-in
  answers 403 `account_deleted` and offers to finish the deletion (accepted).
- Realm `myapps` must enable the "Delete Account" required action and give users the `account` role
  `delete-account` (default roles); users of every app on the shared realm can then delete their Keycloak
  account from the account console (accepted). Deploy item: that realm setting and the kc_action return
  page redirect URI on the `organizer` client.

Rejected alternatives: hard delete of the user (breaks authorship and assignees, against D37); keeping the
Keycloak user (the user asked for the sign-in to go too, decision 38); calling Keycloak inside the database
transaction (a slow or failed call would hold or undo the Organizer deletion); a service account with the
Keycloak admin API (rejected 2026-12-12: a powerful secret in the API).

Note (2026-12-17, decided): invite emails and the avatar.

- Invite emails: `delete_account` sets `space_invites.email` to null on every invite the user accepted
  (`accepted_by` the user), so no address of the deleted person stays; the row stays as history ("used",
  acceptor "Deleted user"). Pending invites other people sent to that email are not touched: a later
  sign-up with the same email can still accept them. `email` is nullable only for accepted invites (CHECK
  `space_invites_email_present`). The spaces of those invites are locked (`for key share`) in the
  deletion's id-ordered lock pass, so the lock order stays space before invite.
- Avatar: `users.avatar_url` comes from the token's `picture` claim on every sign-in, like `idp_name`
  (`organizer_auth` may write it). Only an absolute `https://` URL of at most 2048 printable ASCII characters is kept
  (no user or password); anything else, or no claim, stores null. The tombstone keeps it
  null (`users_tombstone_anonymous`). The Me response, members, former members and the Tasks view's
  assignee return it as `avatarUrl`.
- An email mismatch on `DELETE /api/me` is 400 `email_mismatch`. A space insert racing its creator's
  deletion is refused by `t8_owner` (it re-reads the creator `for key share`: 42501 `account_deleted`,
  403), and a second concurrent `delete_account` gets 42501 `account_deleted` (403).

Note (2026-12-17, decided): expired and revoked invites sent to a deleted user's email keep that
address. `delete_account` clears `email` only on the invites the user accepted; an expired or revoked
invite was never accepted, so it stays as the owner sent it (like a pending one). No code change.

## Open items (guesses to verify before building)

- `@blocknote/server-util` converts Yjs state to blocks in Node without a browser.
- BlockNote with the Hocuspocus provider works inside an Expo WebView (keyboard, selection, token handoff).
- Expo has a workable SSE library for the live-update stream.
- The host disk has room for another PostgreSQL, images and backups; plan cleanup and
  retention.
- PgBouncer in transaction mode is compatible with `set_config(..., true)` (ADR-006).
- dbmate or node-pg-migrate for migrations (ADR-008).
- Own sessions would cost about 300 lines of security code (ADR-009).
- Token expiry is usually minutes, so revoking access takes that long (ADR-009).
- In-process Hocuspocus is fine below roughly a hundred concurrent editors (ADR-010).
- Several Hocuspocus copies would need Redis (ADR-010).
- A universal Expo app would run BlockNote less polished through react-native-web (ADR-012).
- Jest with React Native Testing Library for Expo component tests (README, Testing).
- Fastify handles roughly twice the requests per second of Express in simple benchmarks (approximate, ADR-006).

Follow-up work (additive migrations needed):

- `users.keycloak_sub` unique, and a nullable `password_hash` (ADR-009). Note (2026-12-10): done by editing the initial schema `docs/database/schema.sql` in place; `keycloak_sub` is `not null unique` and `password_hash` was dropped entirely.
- A trigger that sends `pg_notify('space_changes', ...)` (ADR-011). Note (2026-12-10): done by editing the initial schema `docs/database/schema.sql` in place; the channel is `organizer_changes` with payload `{space_id, entity, id, op, version}`. Note (2026-12-11): payload now `{type, id, spaceId, version}`, see ADR-017 in `docs/database/decisions.md`.
- Removal of guest mode: `is_guest`, guest expiry and `delete_expired_guests` and every guest check that depends on them, such as `user_is_guest()`, the guest checks in the invite functions, the guest check constraint and `users_guest_expiry_idx` (ADR-015). Note (2026-12-10): done by editing the initial schema `docs/database/schema.sql` in place (no production data yet), not by an additive migration.

## ADR-026: Search: trigram substring search under RLS

- Status: Accepted (2026-12-16); implemented (2026-12-16)
- Date: 2026-12-16

Context: global search (para-model i.6, NV-05) is a literal, case-insensitive substring of the titles of
the six kinds and of document text, in any language, from 2 characters, across every space of the user;
trash excluded, archive included. ADR-018 had a generated `documents.search` column
(`to_tsvector('russian', …)`): one language, words only, no substrings. Step 9 replaced it with `pg_trgm`
GIN indexes and `ILIKE '%q%' ESCAPE '\'`, but the route ran as `organizer_app` under RLS, and the planner
must apply a policy before any qual that is not leakproof. `texticlike` (`ILIKE`) is not leakproof, so the
trigram indexes were never used: every search read every row of the user's spaces and sorted all hits,
about 1.1 s for 6 000 documents (82 MB of text) where about 200 ms is the target.

Decision:

- Replaces the `documents.search` (`tsvector 'russian'`) part of ADR-018. Search is `pg_trgm` with GIN
  trigram indexes on `title` (projects, areas, folders, documents, tasks, events) and `documents.plain_text`,
  queried with `ILIKE` (the API escapes `\`, `%`, `_`).
- Candidates: `search_candidates(p_pattern, p_pass, p_limit, p_boost_space, p_after_rank, p_after_at,
  p_after_id, p_after_type)` → `(type, id, updated_at, rank)`, security definer (owned by the table owner,
  so RLS does not apply inside it), `EXECUTE` for `organizer_app` only.
- Safety argument: the function bypasses RLS, so it must only answer what RLS would allow and nothing more.
  - The spaces come only from `app.user_id` (set by `withUserTx`) joined to `space_members` and live
    `spaces`; no argument names a space or a user (`p_boost_space` only orders spaces the caller is
    already a member of). No or an unknown `app.user_id`: no rows. Trashed spaces are excluded.
  - Visibility as the route: rows not trashed, not under a trashed folder (the chain computed once per
    call); archived rows included.
  - It returns ids, the kind, `updated_at` and the rank, never a title or text. The page itself is read
    by id under RLS, so titles, `homePath`, snippet and `archived` always pass the policies; an id RLS
    hides then is dropped.
  - `search_path = pg_catalog, public, pg_temp`, every table and function name qualified, so temp tables,
    temp functions or the caller's `search_path` change nothing; `organizer_app` cannot create objects in
    `public`. The pattern is a bound parameter (`EXECUTE … USING`), never spliced into SQL.
  - Input is validated (pass `title` | `text`, limit 1–101, a non-empty pattern, a cursor that is all set
    or all null): 22023.
  - What it reveals beyond a plain RLS query: nothing (a member could read the same rows).
  - The function is volatile, so each statement in it takes a new snapshot: candidates can include ids
    of a space the caller left or a folder trashed during the call. The route's re-read of the page
    by id under RLS is what makes this safe and must not be removed.
  - `app.search_form` (`per_space` | `all`, for the tests) forces one of the two plan forms; it never
    changes which spaces or rows qualify.
- Two passes keep the order: `title` (the six kinds) then `text` (documents whose text matches and title
  does not); in each the `spaceId` space first (rank 0), then `updated_at desc, id` (`type` breaks a tie of
  ids across tables). The cursor records the pass, the last candidate and the boost space (`[pass, rank,
  updatedAt, id, type | null, spaceId | null]`); a cursor used with another `spaceId` is 400.
- Early stop: for each kind the function plans two forms with the actual pattern (`EXPLAIN` through
  `EXECUTE … USING`) and runs the one with the lower estimated cost:
  - per space, a `LIMIT` over the btree `(space_id, updated_at desc, id)` (`<table>_search_idx`)
    filtered by the pattern, so a common pattern stops after `limit + 1` rows without a full count or
    sort;
  - one query over `space_id = any(<the caller's spaces>)`: one trigram bitmap scan and a top-N sort,
    for a rare pattern (the per-space form would repeat the GIN scan once per space).

  The kinds' results (at most kinds × limit rows) are merged with one small sort. Running `EXPLAIN`
  makes the function `volatile`; it writes nothing.
- Measured (step 9 data: 6 000 documents, 11 100 other titles, the user sees 4 000 documents; as
  `organizer_app`, whole route, limits 10 / 100), in ms:

  | Query | 2 spaces | 20 spaces |
  |---|---|---|
  | `ab` | 19 / 81 | 38 / 136 |
  | `dat` | 15 / 67 | 28 / 119 |
  | `Kangaroo-1` | 33 / 89 | 50 / 106 |
  | `xyzzy` (no hits) | 9 / 8 | 9 / 9 |
  | `ab`, page 2 | 17 / 80 | 42 / 132 |
  | `qz` (no hits, 2 characters) | 544 / 523 | 789 / 782 |

Consequences:

- The cost grows with the number of the caller's spaces: the per-space form runs one index scan per
  space and kind, and the folder chain is computed over all of them (2 → 20 spaces: `ab` limit 100 from
  81 to 136 ms). Rare patterns do not depend on it (one bitmap scan per kind).
- A 2-character pattern has no trigram, so the GIN index cannot help it: a rare or absent 2-character
  string reads the text of every document of the user (0.5–0.8 s on the step 9 data, growing with the
  account).
- Each call runs `EXPLAIN` twice per kind plus the final plan: 12 + 1 in the title pass, 2 + 1 in the
  text pass (not measured on its own).
- Six more btree indexes to maintain on writes.
- A search makes two to three round trips (title candidates, text candidates if the page is not full,
  the page read).
- The function is security-critical code: changes to it need a strict review and the `tests.sql` checks.

Rejected alternatives: a `tsvector` column alone (`@@` is not leakproof either, so it has the same RLS
problem; and it matches words, not substrings, and one language); marking `texticlike` LEAKPROOF (a
global change of a catalog function that PostgreSQL has not audited as leakproof (LEAKPROOF promises no
information about the arguments, also through errors), needing a superuser on every server); accepting 1.1 s (it grows with the account and misses the
200 ms target for every query).

Note 2026-12-16 (decided): document text is searched only when the query has a run of 3 or more
consecutive letters or digits (Unicode Alphabetic and decimal digits); otherwise titles only. Without such
a run the pattern has no trigram, so the text pass read every document (0.5–0.8 s for `qz`), while short
queries are typed in `[[` suggestions and Cmd/Ctrl+K, where titles are what users look for. `q` is
normalised to NFC first (2026-12-16), then stays 2–200 code points. The route checks `hasTextRun(q)`
(`@organizer/shared`, `/[\p{Alphabetic}\p{Nd}]{3}/u`) and answers `textSearched` (`false`: titles only; a
text-pass cursor with such a `q` is 400). `search_candidates` refuses the text pass (22023, constraint
`search_text_too_short`, 400 `invalid_request` in `mapDbError`) for a pattern that, unescaped (`\x` to x;
`%` and `_` break a run), has no run `[[:alnum:]]{3}`, as defence in depth. When `app.search_form` forces
a form, the `EXPLAIN` comparison is skipped.

Assumption: the database has a UTF-8 libc ctype (`en_US.utf8` on the test server). There both
`[[:alnum:]]` and pg_trgm's word characters are `iswalnum`: Unicode Alphabetic (letters, letter numbers
such as `ⅻ`, `ª`, and the vowel signs of Indic, Thai and Arabic scripts such as U+093F, U+0E31,
U+064E) plus decimal digits of every script. Measured on postgres:16 (46 sample characters) this is
exactly the JavaScript class `[\p{Alphabetic}\p{Nd}]`; other numbers (`²`, `①`, `½`), non-alphabetic
marks (U+0301, U+0308, nukta, virama), connector punctuation and emoji are word characters for
neither. So an NFD `ünï` (u + U+0308 …) has no run of 3; the API normalises `q` to NFC before the
check, so it searches text like the composed `ünï`. Under a C ctype
non-ASCII letters would make no trigram; `db/tests.sql` pins this (`show_trgm('ünï')` non-empty,
`[[:alnum:]]` equal to pg_trgm on 36 sample characters), so such a server fails loudly. An ICU database
or another glibc could differ on rare characters: the API could then ask for a text pass the function
refuses (a 400) or search titles only where text could be searched, never run a pass without a
trigram.

Measured before and after on the same data (one seed per space count, copied to two databases that
differ only in `search_candidates`; the API code of each state; as `organizer_app` with RLS, whole
route, median of 5), limits 10 / 100, in ms:

| Query | 2 spaces before | 2 spaces after | 20 spaces before | 20 spaces after |
|---|---|---|---|---|
| `ab` | 28 / 146 | 30 / 148 | 43 / 191 | 45 / 195 |
| `ab`, page 2 | 22 / 172 | 22 / 171 | 38 / 194 | 38 / 195 |
| `qz` (no hits) | 565 / 554 | 18 / 18 | 828 / 831 | 21 / 21 |

`ab` is unchanged (its title pass fills the page, so the text pass never ran); the data is regenerated
by the seed scripts with random words, so absolute numbers differ from the table above.

## ADR-027: Offline tokens in browser storage

- Status: Accepted (2026-12-27); implemented (2026-12-27)
- Date: 2026-12-27

Context: users of the web app (and later the mobile app) must not sign in again after 30 minutes
without activity. The realm-wide SSO Session Idle (30 min) stays unchanged. The web is a public client
(Authorization Code + PKCE, no backend for frontend) that keeps its tokens in localStorage, shared by
the tabs (refresh under one Web Lock).

Decision:

- Organizer requests the scope `offline_access` (`OIDC_SCOPE` in `@organizer/shared` `oidc.ts`); its
  refresh token is then a Keycloak offline token bound to an offline session, whose lifetime is the
  realm's Offline Session Idle (30 days) and Offline Session Max (90 days, limited; set on the realm 2026-12-27).
  Those settings apply only to clients that request offline access.
- Renewal uses only the `refresh_token` grant at the token endpoint (oidc-client-ts `signinSilent` with a
  stored refresh token; never an iframe or `prompt=none`), so it does not depend on the SSO session.
  `invalid_grant` (offline session revoked or expired) shows "Session expired" as before.
- When Keycloak does not grant `offline_access`, the normal refresh token is used (lifetime the SSO
  session) and one console warning is logged; sign-in never breaks.
- Sign out revokes the refresh token at the revocation endpoint (RFC 7009, `token_type_hint=refresh_token`,
  `revokeRefreshToken` in `@organizer/shared`) before end-session; a failed revoke does not block the
  local sign-out (a note on the sign-in screen). Switch account and account deletion revoke too.
  Verified on the production realm (2026-12-27): with two browsers signed in with offline tokens,
  signing out in one (revoke + end-session) did not affect the other; the revocation endpoint revoked
  only that device's offline session.
- "Sign out everywhere" revokes this device's token and opens the Keycloak account console
  (Applications), where the user removes Organizer's offline access on all devices. Keycloak's Account
  REST API could do it without an administrator, but it needs a token with audience `account` and the
  role `manage-account`; organizer tokens carry neither (the audience mapper adds `organizer`), and
  adding them would let an exfiltrated organizer token manage the Keycloak account. Not used.
- Access tokens are unchanged (same `aud`, `azp`, client role `user`; `scope` additionally lists
  `offline_access`); the API needs no change.

Risk: the offline token sits in localStorage, readable by any script running in the page. An XSS
could exfiltrate a token that stays valid for up to Offline Session Max (instead of the SSO session),
also after the tab is closed.

Mitigations:

- Strict Content Security Policy (`deploy/Caddyfile.organizer`): `script-src 'self'` plus one hash, no
  `unsafe-inline` or `unsafe-eval` for scripts, `object-src 'none'`, `base-uri 'self'`,
  `frame-ancestors 'none'`; `connect-src 'self' wss://organizer.zettelkast.com https://auth.zettelkast.com`
  limits where a script can send data (the revocation endpoint is on the Keycloak origin already
  listed, so the CSP is unchanged). `img-src 'self' data: https://*.googleusercontent.com
  https://avatars.githubusercontent.com` (the avatar hosts of the two identity providers) closes
  exfiltration through image requests to any other host. Residual risk: image requests to any
  `*.googleusercontent.com` subdomain or to `avatars.githubusercontent.com` stay possible, and
  whoever can serve or observe content on those hosts could see the request URLs (data an injected
  script puts in them); `style-src 'unsafe-inline'` also lets injected styles load images, within
  the same `img-src`.
- Refresh-token rotation with reuse detection (Revoke Refresh Token On, Max Reuse 0): a stolen token
  that is used once makes the next refresh of either party fail, which ends the session.
- Revocation on sign-out (and account switch or deletion), and "Sign out everywhere" through the account
  console.
- Offline Session Max bounds the life of any token; Offline Session Idle ends unused ones.
- Revisit if the client gets a backend (BFF with httpOnly cookies) or when the mobile app keeps the
  token in the platform's secure storage instead.

## ADR-028: Activity feed

- Status: Accepted (2026-12-27); implemented (2026-12-27)
- Date: 2026-12-27

Context: users want to see what happened in their spaces (above all what they completed) and to undo a
mistaken completion where they see it (user stories AC-01 to AC-05, decision 56). The data already
exists: `task_completions` (routines), `revisions` (a full snapshot per change of every entity) and
`link_log` (ADR-020). No new table is needed.

Decision:

- `GET /api/activity?spaceId=&allSpaces=&who=&types=&from=&to=&tz=&limit=&cursor=` (helpers
  `apps/api/src/content/activity.ts`, shapes `ActivityQuery`, `ActivityEntry`, `ActivityPage` in
  `@organizer/shared` `activity.ts`). Any member; `spaceId` (404 when I am not a member) or
  `allSpaces=true` (every live space I am a member of, from `space_members`, under RLS through
  `withUserTx`). A former member sees nothing of that space. `who`: `me` and user ids (former members
  too), absent = everyone; `types`: `completion,completion_undone,created,edited,link,trash,archive`
  (`completion` includes `completion_undone`), absent = all;
  `from`/`to` local dates in `tz` (required with them), `to` exclusive, local midnight by the
  `@organizer/rules` zone code. Lists: `limit` 1–100 (default 100), opaque cursor.
- Sources, one UNION ALL query per page; every branch reads its source by `space_id = $1` for one space, `space_id = any(…)` for several (leakproof,
  so the index is used under RLS) newest first with the cursor applied, and is limited to `limit + 1`:
  - rank 0, id `c:<uuid>`: routine completions, `task_completions` (actor `completed_by`; index
    `task_completions_feed_idx`, migration 0004);
  - rank 1, id `r:<id>`: revisions (actors `author_ids`; `revisions_feed_idx`; with `types=completion`
    alone only done task revisions and undo revisions are read, through the partial index
    `revisions_done_task_idx`, plus the revisions those undos name, migration 0004), classified per
    row in this order: `revisions.undid_version` set (0004: only on the revision `undo_task_completion`
    produces, the task version the undone completion produced; written as the row is inserted,
    `write_revision` reading `undo_marks`, owner only, the `restore_marks` pattern; revisions are
    never updated) → `completion_undone`; a task revision whose version a later revision of the
    task undid (`revisions_undid_idx`) → the `completion` of a routine completion undone since
    (`isRoutine: true`, `dueDate` from the previous revision, `completionId: null`, `undo: null`);
    `completion_undone` details are `{ isRoutine: true, dueDate (the due date the task returned to),
    completionId: null }` with `undo: null` (web: "Undid completion", the completion tile muted
    without its check mark); a task revision that a `task_completions` row produced (`task_version`) is not shown
    (the completion is); version 1 → `created` (a document's first checkpoint is a later version, an
    edit); `deleted_at` changed → `trash` (op `trashed` / `restored` from the snapshot); `archived_at`
    changed → `archive` (`archived` / `unarchived`); a task revision whose snapshot is done while the
    previous version was not done and had no repeat rule, not a version restore → `completion`
    (one-off, even if other fields changed too); any other change → `edited` with `changedFields` in
    API names (`content` for a document checkpoint; a version restore adds `restoredFrom`); no changed
    fields (a checkpoint without changes) → not shown. The one-off undo (PATCH of the status back) is
    an ordinary `edited`. The classification runs before the `types` filter, so a selective filter walks the
    space's revisions newest first until a page is full; for `types=completion` the partial index
    keeps that to done task revisions (measured with 5 000 other revisions by the same actor:
    about 250 ms without it, about 7 ms with it, as `organizer_app`; EXPLAIN ANALYZE with 5 000 done task revisions and 200 undone completions,
    `types=completion`, `who=me`, one space, limit 100: about 50 ms, each row classified once
    and each part of the source ordered so the scan stops at the page, the undone-completion part
    limited to the page; before that, about 2.1 s, sorting every row). One space is matched with `=`
    (so the feed indexes also give the order); with several spaces (`allSpaces`) each branch reads its
    matching rows and sorts them;
  - rank 2, id `l:<id>`: `link_log` rows (actor `created_by`; `link_log_feed_idx`, migration 0004).
  Order `at desc, rank, id desc`; the cursor carries `[at, rank, id]`. `who` filters by the actor
  (`completed_by`, `author_ids &&`, `link_log.created_by`). `apps/api/src/activity-index.db.test.ts`
  checks the plans as `organizer_app` with 5 000 rows per source.
- Then a constant number of queries: the targets' titles and states as they are now, under RLS
  (`entity_state`): `target.state` is `live` or `archived` (openable), `trashed` (title, not a link) or
  `deleted` (purged or not visible: title "Deleted", not a link). A link entry's `target` is the owner
  (project, area or folder) and `details` has both ends. Actors are read from `users` (`shown_name`,
  "Deleted user" when not readable).
- Undo, computed by the server per completion entry (`undo: null` for every other entry, for a viewer,
  and for a task that is archived or trashed, itself or through its folder or space):
  - routine: `{ kind: "routine", taskId, completionId, baseVersion }` only for the latest completion of
    the task while the task is at the version it produced (the rule of
    `POST /api/tasks/:id/completions/:cid/undo`, which the client calls); an older completion of a
    routine with a later one has `undoBlockedByLater: true` ("Undo the later one first");
  - one-off: `{ kind: "task", taskId, baseVersion, status }` only while the task is at the very version
    the completion produced and still done; `status` is the status of the previous revision (`todo` or
    `in_progress`); the client sends `PATCH /api/tasks/:id { baseVersion, status }`. PATCH merges
    fields it does not touch, so the client first reads the task and refuses when its version is not
    `baseVersion` ("Can't undo: the task changed after this completion. Use History."); a status change
    racing between that read and the PATCH is still a 409 conflict from the server (same message).
- Web: `/s/:spaceId/activity` (sidebar Views, under Calendar), filters per device in localStorage
  (`organizer.activity.filters`; chosen people who are neither members nor former members of the
  opened space are dropped, none left → "me"; under "All my spaces" the Who menu lists the current
  space's members and former members), infinite scroll (a failed next page stops and offers Retry), a live change in a space of the filter invalidates the
  feed (`document.content` and `invite.*` ignored; debounced; ready and resync refetch the visible screens as everywhere). Mobile: the last Home chip
  (not built yet).

Consequences: the feed derives everything from existing history, so it is as long-lived as the
revisions (gone with an object deleted forever, D31). Its only write path is the undo marker:
`undo_task_completion` writes `undo_marks`, and `write_revision` writes `undid_version` on the
undo's new revision. A one-off completion is
recognised from snapshots, so an edit that sets a task done by PATCH is a completion whatever else it
changed. Undos made before 0004 have no marker (no backfill is possible: their completion rows are
deleted), so they still show as `edited`. Out of scope: per-day completion quotas, undo of edits, links or trash from the feed, push.

## ADR-029: Entity registry and dormant rows (type change)

- Status: Accepted (2026-12-28; decisions 1 and 2 of the capture-classify design, accepted by Sergey
  2026-12-27/28); implemented (2026-12-28)
- Date: 2026-12-28

Context: the user captures first and classifies later, and may change an item's type at any time
(user stories decisions 57–62). Today an item's kind is the table it lives in, and `item_links` assumes
that uuids never collide across the item tables. Design: [`capture-classify.md`](capture-classify.md)
sections 2, 11, 12.

Decision:

- A registry `entities (id, space_id, kind)` holds every project, area, folder, inbox entry, document, task
  and event. The per-kind tables stay and use the same id (composite FK to `entities (space_id, id)`, on
  delete cascade). One id forever: links, in-document links, future widgets, URLs and history never change
  when the type changes. This replaces the "no uuid collisions across tables" assumption of `item_links`.
- Switchable kinds: `inbox`, `document`, `task`, `event`. On a change the old kind's row is kept and
  marked `dormant` (trigger-maintained); the new kind's row is created or woken; switching back restores
  the dormant values without loss. Projects, areas and folders are in the registry with an immutable kind.
- Every read path excludes dormant rows: RLS policies (`and not dormant`), partial indexes with
  `not dormant`, and an explicit filter in every security definer function; proven by database tests, a
  lint over definer functions and a table-driven API test.
- `item_links` targets the registry id (`item_id`) instead of three per-kind columns.

Consequences: a deferred constraint trigger keeps exactly one live row per id; a dormant row has no home,
archive or trash state of its own; delete forever removes the registry row and every kind row.

Rejected alternatives: one `items` table with a jsonb body per kind (loses typed columns, CHECKs and the
existing triggers); deleting the old row on a type change (loses values on switching back); a new id per
type change with a redirect table (breaks links, URLs and history, against decision 1).

## ADR-030: The `inbox` kind, homes, two-step classification and Send

- Status: Accepted (2026-12-28; decisions 3–7, accepted by Sergey 2026-12-27/28); implemented (2026-12-28)
- Date: 2026-12-28

Context: capturing must not ask for a type; Resources should hold reference material, not tasks and
events. Design: [`capture-classify.md`](capture-classify.md) sections 3–5.

Decision:

- New kind `inbox`: a neutral entry with a title and plain text only (no attachments). Share to Organizer
  puts the link into the text and the page title into the title.
- Homes: `inbox`, `resources` (folders and documents only), `tasks`, `calendar`. Tasks and events can no
  longer have home `resources` or a `folder_id`.
- Classification in the Inbox has two steps: (1) set the kind and fill its fields, staying in the Inbox;
  (2) an explicit Send moves the item to its home (task → tasks, event → calendar, document → the
  Resources root or a chosen folder). Direct creation in Tasks, the Calendar or a folder stays (no Inbox
  step).
- Configured but unsent dated items are visible in Tasks, Agenda, Calendar and the counts, marked
  "in Inbox" (linking to the Inbox).
- Changing the type of an already sent item moves it back to the Inbox.
- Routes: `POST /api/inbox-entries`, `POST /api/items/:id/kind`, `POST /api/items/:id/send` (and a batch);
  live message `entity.kind_changed { id, spaceId, kind, version }`.

Consequences: supersedes parts of ADR-019 (homes `inbox` | `resources` for every item; "created inside a
project or area, to the Resources root") and of decisions 21, 23, 25 in the user stories.

Rejected alternatives: a "type" picker at capture (slows capture); classify and move in one step (no
time to fill fields before the item leaves the Inbox); keeping tasks and events in folders (Resources
mixes reference and action; replaced by future document widgets, ADR-034).

## ADR-031: Field carry-over on a type change

- Status: Accepted (2026-12-28; decision 8); implemented (2026-12-28)
- Date: 2026-12-28

Decision: on the FIRST change of an id to a kind, values are carried into empty fields only; on later
changes the dormant values win. Title always; text ↔ text (inbox text or document `plain_text` → task or
event description, cut at 10 000 with a client warning; task or event description → document blocks, one
paragraph per line); date ↔ date (task due date → an all-day event on that day; event start date → task
due date). Time, repeat rules and event exceptions are not carried over. Table:
[`capture-classify.md`](capture-classify.md) section 6.

Consequences: the API computes the carried values (blocks through `@organizer/editor`), the database
function only stores them; the answer lists `warnings` (`description_truncated`).

## ADR-032: Escalation to a new project or area

- Status: Accepted (2026-12-28; decision 9); implemented (2026-12-29)
- Date: 2026-12-28

Decision: from any item the user creates a NEW project or area (an inbox entry first becomes a document);
the source item is linked to it (`item_links`) and keeps its kind, id, home and content. Projects and areas
are created and deleted explicitly; nothing turns back into a note. Route `POST /api/items/:id/escalate`,
one transaction. Design: [`capture-classify.md`](capture-classify.md) section 5.5.

Rejected alternative: turning the item itself into a project (projects are not switchable, ADR-029; the
content would need a new home).

## ADR-033: History across kinds

- Status: Accepted (2026-12-28; decision 10); implemented (2026-12-28)
- Date: 2026-12-28

Decision: snapshots record the kind (`revisions.entity_type`, with `inbox` added). Restoring a revision of
another kind restores that kind too: it is a type change, so the item goes to the Inbox and
`entity.kind_changed` is sent. The revision list of an id shows every kind's revisions with `entityKind`.
Design: [`capture-classify.md`](capture-classify.md) sections 7 and 10. One version line per id (ADR-035).

## ADR-034: Folders link only documents; migration of tasks and events out of Resources

- Status: Accepted (2026-12-28; decisions 11 and 12); not implemented
- Date: 2026-12-28

Decision:

- Folders link only documents (`t5_link_check`, `link_folder_target`). Requirement recorded for the
  future widgets epic: a document must be able to embed a live list of tasks and events (this covers
  "tasks next to notes").
- Production migration: tasks in Resources (root or folders) → home `tasks`, events → home `calendar`;
  project and area links kept; folder links to tasks and events removed (each logged in `link_log` as
  `unlinked`); typed items already in the Inbox stay there as configured but unsent. Tasks and events
  hidden by a trashed or archived folder chain take that state themselves before they leave the folder.
  Constraint: a new enum value is added in an earlier migration file than its first use (it cannot be
  used in the transaction that added it). The moves are system changes (revision source `system`, no
  author, `updated_by` kept, deleted_by / archived_by copied from the folder), one UPDATE per row, with
  migration tests. Design: [`capture-classify.md`](capture-classify.md) section 14.

Consequences: supersedes the folder-link part of ADR-020 ("folders hold links to other items in
Resources") for tasks and events.

## ADR-035: One version line per id across kinds

- Status: Accepted (2026-12-28, Sergey; option 1); implemented (2026-12-28)
- Date: 2026-12-28

Context: `revisions` has `unique (entity_id, version)` and every PATCH carries `baseVersion`. With
dormant rows one id has up to four rows, each with its own `version`.

Decision: one version counter per item across all its kinds, `entities.version`. Every write of the live
row takes `entities.version + 1` (`bump_version` reads and bumps the registry row); a woken row continues
the line; a sleeping row keeps its last version.

Consequences: `unique (entity_id, version)` stays valid; `baseVersion` is the entity version, so a client
holding an old version of the previous kind gets a normal 409 conflict; history is one version line per id.
The per-kind `version` columns stay as a copy (Sergey, 2026-12-28; migration 0006): `bump_version` locks the
registry row (`entity_bump_version`: `update entities set version = version + 1`, so concurrent writes of
one id are serialised on it), takes the new number and writes the same number to the kind row (an insert:
1 in both). Existing queries, `baseVersion` checks and `restore_revision` keep reading the kind row;
`organizer_app` still cannot write `version`.

Options considered: (1) the shared counter (chosen); (2) per-kind versions with `unique (entity_id,
entity_type, version)` (rejected: `baseVersion` ambiguous across a type change, every history query needs
the kind).

## ADR-036: Links of items whose kind changes; links to inbox entries

- Status: Accepted (2026-12-28, Sergey; option 1); implemented (2026-12-28)
- Date: 2026-12-28

Context: links target the id (ADR-029). A document linked from a folder may become a task (folders link
only documents, ADR-034); a project may be linked to an item that later becomes an inbox entry.

Decision: every link is kept. A link the item's current kind does not allow (a folder link on an item that
is no longer a live document in Resources) is hidden by the list queries and shows again when the item is
a document in Resources again. Project and area links accept every switchable kind. How linked inbox entries are
shown on a project or area page is a separate UI decision (user-stories decision 63, capture-classify.md
section 11).

Consequences: no link data is lost by a type change; `t5_link_check` allows only documents for new folder
links; list queries hide, never delete.

Options considered: (1) keep and hide (chosen); (2) like 1, but inbox entries cannot be link targets
(rejected: needless conversion step). Rejected: removing the links the new kind does not allow on a type
change (logged in `link_log`, a manual undo on switching back): it contradicts ADR-029 (links never change
when the type changes).

## ADR-037: Default home of a typed create without a place

- Status: Accepted (2026-12-28, Sergey; option 1); not implemented
- Date: 2026-12-28

Context: decision 5 keeps direct creation in Tasks, the Calendar and a folder. Today "New → Task" (or
`POST /api/tasks` without a place) creates in the Inbox; and on a project or area page a new task or
event goes to the Resources root, which no longer exists for them.

Decision: an item created with a kind but no place goes to its kind's home (task → `tasks`, event →
`calendar`, document → the Resources root); only Capture (kind `inbox`) goes to the Inbox. On a project or
area page the item goes to its kind's home and is linked. The API default without `home` follows the same
rule.

Consequences: NV-06 c2, TK-01 c3, EV-01 c4 and decision 25 follow it; quick-add rows in the Inbox still
create configured, unsent items there (the place is the Inbox).

Options considered: (1) the kind's home (chosen: choosing a type is classifying); (2) still the Inbox,
configured but unsent (rejected: an extra Send for an item already classified).

## ADR-038: Required fields of the target kind on a type change; inbox text limit

- Status: Accepted (2026-12-28, Sergey; all three points as recommended); implemented (2026-12-28)
- Date: 2026-12-28

Context: a task and an event need a non-empty title (decision 14); an event needs a start; an inbox
entry's text needs a limit; a document's `plain_text` can be longer than 10 000.

Decision:

- (a) An empty title becomes the first line of the text (at most 200 characters), else "Untitled".
- (b) An event without a date source becomes an all-day event on the client's `today` (the device time
  zone); while unsent it shows in the Calendar and Agenda marked "in Inbox" (decision 6), and the client
  opens the event fields at once.
- (c) Inbox entry text is capped at 10 000 code points; a longer document text carried into it is cut with
  `warnings` (`description_truncated`).

Consequences: a type change never fails for a missing title or date (no `title_required` /
`date_required` errors).

Options considered: title: 422 `title_required` (rejected); event: 422 `date_required` (rejected); inbox
text unlimited (rejected).

## ADR-039: Type changes in the activity feed

- Status: Accepted (2026-12-28, Sergey; option 2 with a stricter undo rule); not implemented; built after
  `feat/activity` (ADR-028) is merged
- Date: 2026-12-28

Context: the activity feed (ADR-028, on the branch `feat/activity`) lists `edited` entries with
`changedFields` and offers undo of routine completions only for the latest one while the task is at the
version it produced (`undoBlockedByLater`).

Decision:

- A type change is a new entry kind `kind_changed` with `details: { from, to, restoredFrom? }`, built from
  the type change's revision (`changed_fields` contains `kind`; its `entity_type` is `to`, the previous
  revision's is `from`). It is not shown as `edited`.
- Undo: `undo: { kind: "kind_change", itemId, toKind: from, baseVersion }` (editors and owners, live item,
  not archived or trashed), carried out by `POST /api/items/:id/kind { kind: from, baseVersion }`. It only
  changes the kind back (dormant values win, no `fields`); the item stays in the Inbox.
- Undo is offered only for the item's **latest** type change and only while the item is unchanged since
  (its current version is the version that type change produced). An older type change has `undo: null`
  and `undoBlockedByLater: true`; a type change followed by any other change has `undo: null`. The route
  re-checks: a stale `baseVersion` is 409 `conflict`. Same rule as completions in the feed.

Consequences: an activity kind and an undo shape for `@organizer/shared` `activity.ts`; one more source
condition in the feed query; no new table.

Options considered: (1) an `edited` entry with `changedFields: ["kind"]` and no undo (rejected); (2) the
new kind with undo on every entry (rejected for the stricter latest-only rule).


## ADR-040: Title and description in the registry

- **Status:** Accepted (2026-12-30)
- **Context:** Each switchable item kind (`inbox_entries`, `documents`, `tasks`, `events`) kept its own `title` and `description`/`text` columns. Switching an item's kind copied them only on first creation; waking a dormant kind row showed its older title and description. Documents had no plain-text description.
- **Decision:**
  1. Move `title` (`text not null default ''`, trimmed, ≤ 200; non-empty required when `kind in ('task', 'event')`) and `description` (`text not null default ''`, plain text, ≤ 10 000) to `entities` for the four switchable item kinds (`inbox`, `document`, `task`, `event`). Projects, areas and folders keep their own columns.
  2. Migration `0012_shared_title_description.sql` backfills `entities.title` and `entities.description` per item from the kind row changed most recently (`updated_at desc`, ties broken by the active kind `not dormant`), then drops the old columns and per-table trigram indexes (pre-migration dump required for rollback).
  3. `organizer_app` gets column-level `INSERT (id, space_id, kind, title, description)` and `UPDATE (title, description)` on `entities` with RLS by space role (`editor`), `t1_archived` read-only guard, and `entity_meta_changes` + deferred `t9_entity_revision` so single or combined PATCHes produce one version bump and one revision with `title` and `description` in every snapshot.
  4. `restore_revision` and cross-kind restore restore `title` and `description` on `entities` and map pre-0012 `inbox` snapshots (`text` → `description`).
  5. `search_candidates` uses `entities_title_trgm_idx` (title pass, ranked first) and `entities_description_trgm_idx` alongside `documents_plain_text_trgm_idx` (text pass, excluding title matches).
  6. API shapes keep `title` and `description` on all four item kinds (documents gain `description`; inbox entries rename `text` → `description` with no alias).
- **Consequences:** Changing an item's kind never changes its title or description (decision 8 amended); documents have a plain-text description under the page title and in panels; search finds all four item kinds by title and description.

## ADR-041: Task journal replaces completions and time logs

- **Status:** Accepted (2027-01-01)
- **Context:** Tasks tracked completions (`task_completions`, 0015), time entries (`task_time_logs`, 0014/0015), and completion undo state (`undo_marks`, `revisions.undid_version`, `tasks.repeat_count`) in separate tables. Routines could not be completed multiple times in one due period without advancing the due date, one-off task reopens did not void the prior completion or carry its time forward, and status changes were not part of the task timeline.
- **Decision:** Replace `task_completions` and `task_time_logs` (along with `undo_marks`, `revisions.undid_version`, and `tasks.repeat_count`) with a single `task_log` table typed by `task_log_kind` (`time | status | completion | period_closed`), as specified in [`task-log.md`](task-log.md).
  1. Time entries (`kind = 'time'`, `source = manual | timer | event`) belong to a member (`user_id`), allow overlaps and multiple concurrent timers (at most one running timer per person per task), attach automatically to the task's next completion (from any member), and can be re-attached or detached by their owner.
  2. Status changes (`kind = 'status'`) have zero duration and are written by trigger `t9_task_log_status`. Completing a one-off task writes a single `completion` entry (no separate `status` entry); reopening voids the latest completion (`voided_at`, `voided_by`) and detaches its time so it joins the next completion (R7).
  3. Completing a routine logs a `completion` entry for the current `due_date` without moving the due date. Only an explicit `close_task_period` moves the due date (or ends the routine) and logs a `period_closed` entry that can be undone while the task is still at `task_version`. Completing a task stops that task's running timers at the completion time.
  4. RLS hides entries of dormant tasks (join to `tasks` with `not dormant`). Editors and owners may insert, update, and delete only their own `time` entries; system entries (`status`, `completion`, `period_closed`) are written only by security definer functions and triggers, with `note` editable by `user_id`. Journal changes make no revisions and emit `task_log.created|updated|deleted`.
  5. Existing rows in `task_completions` and `task_time_logs` are discarded with no backfill.
- **Consequences:** One unified journal answers when a task was done, how many times, how long it took, and its status timeline; `task_log_stats` and `task_completion_stats` views serve cards, detail panels, and history lists; `repeat_count` is derived from non-voided completions; `undo_marks` and `revisions.undid_version` are removed.
