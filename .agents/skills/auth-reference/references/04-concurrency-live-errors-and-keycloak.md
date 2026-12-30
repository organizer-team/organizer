# Concurrency, Roles, Live Updates, Errors, Env Vars, and Keycloak

- PATCH (E2) carries `baseVersion`; row locked (`for no key update`, so concurrent foreign-key checks are not blocked). Fields changed since then that the request
  does not touch merge; an overlap is 409 `{ error: "conflict", current, conflictingFields }` (API field
  names) and changes nothing; `baseVersion` above the current version is 422 `invalid_request`.
- Position (E3): fractional-index keys (`fractional-indexing`, base-62, collate "C"; a CHECK with
  `is_valid_position` in the schema enforces the format); `position` is the order in the item's home;
  create without `position` appends after the last sibling in the same home; a malformed key is 400
  `invalid_position`. In Resources (root or a folder) subfolders and items share one order, so appending
  counts all of them; projects (Active list) and areas have their own list order. Folders: same space only
  (composite FKs), no cycle (422 `cycle`), at most 20 levels (422 `folder_too_deep`), both checked under a
  per-space advisory lock (trigger `t4_0lock`).
- Roles (enforced by the database only): owner renames/deletes the space, changes roles, removes members,
  manages invites; editor edits content only (not the space name); viewer reads. Any member may leave; a space
  keeps ≥ 1 owner. A personal space can be renamed, not deleted or shared. Not visible under RLS → 404; visible
  but not allowed → 403.
- Live updates (`apps/api/src/routes/stream.ts`, `apps/api/src/live/`, ADR-017): `GET /api/stream` is a
  Server-Sent Events stream (`Content-Type: text/event-stream`, `Cache-Control: no-cache`,
  `Connection: keep-alive`, `X-Accel-Buffering: no`); the token only in the `Authorization` header (never
  in the URL).
  Each message is one `data: <json>` line (no `event:` field; `StreamMessage` in `@organizer/shared`
  `live.ts`): first `{type:"ready"}`; changes `{ type: "<kind>.<op>", id, spaceId, version }` (kind project,
  area, folder, document, task, event, link, space, member, invite; op created, updated, deleted, restored,
  and for the six content kinds archived, unarchived (`archived_at` set / cleared);
  `link.*` only created, updated (a position), deleted, `id` = the link id; no entity data,
  `version` null for link/member/invite; a type change sends only `{ type: "entity.kind_changed", id,
spaceId, kind, version }`, `kind` the new kind) for the live spaces the user is a member of (`invite.*` only to
  owners: `invite.created`, and `invite.updated` on revoke, on accept, which also sends `member.created`, and when the acceptor's account is
  deleted (its email is cleared)); `{ type: "document.content", id, spaceId, contentUpdatedAt }` when collab stored a document's text
  (every member; refetch at most every ~5 s, only if visible); `{type:"resync"}` after the
  server's LISTEN connection reconnected; `{type:"access_revoked", spaceId}` when the user is removed or the
  space is trashed; `{type:"token_expired"}` at the token's `exp` (no `exp`: after 1 h, `maxStreamMs`), then the stream ends. Heartbeat comment
  `: ping` every 25 s. No replay (`Last-Event-ID` ignored). At most 5 streams per user (6th: 429
  `too_many_streams`). One `LISTEN organizer_changes` connection per process (`pg.Client`, application_name
  `organizer-listen`, from `DATABASE_URL`; reconnect 100 ms doubling to 10 s, then every stream's space set
  is re-loaded before `resync`); `app.close()` ends all
  streams first (`preClose`).
