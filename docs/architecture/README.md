# Architecture

Stack and application architecture, settled step by step on 2026-11-27. The reasons behind each choice are in
[`decisions.md`](decisions.md) (ADR-006 onwards). The database is described in
[`../database/README.md`](../database/README.md).

Designs: [`para-model.md`](para-model.md) (PARA model, ADR-019 to ADR-025),
[`capture-classify.md`](capture-classify.md) ("capture first, classify later": entity registry, dormant
rows, the `inbox` kind, homes, Send, type change, escalation; ADR-029 to ADR-039, 2026-12-28), and
[`task-log.md`](task-log.md) (task journal replacing `task_completions` and `task_time_logs`; ADR-041,
2027-01-01).

## Summary

A TypeScript monorepo with a Fastify API, a Hocuspocus collaboration server, a React + Vite web client and an
Expo mobile app, all over the existing PostgreSQL 16 schema, signing in through the shared Keycloak and
deployed with Docker Compose on the existing Hetzner host.

Constraints that shaped it: a mobile app in the first version, a native feel, and one developer.

Already decided earlier and not reopened here: PostgreSQL with `schema.sql` as the source of truth, four
entities, one revisions journal, space roles enforced by Row Level Security, BlockNote + Yjs co-editing for
documents only, and `baseVersion` checks for tasks, events and areas. The old MERN code is gone, so nothing
needs to stay compatible.

## Layers

| Layer | Decision | Main alternative |
| --- | --- | --- |
| Language and repo | TypeScript, pnpm workspaces | Plain JavaScript |
| API server | Fastify 5 + Zod | Express 5, Hono |
| Data access | Kysely, generated types, plain SQL migrations | Drizzle, Prisma |
| Authentication | Shared Keycloak (realm `myapps`), PKCE and a bearer token | BFF with cookies, own sessions, Better Auth |
| Co-editing | Hocuspocus 4, separate process | Inside the API process, hosted (Liveblocks) |
| Live updates | NOTIFY → API → Server-Sent Events → refetch | WebSocket, polling |
| Mobile app | Expo (React Native), NativeWind, editor in a WebView | Flutter, Capacitor, PWA only |
| Web client | React 19 + Vite, TanStack Router + Query, Tailwind + shadcn/ui | One universal Expo app, Mantine |
| Hosting | Existing Hetzner host, Docker Compose, Caddy; EAS Build for the apps | Separate server, Fly.io + Neon |
| Tests | Vitest with a real PostgreSQL, Playwright | Jest with mocks |

## How it fits together

Both clients sign in at Keycloak and send the access token to the API (REST and SSE) and to Hocuspocus
(WebSocket). Both servers verify the token, then set the user on each database transaction; PostgreSQL decides
what that user may read or write and records every change. The Expo app opens the same editor page in a
WebView. Dashed arrows are change notices from NOTIFY.

```mermaid
flowchart LR
  web[Web client<br/>React + Vite]
  app[Expo app<br/>editor in WebView]
  kc[Keycloak<br/>realm myapps]
  api[API<br/>Fastify, REST + SSE]
  collab[Hocuspocus<br/>WebSocket]
  db[(PostgreSQL 16<br/>RLS)]

  web -- sign in --> kc
  app -- sign in --> kc
  web -- REST, SSE --> api
  app -- REST, SSE --> api
  web -- WebSocket --> collab
  app -- WebSocket --> collab
  api -- SQL --> db
  collab -- SQL --> db
  db -. NOTIFY organizer_changes .-> api
  db -. NOTIFY organizer_changes .-> collab
```

## Key flows

Signing in and calling the API:

1. The client (web or Expo) signs in at Keycloak with PKCE and gets an access token.
2. It sends the token in the `Authorization` header; Fastify verifies the signature and finds the user by
   `sub`, creating the user and the personal space on first sign-in.
3. The handler opens a transaction: `set local role organizer_app`, `set_config('app.user_id', user_id, true)`.
4. Queries run through Kysely; RLS filters rows and rejects forbidden writes. The API never checks roles
   itself.
5. Commit; triggers have written the revision and sent the change notice.

