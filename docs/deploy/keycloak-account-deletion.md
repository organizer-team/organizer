# Deploy checklist: Keycloak account deletion

Status: **to confirm on the real realm before release.** The steps follow Keycloak 26's documented and
source behaviour (ADR-025 in [`../architecture/decisions.md`](../architecture/decisions.md), para-model
i.8); none of them has been tried on realm `myapps` yet.

Account deletion has two steps. `DELETE /api/me` deletes the Organizer data (one transaction,
`delete_account`). The client then drops only its own tokens (no RP-initiated logout: the Keycloak
session must stay alive) and starts an auth request with `kc_action=delete_account`, so the user
confirms the deletion of the Keycloak user on Keycloak's own page. The API holds no Keycloak admin
secret.

## Realm `myapps`

1. Authentication → Required actions: enable **Delete Account** (`delete_account`).
2. Realm settings → User registration → Default roles: add the client role **`account` →
   `delete-account`**, so every user (existing and new) may delete their own account.
   Side effect (accepted): on the shared realm, users of every app (such as finance-tracker) can then
   delete their Keycloak account from the account console, which removes their sign-in for every app.

## Client `organizer`

3. Valid redirect URIs: add the Organizer **kc_action return page** of each client (web URL and the
   mobile redirect), the page that handles `kc_action_status=cancelled|error`.

## Check on the real realm

- `kc_action=delete_account` shows Keycloak's "Delete account" confirmation (Keycloak may first ask the
  user to sign in again: maximum authentication age for application-initiated actions).
- Confirm: Keycloak deletes the user and shows its own "account deleted" page, with no redirect back.
- Cancel: Keycloak redirects to the return page with `kc_action_status=cancelled`; an error gives
  `kc_action_status=error`. The page says "Your sign-in account was not deleted" and never claims success.
- Signing in again with the deleted account's still existing Keycloak user: the API answers 403
  `{"error":"account_deleted"}`; with a new Keycloak user (new `sub`) a new Organizer account is created.