- Web outside the Inbox (capture-classify PR 13, `docs/mockups/outside-inbox/`): an "In Inbox" pill
  (`components/item/InInboxMarker.tsx`) on configured unsent items (home `inbox`, kind task, event or
  document) in Tasks, Agenda, Calendar and the project and area pages opens the item's Inbox panel
  (`/s/:spaceId/inbox/items/:id`); the ⋯ menu of a filed task, event or document (and the document page
  in the Inbox) has "Change type ›" ("It will move back to the Inbox"; hidden for viewers, archived and
  trashed items; sends `today`; also in the list rows' ⋯ of Tasks, project and area pages and
  Resources; its Undo only changes the kind back, the item stays in the Inbox) and every item's ⋯ menu
  "Create project / area from this…" (`EscalateDialog`, `POST /api/items/:id/escalate`, then the new
  page opens); an open panel or document page switches to the new kind in place on a type change
  (`itemKindKey`, `KindSwitch`), same URL (the document page first waits up to 10 s for collab to save
  the last edits, `waitForSaved`; a change made there is not sent unless they are saved); every
  toast that reports a move has Undo and Open (`showToast({ open })`; batch Ready only when all went to
  one place); history (`components/item/ItemHistory.tsx`, `GET /api/items/:id/revisions`) lists every
  kind with one numbering and offers "Restore as <kind>" (confirmed; into the Inbox), in the task,
  event and Inbox entry panels and the document page; the project page filters All / Inbox / Tasks / Documents / Events, the area page shows
  an "Inbox · N" strip when N > 0; every multi-select picker of projects or areas is
  `components/ui/multi-picker.tsx` (also the project dialog's Areas); `/s/:spaceId/items/:id` opens any kind and an old kind URL
  redirects when the kind differs; the Inbox counts "File all ready" from `counts.inboxReady`.
- Live update client rules: refetch the visible screens after every (re)connect (`ready`) and on `resync`;
  on `entity.kind_changed` refetch every item list, the counts and the link lists of the space and drop
  the old kinds' cached objects (`apps/web/src/live/live.ts`);
  on `access_revoked` refetch `/api/spaces` and leave that space; on `member.created` for yourself refetch
  `/api/spaces`; while the stream is down, poll the visible screens every 30 s; on `token_expired` (or a 401)
  reconnect with a fresh token (a refresh that does not settle within 15 s counts as failed: backoff and
  retry, `refreshTimeoutMs` of `createLiveClient`). Polling is client side only; there is no polling endpoint.
- Errors `{"error": code}` (`apps/api/src/errors.ts`, keyed on SQLSTATE + constraint name; every error body,
  Fastify's own too, never Fastify's `message`): 400 `invalid_request`
  (body/params/query/cursor) / `invalid_position` / `invalid_json` (unparsable or empty JSON body) / `bad_request` (any
  other Fastify 4xx, also a URL with a bad escape), 403 `forbidden`, 404 `not_found` (also a path parameter longer than
  `MAX_PARAM_LENGTH`), 409 `already_member`
  (invites: plus `spaceId`, `spaceName`) /
  `already_linked` / `already_unlinked` / `invite_used` / `invite_revoked` (revoke, SQLSTATE 55000) /
  `conflict` (PATCH: plus `current`, `conflictingFields`; a write that waited on a type change of its
  item: `current: null`, `conflictingFields: ["kind"]`; also SQLSTATE 40001/40P01, a serialization
  failure or deadlock, as a retry backstop) / `parent_trashed` (restore: plus `folderId`, `folderTitle`) /
  `archived` (SQLSTATE 55000, an archived object or link end is read only) / `not_in_trash` (SQLSTATE
  55000: delete forever of an entry not in the trash), 410 `invite_revoked` / `invite_used` /
  `invite_expired` / `space_deleted` (SQLSTATE 22023), invite routes also 403 `invite_email_mismatch` /
  `email_not_verified` (42501) and 404 `invite_not_found` (P0002), auth 403 `missing_email` / `no_access` (token without the client role `user`) /
  `account_deleted` (also 42501 `account_deleted`: `t8_owner` refuses a space whose creator's account was
  deleted meanwhile, `delete_account` without a live current user), 400 `email_mismatch` (`DELETE /api/me`), 409 `sole_owner` (SQLSTATE 55000, plus `spaces`; `DELETE /api/me`), 413 `payload_too_large`, 415 `unsupported_media_type` (Fastify's own), 422 `personal_space` / `last_owner` /
  `cycle` / `folder_too_deep` /
  `not_a_member` (SQLSTATE 23514: a task's new assignee is not a member) /
  `use_complete` (SQLSTATE 23514: PATCH or create of a repeating task as done, or a version restore of a
  snapshot that is done with a rule over a task that is not done; use `…/complete`) /
  `cross_space` / `invalid_request` (`baseVersion` too high; moving a completed project; a folder link to
  an item outside Resources or in that folder) / `name_mismatch` (SQLSTATE 22023: delete a space forever
  with another name) / `range_too_large` (calendar: more than 366 days, more than 1000 occurrences of
  a series or 5000 in a request), 429 `too_many_streams` / `rate_limited` (client errors), 500 `internal_error` (anything unrecognised, logged in full), 503 `auth_unavailable` (auth:
  signing keys unavailable, `Retry-After: 10`). URLs the router rejects before any hook (bad escape, too long
  parameter) go through `frameworkErrors` in `buildApp`: auth first (401 / 503), then 400 / 404. Events: an unknown zone (SQLSTATE 22023
  `unknown_timezone`), missing derived instants (`event_fields`) and the CHECKs `events_shape_check`,
  `events_rrule_check`, `events_rrule_until_check` (UNTIL form per `all_day`), `events_exceptions_check`,
  `events_description_check`, `tasks_rrule_until_check` (a task's UNTIL is a date) are 400
  `invalid_request`.
- Env vars (see `.env.example`): `OIDC_ISSUER` (required, http(s), the exact `iss`, no trailing slash), `WEB_BASE_URL` (required, http(s), no trailing slash; invite links), `OIDC_AUDIENCE` (default `organizer`),
  `OIDC_CLIENT_ID` (default `organizer`), `JWT_CLOCK_TOLERANCE_SEC` (default 30), `PORT`, `HOST`, `MIN_CLIENT_VERSION_IOS`,
  `MIN_CLIENT_VERSION_ANDROID`, `LATEST_CLIENT_VERSION_IOS`, `LATEST_CLIENT_VERSION_ANDROID` (each `x.y.z`,
  default `0.0.0`, `LATEST_*` not below `MIN_*`; checked at startup), `APP_VERSION` (default `dev`, ≤ 64; the image
  sets the git SHA), `SHUTDOWN_TIMEOUT_MS` (default 20000: after a signal, if `app.close()` has not finished,
  log an error and exit 1; collab has the same two; compose `stop_grace_period` is 30 s). The JWKS URL
  comes from OIDC discovery at startup; startup fails if discovery fails.
- Keycloak: client `organizer` needs an Audience mapper adding `organizer` to the access token's `aud`; without it
  every request gets 401. `azp` must be `organizer`; RS256 only; `typ`, if present, must be `Bearer`; client role
  `user` required (403 `no_access`). The whole client checklist (public client, PKCE S256, redirect URIs, rotation):
  `docs/deploy/keycloak-organizer-client.md`.
- Offline sessions (ADR-027): the web requests `openid profile email offline_access` (`OIDC_SCOPE`,
  `@organizer/shared` `oidc.ts`, also for the future mobile app), so its refresh token is an offline
  token (lifetime: realm Offline Session Idle / Max, not the SSO session); refresh only through the
  token endpoint; `invalid_grant` still shows "Session expired". Without `offline_access` granted the
  normal refresh token is used (one console warning). Sign out revokes the refresh token
  (`revokeRefreshToken`, `token_type_hint=refresh_token`; a failure only leaves a note) before
  end-session; switch account and account deletion revoke too; "Sign out everywhere" (Settings →
  Account) revokes this device and opens the account console's Applications page (no admin-free API
  for the other devices). Access tokens are unchanged (API: same `aud`, `azp`, roles). Checklist:
  `docs/deploy/keycloak-organizer-client.md` "Offline sessions".
- Token verification (`createAccessTokenVerifier`, `discoverJwksUri`, `toAuthUser`) lives in `@organizer/auth`
  (no Fastify, reusable by `apps/collab`); the Fastify plugin is `apps/api/src/plugins/auth.ts`.
- Tests mint tokens locally (`apps/api/src/auth.test.ts`): RSA keys from jose `generateKeyPair`, a local JWKS
  passed to `buildApp({ keySet })`, tokens signed with `SignJWT` (with `resource_access: { organizer: {
roles: ['user'] } }`); no network.

