# Decisions (ADR log): stack and architecture

Stack and application architecture decisions. They continue the numbering of the database log in
[`../database/decisions.md`](../database/decisions.md) (ADR-001 to ADR-005). The overview is in
[`README.md`](README.md). All were accepted on 2026-11-27, the date the proposal was settled step by step.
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
source of truth (ADR-002, ADR-003). Sergey is comfortable with SQL.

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

Context: finance-tracker already uses a Keycloak 26 at auth.finance-nl.com, with registration, Google and GitHub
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

Rejected alternatives:

- BFF as in finance-tracker (the server keeps the tokens and gives the browser a cookie): safer against script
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

Context: Sergey's choice: two clients, not one universal app.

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

Context: one host already runs Keycloak and finance-tracker.

Decision: a separate stack next to finance-tracker: its own PostgreSQL 16 container (not shared with Keycloak or
finance-tracker, on its own network), `organizer-api`, `organizer-collab` and `organizer-web` (nginx with the
built web client). The host's Caddy routes a new subdomain over the shared edge network: `/api` to the API,
`/collab` to Hocuspocus (WebSocket), the rest to the web container. A nightly `pg_dump` with a restore test
follows finance-tracker's backup setup. The deploy script should be much simpler than finance-tracker's
`deploy.sh` (CI check, backup, start, health check). Mobile builds go through EAS Build.

Consequences:

- One machine carries Keycloak, finance-tracker and organizer, so one outage hits all three.
- Memory use is 38%, but the disk (37 GB, 43% used) is the tighter limit: plan old-image cleanup and backup
  retention.
- Serverless platforms do not fit, because the API and Hocuspocus need long-lived WebSocket, SSE and LISTEN
  connections.

Rejected alternatives:

- A separate server, or Fly.io or Render with Neon for PostgreSQL: better isolation, more cost and more places
  to operate.

## ADR-015: Drop guest mode

- Status: Accepted (confirmed by Sergey)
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

## Open items (guesses to verify before building)

- `@blocknote/server-util` converts Yjs state to blocks in Node without a browser.
- BlockNote with the Hocuspocus provider works inside an Expo WebView (keyboard, selection, token handoff).
- Expo has a workable SSE library for the live-update stream.
- The Hetzner disk (37 GB, 43% used) has room for another PostgreSQL, images and backups; plan cleanup and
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
