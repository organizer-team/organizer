# Organizer

A website and mobile app for keeping notes and task lists. Every item is one of four entities: area, document,
task or event, and every change to any of them is kept in a version history. Data lives in PostgreSQL, where
access is granted per space by role (owner, editor, viewer) and enforced by Row Level Security. Documents are
block documents co-edited in real time; tasks, events and areas are not co-edited. It will run on the domain
zettelkast.com: the app at organizer.zettelkast.com, sign-in through Keycloak at auth.zettelkast.com (neither
is used in code yet).

The repository holds the database design and a pnpm monorepo skeleton; the apps contain no application code yet.

## Stack (planned)

- TypeScript monorepo with pnpm workspaces.
- API: Fastify 5 + Zod; database access through Kysely over hand-written SQL.
- Co-editing: BlockNote + Yjs through a separate Hocuspocus server.
- Live updates for tasks, events and areas: PostgreSQL NOTIFY → API → Server-Sent Events.
- Sign-in: the shared Keycloak (realm `myapps`), PKCE on web and mobile.
- Web: React + Vite, Tailwind + shadcn/ui. Mobile: Expo (React Native), NativeWind, editor in a WebView.
- Hosting: the existing Hetzner host: own PostgreSQL 16 container, Docker Compose, the existing Caddy; EAS Build for
  the apps.

## Repository layout

```text
apps/api         Fastify REST API + SSE (skeleton)
apps/collab      Hocuspocus server (skeleton)
apps/web         React + Vite web client (skeleton)
apps/mobile      Expo app (placeholder, not initialised)
packages/shared  Zod schemas, types, API client (skeleton)
packages/editor  BlockNote + Hocuspocus editor page (skeleton)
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
pnpm test       # no tests yet; exits 0
pnpm db:test    # needs PostgreSQL, see db/README.md
```

## Documentation

- [`docs/architecture/`](docs/architecture/README.md): stack, architecture and decisions ADR-006 onwards.
- [`docs/database/`](docs/database/README.md): data model; [`db/schema.sql`](db/schema.sql) is the source
  of truth.
- [`CHANGELOG.md`](CHANGELOG.md): what changed, newest first.
- [`CLAUDE.md`](CLAUDE.md): working rules for this repository.
