---
name: auth-reference
description: Detailed reference for API authentication, Keycloak OIDC, space/content/PARA/link/history/archive/inbox/search/trash routes, live updates (SSE), error codes, and env vars.
---

# Auth & API Reference

Use the reference files below when working on authentication, API routes, permissions, live updates, errors, or Keycloak configuration. Each file preserves the exact content split from `CLAUDE.md` (`## Auth`).

## Table of Contents

1. [01-token-auth-and-spaces.md](references/01-token-auth-and-spaces.md) — Bearer token verification, `resolveUser`, `/api/me`, and space routes.
2. [02-content-items-and-views.md](references/02-content-items-and-views.md) — Content routes, occurrences/series, type change & Send, calendar, agenda, activity, tasks view, and routine routes.
3. [03-para-links-history-and-trash.md](references/03-para-links-history-and-trash.md) — PARA routes, link routes, revision history, archive routes, Inbox entry routes & Web Inbox, search routes, list pagination, and trash routes.
4. [04-concurrency-live-errors-and-keycloak.md](references/04-concurrency-live-errors-and-keycloak.md) — `PATCH` / `baseVersion`, fractional-index positions, roles, SSE live updates, Web outside the Inbox, error codes, env vars, Keycloak, offline sessions, and auth tests.
