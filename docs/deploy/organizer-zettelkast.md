# Deploy organizer.zettelkast.com

**Not done yet, for a later deploy task.** These are recorded facts, not a complete procedure. The
hosting decision is ADR-014 in [`../architecture/decisions.md`](../architecture/decisions.md).

## On the shared server (2.28.108.199)

- Cloudflare: an A record `organizer` set to **DNS only** (never proxied, because Caddy issues the
  certificate).
- CAA records: `issue letsencrypt.org` and `issue sectigo.com`.
- Caddy: a site file installed with `caddy-site install`.
- Containers: on the Docker network `edge`.
- If the web sends forms to Keycloak, its CSP `form-action` must include `https://auth.zettelkast.com`
  (see the CSP example in [`apps/web/README.md`](../../apps/web/README.md)).

## Shared theme (optional)

Finance Tracker sets the cookie `ft_theme` (`blue`, `light` or `dark`) for the domain
`zettelkast.com`, so organizer's pages can read it if a shared theme is wanted.
