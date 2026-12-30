# Token Auth, Users, and Space Routes

## Auth

- Every API route needs a valid Keycloak access token (`Authorization: Bearer <token>`, header only); the verified
  identity is resolved to our user (see the flow below). Mark a route public with `config: { public: true }` (only `GET /health`,
  `GET /health/ready`, their aliases `GET /api/health` and `GET /api/health/ready` (bodies `{ status, version }`; HEAD answers each of them like GET without a body, in collab too,
  `version` = `APP_VERSION`), `GET /api/client-config` and `POST /api/client-errors` so far). Failures get 401, `WWW-Authenticate: Bearer error="invalid_token"`, body `{"error":"unauthorized"}`.
  When the signing keys cannot be fetched (Keycloak unreachable, timeout, bad JWKS response; `@organizer/auth`
  `createKeySet`, `AccessTokenError` reason `unavailable`) the answer is 503 `{"error":"auth_unavailable"}` with
  `Retry-After: 10` (logged at error); a token whose key was fetched before keeps working (the last fetched
  key set is the fallback when a refetch fails).
  The token must carry the client role `user` of client `organizer` (`resource_access.<OIDC_CLIENT_ID>.roles`
  contains `user`; Keycloak: in `default-roles-myapps`, `docs/deploy/keycloak-organizer-client.md`),
  checked last by `@organizer/auth` (reason `no_access`, `NO_ACCESS`): a valid token without it gets 403
  `{"error":"no_access"}` (not 401, no `WWW-Authenticate`, no user resolved); collab rejects the connect with `no_access`.
  Unknown routes get 401 without a token and 404 `{"error":"not_found"}` with one. `request.user` is `{ id, sub } | null` (null on public routes); protected handlers narrow it.
- Flow: verify the token → `resolveUser` (as `organizer_auth`: select by `keycloak_sub`; if missing or email/name changed, `insert … on conflict (keycloak_sub) do update … where distinct`, then select). The insert's triggers create the personal space and the owner membership; concurrent first sign-ins end with one user. Only when the select misses, `account_deleted(sub)` (`organizer_auth` only) is asked: a deleted account's sub gets 403 `{"error":"account_deleted"}` and nothing is created (also when the insert races the deletion: trigger `t0_deleted`, 42501). The sign-in refreshes `email`, `email_verified`, `idp_name` and `avatar_url` (the `picture` claim read by `@organizer/auth` `avatarUrlOf`: a string starting `https://`, ≤ 2048 characters, printable ASCII only (U+0021–U+007E), a URL with a host and no user or password; anything else, or no claim, stores null), never `display_name`. A token without `email` gets 403 `{"error":"missing_email"}`; other `UserForbiddenError` reasons 403 `{"error":"forbidden"}`. `users.email_verified` is stored from the
  `email_verified` claim on every sign-in (missing = false); accepting an invite needs a verified email
  (`inspect_invite` / `accept_invite` raise `email_not_verified`, SQLSTATE 42501: 403). Any unexpected error answers 500 `{"error":"internal_error"}` (details only in the log).
