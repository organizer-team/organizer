# Keycloak: the `organizer` client (web sign-in)

Checklist for the shared Keycloak (realm `myapps`). Sergey applies it; the code does not change
Keycloak. Ticked entries are configured and verified in production (2026-12-24: a manual sign-in against
`https://auth.zettelkast.com/realms/myapps` passed with Google and GitHub, reload, second tab, sign-out in
all tabs, deep link return, silent refresh); the others are not recorded yet.

Needed by the web sign-in (Authorization Code + PKCE, `apps/web`) and by the API's role check (403 `no_access` without the client role `user`).

## Client `organizer` (Clients → organizer)

- [ ] **Client authentication: Off** (public client; the SPA holds no secret).
- [ ] **Standard flow: On.** **Implicit flow: Off.** **Direct access grants: Off.**
      (Service accounts, OAuth device grant, CIBA: Off.)
- [ ] **Advanced → Proof Key for Code Exchange Code Challenge Method: S256** (PKCE required).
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
- [ ] **Audience mapper** adding `organizer` to the access token's `aud` (exists, decision 10;
      without it every API request is 401).
- [x] **Client role `user`** (Clients → organizer → Roles → Create role `user`).
- [x] **Realm settings → User registration → Default roles** (`default-roles-myapps`): add the client
      role `organizer` / `user`. Everyone gets it, existing users too (through the composite default
      role). Without it the API answers 403 `{"error":"no_access"}` and the web shows "No access".
      The role arrives in the access token as `resource_access.organizer.roles` (the default
      "roles" client scope with its "client roles" mapper must stay assigned to the client).

## Realm `myapps` (Realm settings → Tokens / Sessions)

- [ ] **Revoke Refresh Token: On**, **Refresh Token Max Reuse: 0** (refresh-token rotation). Note:
      this is realm-wide and already on for finance-tracker. The web app refreshes in exactly one tab
      at a time (Web Lock), so a rotated token is never reused.
- [ ] **Access Token Lifespan: 300 s** (5 minutes). The web app renews about 60 s before expiry.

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
