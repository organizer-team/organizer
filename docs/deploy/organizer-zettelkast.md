# Deploy organizer.zettelkast.com

The procedure (first deploy, regular deploy, rollback, backups, monitoring) is in
[`runbook.md`](runbook.md); this page keeps the recorded server facts. The
hosting decision is ADR-014 in [`../architecture/decisions.md`](../architecture/decisions.md).

## On the shared server (`<server-ip>`, see the GitHub environment `production` secrets)

- DNS: an A record `organizer` pointing at the server, not proxied by a CDN (Caddy issues the
  certificate).
- CAA records: `issue letsencrypt.org` and `issue sectigo.com`.
- Caddy: a site file installed with `caddy-site install`.
- Containers: on the Docker network `edge`.
- If the web sends forms to Keycloak, its CSP `form-action` must include `https://auth.zettelkast.com`
  (see the CSP example in [`apps/web/README.md`](../../apps/web/README.md)).

## Shared theme (optional)

Another app on the same domain sets a theme cookie (`blue`, `light` or `dark`) for
`zettelkast.com`, so organizer's pages can read it if a shared theme is wanted.
