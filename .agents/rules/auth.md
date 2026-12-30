---
trigger: model_decision
description: Summary of API authentication, authorization, and link to the full auth-reference skill.
---

## Auth (Summary)

Every API route requires a valid Keycloak access token (`Authorization: Bearer <token>`, header only). Roles (owner, editor, viewer) are enforced in the database, never only in the client. Lists use `?limit` (1–100) and `?cursor`, `PATCH` uses `baseVersion`, and errors return `{"error": code}` keyed on SQLSTATE + constraint name.

The full API auth, route, live-update (SSE), error-code, env-var, and Keycloak reference has been split into the [`auth-reference`](../skills/auth-reference/SKILL.md) skill under `.agents/skills/auth-reference/references/`:

- `01-token-auth-and-spaces.md` — Token verification, `resolveUser`, `/api/me`, space routes
- `02-content-items-and-views.md` — Content, occurrences, type change/Send, calendar, agenda, activity, tasks, routines
- `03-para-links-history-and-trash.md` — PARA, links, history, archive, Inbox, search, lists, trash
- `04-concurrency-live-errors-and-keycloak.md` — Concurrency, roles, live updates, errors, env vars, Keycloak, tests
