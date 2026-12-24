# Organizer

A website and mobile app for keeping notes and task lists, organised by PARA
([`docs/architecture/para-model.md`](docs/architecture/para-model.md)): a space holds projects, areas, folders
(Resources) and items (documents, tasks and events); every item lives in the Inbox or in Resources, and projects,
areas and folders link items. Every change to any of them is kept in a version history. Data lives in
PostgreSQL, where access is granted per space by role (owner, editor, viewer) and enforced by Row Level
Security. Documents are block documents co-edited in real time; the other kinds are not co-edited. It will run on the domain
zettelkast.com: the app at organizer.zettelkast.com, sign-in through Keycloak at auth.zettelkast.com
(already in use; the app itself is not deployed yet).

The repository holds the database design, the API and the co-editing server with their shared packages
(implemented), and the clients: the web client has its shell (tokens, navigation, Storybook; no data yet) and the mobile app a placeholder.

## Stack

- TypeScript monorepo with pnpm workspaces.
- API: Fastify 5 + Zod; database access through Kysely over hand-written SQL.
- Co-editing: BlockNote + Yjs through a separate Hocuspocus server.
- Live updates: PostgreSQL NOTIFY → API → Server-Sent Events.
- Sign-in: the shared Keycloak (realm `myapps`), PKCE on web and mobile.
- Web (planned): React + Vite, Tailwind + shadcn/ui. Mobile (planned): Expo (React Native), NativeWind, editor in a WebView.
- Hosting: the existing Hetzner host: own PostgreSQL 16 container, Docker Compose, the existing Caddy; EAS Build for
  the apps.

## Repository layout

```text
apps/api         Fastify REST API + SSE
apps/collab      Hocuspocus co-editing server
apps/web         React + Vite web client (shell, no data yet)
apps/mobile      Expo app (placeholder, not initialised)
packages/shared  Zod schemas and types of the API
packages/editor  BlockNote schema and Yjs/block helpers (editor page not built yet)
packages/auth    access-token verification (API and collab)
packages/db      Kysely database types (generated) and connection
packages/rules   repeat rules, recurrence and time zones
db/              schema.sql, tests.sql, run.sh (database checks)
docs/            data model, architecture, decision logs
prototypes/      standalone prototypes, each with its own pnpm workspace (not part of this workspace)
```

Planned layout: [`docs/architecture/README.md`, Repository layout](docs/architecture/README.md#repository-layout).

## Prerequisites

- Node.js 22.9 or later (see `.nvmrc`).
- pnpm 12.28 (`corepack enable`, or `npx -y pnpm@12.28.0 <args>`).
- For the database checks: PostgreSQL 16 with `psql` and a superuser, or Docker with the `postgres:16` image
  (see [`db/README.md`](db/README.md)).

## Install and checks

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm format:check
pnpm test       # Vitest in every package with tests; database tests need DB_TEST_ADMIN_URL
pnpm db:test    # needs PostgreSQL, see db/README.md
```

## Documentation

- [`docs/architecture/`](docs/architecture/README.md): stack, architecture and decisions ADR-006 onwards.
- [`docs/database/`](docs/database/README.md): data model; [`db/schema.sql`](db/schema.sql) is the source
  of truth.
- [`CHANGELOG.md`](CHANGELOG.md): what changed, newest first.
- [`CLAUDE.md`](CLAUDE.md): working rules for this repository.
