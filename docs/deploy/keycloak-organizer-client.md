# Keycloak: the `organizer` client (web sign-in)

Checklist for the shared Keycloak (realm `myapps`), applied by a realm administrator; the code does
not change Keycloak. Each entry says what to check and where to click (all entries verified
2026-12-26; 2026-12-24: a manual sign-in against `https://auth.zettelkast.com/realms/myapps` passed
with Google and GitHub, reload, second tab, sign-out in all tabs, deep link return, silent refresh).
The deploy runbook
([`runbook.md`](runbook.md), first deploy step 2) points here.

Needed by the web sign-in (Authorization Code + PKCE, `apps/web`) and by the API's role check (403 `no_access` without the client role `user`).

## Client `organizer` (Clients → organizer)

- [x] **Client authentication: Off** (public client; the SPA holds no secret).
      Check: Clients → `organizer` → tab **Settings** → section **Capability config** → the
      **Client authentication** switch is Off (and there is no **Credentials** tab).
- [x] **Standard flow: On.** **Implicit flow: Off.** **Direct access grants: Off.**
      (Service accounts, OAuth device grant, CIBA: Off.)
      Check: Clients → `organizer` → **Settings** → **Capability config** → **Authentication flow**:
      only **Standard flow** ticked; **Direct access grants**, **Implicit flow**, **Service accounts
      roles**, **OAuth 2.0 Device Authorization Grant** and **OIDC CIBA Grant** unticked.
- [x] **PKCE Method: S256** (PKCE required).
      Check: Clients → `organizer` → tab **Settings** → section **Capability config** → **PKCE Method**
      shows `S256` (not empty, not `plain`); Save if changed. (Keycloak 26 moved this field from
      Advanced → Advanced settings to Capability config.) Test: an authorization request without `code_challenge` gets Keycloak's
      error page "Missing parameter: code_challenge_method".
- [x] **Valid redirect URIs** exactly:
  - `https://organizer.zettelkast.com/auth/callback`
  - `http://localhost:5173/auth/callback`
  - `organizer://auth/callback` (mobile)
- [x] **Valid post logout redirect URIs** exactly:
  - `https://organizer.zettelkast.com/`
  - `http://localhost:5173/`
  - `organizer://auth/logout` (mobile; a bare `organizer://` is rejected by Keycloak)
- [x] **Web origins** exactly (no `*`, no `+`):
  - `https://organizer.zettelkast.com`
  - `http://localhost:5173`
- [x] **Audience mapper** adding `organizer` to the access token's `aud` (exists, decision 10;
      without it every API request is 401).
      Check: Clients → `organizer` → tab **Client scopes** → `organizer-dedicated` → tab **Mappers**:
      a mapper of type **Audience** with **Included Client Audience** `organizer`, **Add to access
      token** On (**Add to ID token** may be Off). Test: Client scopes → **Evaluate** → pick a user →
      **Generated access token** has `"aud"` containing `organizer`.
- [x] **Client role `user`** (Clients → organizer → Roles → Create role `user`).
- [x] **Realm settings → User registration → Default roles** (`default-roles-myapps`): add the client
      role `organizer` / `user`. Everyone gets it, existing users too (through the composite default
      role). Without it the API answers 403 `{"error":"no_access"}` and the web shows "No access".
      The role arrives in the access token as `resource_access.organizer.roles` (the default
      "roles" client scope with its "client roles" mapper must stay assigned to the client).

## Realm `myapps` (Realm settings → Tokens / Sessions)

- [x] **Revoke Refresh Token: On**, **Refresh Token Max Reuse: 0** (refresh-token rotation). Note:
      this is realm-wide, so it applies to the other apps on the realm too. The web app refreshes in exactly one tab
      at a time (Web Lock), so a rotated token is never reused.
      Check: Realm settings → tab **Tokens** → section **Refresh tokens** → **Revoke Refresh Token**
      On and **Refresh Token Max Reuse** `0`.
- [x] **Access Token Lifespan: 300 s** (5 minutes). The web app renews about 60 s before expiry.
      Check: Realm settings → **Tokens** → section **Access tokens** → **Access Token Lifespan**
      `5 Minutes`; and Clients → `organizer` → **Advanced** → **Advanced settings** → **Access Token
      Lifespan** is empty ("Inherits from realm settings"), so no client override.
- [x] **Session lifetimes** (no value is prescribed; record what is set): Realm settings → tab
      **Sessions** → **SSO Session Idle** and **SSO Session Max** (they bound how long a refresh keeps
      working; the web signs in again after that). Clients → `organizer` → **Advanced** → **Advanced
      settings**: **Client Session Idle** / **Client Session Max** empty (inherit) unless decided
      otherwise.
      Recorded 2026-12-26: SSO Session Idle 30 min, SSO Session Max 10 h (realm values, shared with
      the other apps on the realm); client overrides empty.

## Offline sessions

The web client requests the scope `openid profile email offline_access`, so its refresh token is an
**offline token** bound to an offline session (ADR-027 in `docs/architecture/decisions.md`). Its lifetime
comes from the realm's Offline Session Idle / Offline Session Max, not from SSO Session Idle / Max, so
a user stays signed in after a long time without activity. Sign-out revokes the token at
`<issuer>/protocol/openid-connect/revoke`.