Errors the client must handle on every call (2026-12-20): every error body is `{"error": "<code>"}`
(plus the documented extra fields of some codes, e.g. `conflict`); Fastify's own errors are mapped too
(400 `invalid_json`, 415 `unsupported_media_type`, 413 `payload_too_large`, 404 `not_found`, other 400
`bad_request`), an unexpected failure is 500 `internal_error`. 401 `unauthorized` means the token is
bad: refresh it (or sign in again). 503 `auth_unavailable` (with `Retry-After: 10`) means the API could
not fetch Keycloak's signing keys: the token may be fine, so retry after the delay without signing out.
Paged lists: keep paging until `nextCursor` is null; a search page can be shorter than `limit` (even
empty) while `nextCursor` is set.

Editing a task (no co-editing):

1. The client sends `PATCH /tasks/:id` with the changed fields and `baseVersion`.
2. The API runs `update ... where id = $1 and version = $base`.
3. One row updated: 200 with the new version. Zero rows: the API calls `changed_fields_since(id, base)`; if
   those fields overlap the request it returns 409 with the server values, otherwise it applies the patch on
   the current version.
4. Other clients in the space get an SSE event and refetch.

Editing a document (co-editing):

1. The client loads the document metadata over REST, then opens the editor: directly on the web, in a WebView
   in the Expo app, which hands it the token.
2. The editor connects to Hocuspocus (`apps/collab`) under the name `document:<uuid>`; `onAuthenticate`
   checks the token and the role (`collab_check_access`), and viewers get a read-only connection.
   The token is checked only at connect: collab closes the connection when the token's `exp` passes
   (close code 4401, reason `token_expired`; a token without `exp` is not closed). The client refreshes
   its token and reconnects shortly before `exp` (about 60 s before) so the close does not happen, and
   after a `token_expired` close it reconnects with a fresh token (the Yjs state merges on resync).
3. Yjs updates flow between editors through Hocuspocus, which autosaves `ydoc` and `content` (debounced
   2 s, at most 10 s; no new version) and notifies `document.content` over SSE.
4. When the last editor leaves, every 10 minutes while loaded, on "Save version" (stateless message) and on
   shutdown, it calls `collab_create_checkpoint`: one revision with the contributors, only if the content
   changed.
5. Restoring the text of an old version is a stateless `restore` message to Hocuspocus (only while no other
   user is connected); the API's revision restore covers document metadata only (ADR-018).

## Repository layout

```text
apps/web        React + Vite web client
apps/mobile     Expo app
apps/api        Fastify REST API + SSE
apps/collab     Hocuspocus co-editing server (ADR-018)
packages/db     Kysely instance, generated types, transaction helper with app.user_id
packages/shared Zod schemas, types, API client, query hooks, design tokens
packages/editor BlockNote + Hocuspocus provider page (embedded on the web, loaded in a WebView)
db/migrations   0001_schema.sql (today's schema.sql), then additive files
deploy/         docker-compose, Caddy snippet, backup configuration
```

## Testing

- Keep `tests.sql` for the database rules.
- Vitest for the API and Hocuspocus with a real PostgreSQL in Docker. No database mocks, since RLS is the
  point.
- Playwright for the web client, reusing the two-browser co-editing check from
  `../database/editor-prototype/e2e.cjs`.
- Component tests for the Expo app (Jest with React Native Testing Library, guess).
- The commands go into the Commands section of `CLAUDE.md` when each app is created.

## Open questions

- The subdomain for organizer: TBD.
- The redirect URIs of the Keycloak client `organizer`, for the web client and the Expo app: TBD.
- The guesses still to verify are listed under "Open items" in [`decisions.md`](decisions.md#open-items-guesses-to-verify-before-building).

## Next steps

1. Prototypes: BlockNote with the Hocuspocus provider inside an Expo WebView; converting Yjs state to blocks in
   Node with `@blocknote/server-util`.
2. Done on 2026-12-10 by editing the initial schema `docs/database/schema.sql` in place (no production data
   yet), not by additive migrations: `users.keycloak_sub` (`not null unique`; `password_hash` dropped
   entirely) (ADR-009), the `organizer_changes` NOTIFY trigger (ADR-011), and the removal of guest mode
   (ADR-015). From the first production data on, schema changes are new additive migrations.

## Decisions

The decision log is in [`decisions.md`](decisions.md), including the open guesses to verify before building.
ADR-029 to ADR-039 (all Accepted, 2026-12-28) belong to [`capture-classify.md`](capture-classify.md).