- Routes: `GET /api/me` → `{ id, name, displayName, customName, email, emailVerified, avatarUrl,
preferences: { theme, weekStart, style }, personalSpaceId }` (`name` = `displayName` = the shown name,
  `customName` the name set in Organizer or null; preferences from `users.settings`, Zod defaults
  `system`, `monday`, `calm`); `PATCH /api/me` `{ displayName?: string | null, preferences?: { theme?:
system|light|dark, weekStart?: monday|sunday|saturday, style?: calm|vivid } }` → Me (last write wins, no `baseVersion`;
  preferences merged key by key; notifies nothing; `organizer_app` may UPDATE only `display_name` and
  `settings` of its own live row, `users_update`; a request that raced its own deletion gets 403
  `account_deleted`); `GET /api/me/deletion-check` → `{ blockedBy: [{ id, name }] }` (live shared
  spaces where I am the only owner); `DELETE /api/me` `{ confirmEmail }` → 204 (`confirmEmail` compared
  case-insensitively, no trim, else 400 `{ error: "email_mismatch" }`; a second, concurrent deletion
  403 `account_deleted`; 409 `{ error: "sole_owner", spaces: [{ id,
name }] }`; `delete_account` in one transaction: deletes the trashed shared spaces I alone own, leaves
  every shared space (former member rows; `member.deleted`; invites stay; those I accepted lose their
  `email` (null, CHECK `space_invites_email_present`: only an accepted invite may), pending invites others
  sent to my email are untouched; the spaces of those accepted invites are locked first), trashes my
  personal space (`space.deleted`), clears me from `unversioned_contributor_ids`, records my sub in
  `deleted_accounts` and anonymises my row). Client flow after the 204 (ADR-025): the client drops only
  its own tokens (no RP-initiated logout) and starts an auth request with `kc_action=delete_account`;
  Keycloak's own page confirms and deletes the Keycloak user (success: Keycloak's page, no redirect); the
  Organizer kc_action return page handles `kc_action_status=cancelled|error` ("Your sign-in account was
  not deleted", never success); deploy checklist `docs/deploy/keycloak-account-deletion.md`.
  `GET /api/client-config` (public) → `{ minVersion: { ios, android }, latestVersion: { ios, android } }`
  (CE-07, from the env); `POST /api/client-errors` (public; a valid Bearer token, if any, adds the user id;
  any auth failure is ignored) `{ route, message, stack?, version, userAgent }` (Zod `ClientErrorReport`, strict,
  stack ≤ 8 KB, body ≤ 16 KB else 413) → 204, logged at `warn` as `clientError` with `userId?`, `ip`; never
  document content; 20 per minute per IP and per user (in memory, per process) else 429 `rate_limited`;
  the web reports route-boundary errors, `error` and `unhandledrejection` (deduplicated, ≤ 10 per page
  session). `trustProxy` is `['loopback','uniquelocal']` (the shared Caddy reaches the API over Docker);
  `GET /api/spaces` → `{ spaces: [{ id, name, role, isPersonal, version, memberCount }] }` (Zod `SpaceListEntry`; spaces visible by RLS; `isPersonal` means my own personal space;
  `version` is the `baseVersion` of a rename; `memberCount` the current members, counted under RLS).
- Space routes (`apps/api/src/routes/spaces.ts`, shapes in `@organizer/shared`): `POST /api/spaces` `{ name }` → 201
  SpaceSummary; `PATCH /api/spaces/:id` `{ name, baseVersion }` → 200 (E2 like every PATCH: missing `baseVersion` 400, too high 422,
  the name changed since 409 `conflict` with `current` (SpaceSummary) and `conflictingFields: ["name"]`; SpaceSummary has `version`); `DELETE /api/spaces/:id` → 204 (soft: to the trash);
  `POST /api/spaces/:id/restore` → 200 SpaceSummary (owner; the only space route that reaches a trashed space);
  `GET …/:id/members` → `{ members: [{ userId, name, email, avatarUrl, role }] }` (`?former=true`: the former members
  `{ members: [{ userId, name, email, avatarUrl, leftAt }] }`, newest first; a deleted account has
  the name "Deleted user" and `email` null; `former` not `true`/`false` 400); `PATCH …/members/:userId` `{ role }` → 200 Member;
  `DELETE …/members/:userId` → 204; `POST …/invites` `{ email, role: editor|viewer }` → 201 `{ id, email, role, expiresAt, url }`
  (`url` = `${WEB_BASE_URL}/invite/<token>`, shown once; only the sha256 is stored, 7 days, single use);
  `GET …/invites?status=&limit=&cursor=` (owner) → paginated
  `{ items: [{ id, email, role, status, createdAt, createdBy, expiresAt, acceptedAt?, acceptedBy?, revokedAt? }], nextCursor }`
  (`email` null only for a used invite whose acceptor deleted the account)
  (para-model i.10), every invite, newest first (`createdAt desc, id desc`); `status` a comma list of
  `pending|used|expired|revoked` (derived: revoked > used > expired > pending; absent: all);
  `DELETE …/invites/:inviteId` (owner) → 200 the now revoked Invite (`revoke_invite` sets `revoked_at`, the
  row stays; 409 `invite_used` / `invite_revoked`, unknown 404); `GET /api/invites/:token` →
  `{ spaceId, spaceName, inviterName, inviterAvatarUrl, role, expiresAt }` (`inviterName`, `inviterAvatarUrl` null if that account is gone);
  `POST /api/invites/accept` `{ token }` → 200 SpaceSummary. Any token string that is not an `InviteToken`
  is 404 `invite_not_found` on both routes (the router's `maxParamLength` is 1000, `MAX_PARAM_LENGTH` in
  `app.ts`: a longer `:token` segment matches no route: 404 `not_found` with a valid token, 401 without, through
  `frameworkErrors`). The request log redacts
  `/api/invites/<token>` to `/api/invites/[redacted]` (`redactUrl`, req serializer set in `buildApp`). Both through `inspect_invite` / `accept_invite` (security definer, organizer_app only),
  invite first, then the user (D15), in this order: a token that is not an `InviteToken` (checked by the
  API) or no row (also a purged space's) 404 `invite_not_found`; revoked 410 `invite_revoked`; used 410
  `invite_used`; expired 410 `invite_expired`; space trashed 410 `space_deleted`; the invite's email is
  not mine (citext, case-insensitive) 403 `invite_email_mismatch` with `maskedEmail` (first character of
  the local part, `***`, `@domain`; nothing without a local part: `***`); my email not verified 403
  `email_not_verified`; already a member 409 `already_member` with `spaceId`, `spaceName`. No space data
  before every check passed. Accept locks the invite row (`for update`) and its space (`for share`, so a
  concurrent trash is seen: 410 `space_deleted`), re-checks, adds the member
  (a former member row is dropped) and sets `accepted_at`, `accepted_by` in one transaction; a concurrent
  second accept of the token gets 410 `invite_used`; two invites of one user accepted at once: one 200, the
  other 409 `already_member`.
