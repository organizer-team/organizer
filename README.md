# Organizer

A website and mobile app for keeping notes and task lists. Every item is one of four entities: area, document,
task or event, and every change to any of them is kept in a version history. Data lives in PostgreSQL, where
access is granted per space by role (owner, editor, viewer) and enforced by Row Level Security. Documents are
block documents co-edited in real time; tasks, events and areas are not co-edited.

No application code exists yet; the repository holds only the design.

## Stack (planned)

- TypeScript monorepo with pnpm workspaces.
- API: Fastify 5 + Zod; database access through Kysely over hand-written SQL.
- Co-editing: BlockNote + Yjs through a separate Hocuspocus server.
- Live updates for tasks, events and areas: PostgreSQL NOTIFY → API → Server-Sent Events.
- Sign-in: the shared Keycloak (realm `myapps`), PKCE on web and mobile.
- Web: React + Vite, Tailwind + shadcn/ui. Mobile: Expo (React Native), NativeWind, editor in a WebView.
- Hosting: the existing Hetzner host: own PostgreSQL 16 container, Docker Compose, the existing Caddy; EAS Build for
  the apps.

## Repository layout (planned)

```text
apps/web        React + Vite web client
apps/mobile     Expo app
apps/api        Fastify REST API + SSE
apps/collab     Hocuspocus server
packages/db     Kysely instance, generated types, transaction helper with app.user_id
packages/shared Zod schemas, types, API client, query hooks, design tokens
packages/editor BlockNote + Hocuspocus provider page (embedded on the web, loaded in a WebView)
db/migrations   0001_schema.sql (today's schema.sql), then additive files
deploy/         docker-compose, Caddy snippet, backup configuration
```

Source of truth: [`docs/architecture/README.md`, Repository layout](docs/architecture/README.md#repository-layout).

## Documentation

- [`docs/architecture/`](docs/architecture/README.md): stack, architecture and decisions ADR-006 onwards.
- [`docs/database/`](docs/database/README.md): data model; [`schema.sql`](docs/database/schema.sql) is the source
  of truth.
- [`CHANGELOG.md`](CHANGELOG.md): what changed, newest first.
- [`CLAUDE.md`](CLAUDE.md): working rules for this repository.