- [x] **Client scope `offline_access` assigned to the client as Optional.**
      Where: Clients → `organizer` → tab **Client scopes** → **Add client scope** → tick
      `offline_access` → **Add** → **Optional** (if it is already listed, its **Assigned type**
      column must read `Optional`).
      Check: the list on that tab shows `offline_access` with assigned type `Optional`.
- [x] **Users of organizer have the realm role `offline_access`.** Normally it is a composite of the
      default roles; otherwise add it there (or grant it to the users of organizer).
      Where: Realm settings → tab **User registration** → **Default roles** (`default-roles-myapps`)
      → **Assign role** → filter by realm roles → `offline_access` → **Assign**.
      Check: Clients → `organizer` → tab **Client scopes** → sub-tab **Evaluate** → **Users**: pick a
      user → **Scope parameter**: add `offline_access` → **Generated access token**: `"scope"` contains
      `offline_access` (and `aud` still contains `organizer`, `resource_access.organizer.roles` still
      contains `user`).
- [x] **Offline Session Idle: 30 days**. A refresh within that time keeps the offline
      session alive; the web refreshes about every 5 minutes while open.
      Where: Realm settings → tab **Sessions** → section **Offline session settings** → **Offline
      Session Idle** `30 Days` → **Save**.
      Check: the field reads `30 Days` after reloading the page.
- [x] **Offline Session Max Limited: On**, **Offline Session Max: 90 days**: the longest an
      offline session lives, whatever the activity; then the user signs in again.
      Where: Realm settings → tab **Sessions** → section **Offline session settings** → switch
      **Offline Session Max Limited** On → **Offline Session Max** `90 Days` → **Save**.
      Check: both values remain after reloading the page.
      Note: Offline Session Idle and Offline Session Max apply only to offline sessions, that is to
      clients that request `offline_access`; SSO Session Idle / Max are not changed by this section.
      Clients → `organizer` → **Advanced** → **Advanced settings**: **Client Offline Session Idle** /
      **Client Offline Session Max** stay empty (inherit the realm values).
      Confirmed by the realm administrator 2026-12-27 (these four boxes; Evaluate showed
      `offline_access` in `scope`).
- [x] **Sign-out revokes only this device's offline session.** Verified on the production realm
      2026-12-27: with two browsers signed in with offline tokens, signing out in one (revoke +
      end-session) did not affect the other.
- [x] **Where a user sees and revokes organizer's offline sessions:** the account console
      `<issuer>/account/` → **Applications** (`<issuer>/account/applications`; the user signs in to
      the account console first): Organizer is listed as "Internal, Offline access"; **End
      application session** revokes its offline sessions on every device. The web
      app's Settings → Account → **Sign out everywhere** opens this page. (**Device activity** lists
      SSO sessions, not offline tokens.) Administrators: Users → the user → tab **Sessions** shows
      offline sessions too (type `Offline`), each with **Sign out**.
      Check: after a sign-in to Organizer, the Applications page lists Organizer with offline
      access; after **End application session**, Organizer's next refresh fails and it shows
      "Session expired". Verified 2026-12-27: the page and the Organizer entry with offline access
      are shown as described.
- [x] **Check after applying:** sign in to Organizer, then in the browser devtools the stored user
      (localStorage `oidc.user:…`) has `scope` containing `offline_access` (without it the app logs
      once "offline_access was not granted" in the console and works with the SSO session's
      lifetime). Sign out → the network log shows a `POST …/protocol/openid-connect/revoke` (200)
      before the end-session redirect.

Rollout order: the client works in both orders. Deployed before the Keycloak changes, Keycloak does
not grant `offline_access` (the client scope is not assigned), the token keeps the normal refresh
token and only a console warning is logged. Recommended: apply this section in Keycloak first, then
deploy, so every sign-in after the deploy gets an offline token at once. Users signed in before the
deploy keep their normal refresh token until they sign in again.

## Identity providers (`kc_idp_hint`)

The sign-in screen sends `kc_idp_hint=google` or `kc_idp_hint=github`, so the identity provider aliases
must be exactly `google` and `github` (Identity providers → alias). Sign-in with both passed on
2026-12-24. Another alias makes Keycloak show its own login page instead of going straight to the provider.

## Not needed

- No client secret, no BFF, no cookies for auth: the SPA sends Bearer tokens to the API, SSE and collab.
- The end-to-end tests (Playwright, port 4173) mock Keycloak; no redirect URI for port 4173 is needed
  unless someone runs the built app against the real Keycloak on that port (then add
  `http://localhost:4173/auth/callback`, `http://localhost:4173/` and the origin temporarily).

## Check after applying

1. `http://localhost:5173` → "Continue with Google" → Google → back in Organizer, signed in.
2. The access token (browser devtools, localStorage `oidc.user:…`) has `aud` containing `organizer`,
   `azp` `organizer` and `resource_access.organizer.roles` containing `user`.
3. Sign out → Keycloak's end-session → back at `/`, then the sign-in screen.

## Troubleshooting

**403 `{"error":"no_access"}`** (the web shows "No access"): the access token has no client role `user`.

1. The role `user` exists on the client (Clients → organizer → Roles).
2. It is in the default roles (Realm settings → User registration → Default roles).
3. It arrives in the token: Clients → organizer → Client scopes → Evaluate → choose the user → Generated
   access token contains `user` in `resource_access.organizer.roles`.
4. Then sign out and in again: a token issued before the change has no role.
