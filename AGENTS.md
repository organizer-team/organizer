# Organizer

A website for keeping notes (block documents) and task lists, with events and shared spaces. The application code was removed on 2026-11-26 to start again from the database design; the repository now holds that design (`db/`, `docs/`), a pnpm monorepo (`apps/`, `packages/`: the API, the co-editing server and the packages `auth`, `db`, `editor`, `rules`, `shared`, `tokens` are implemented; `apps/web` has the shell with sign-in (PKCE), the user and the spaces, Projects, Areas, the project and area pages, the Tasks view, the task sheet (details, repeat and link editors, quick add), Agenda, Activity (`/s/:spaceId/activity`: feed with filters and undo), Calendar (week, month, day; drag to move and resize), the event panel (recurring scopes), the document page (BlockNote co-editing over collab, version history), Inbox (capture, Type and Ready, File all ready, batch actions), Resources, Archive, Trash, search (palette and results), space settings with members and invites, the invite screen, profile and account deletion, settings section routes (`/settings/profile|appearance|calendar|account|about`), and live updates and `apps/mobile` is a placeholder) and standalone prototypes (`prototypes/`).

## Where to look

- `README.md`: project overview, planned stack and repository layout.
- `docs/database/README.md`: the data model and its key decisions; `db/schema.sql` is the source of truth for tables, triggers and Row Level Security policies.
- `db/`: `schema.sql`, `tests.sql` (database checks) and `run.sh`; see `db/README.md`.
- `docs/database/decisions.md`: the decision log (ADR) behind the data model.
- `docs/database/editor-prototype/`: the block editor and co-editing prototype (BlockNote, Yjs, Hocuspocus).
- `docs/architecture/`: stack and architecture (README) and decisions ADR-006 onwards.
- `CHANGELOG.md`: what changed, newest first.
- `.claude/commands/team.md`: the `/team` workflow (manager, `developer` and `strict-reviewer` subagents).

## Definition of done

1. Every task that changes files ends with a new entry at the top of `CHANGELOG.md`, in its existing format: heading `## YYYY-MM-DD · Title`, the commit line ("Not committed yet." until committed), then **Changes**, **Verified**, **Open**. Newest first; never edit an older entry.
   An entry that only fills in the commit lines of other entries is written with
   `Commit: ships with <branch>.` instead of "Not committed yet." and is never edited again (2026-12-28).
2. The "Done when" part of a task prompt adds conditions and never replaces this rule.
3. The final report quotes the new changelog entry.
4. The final report gives, for each test suite run: the command, its exit status and its whole summary. A suite "passed" only with exit status 0, however its summary reads.

A Stop hook (`.claude/hooks/require-changelog.sh`) stops Claude from finishing while files changed but `CHANGELOG.md` did not.

## Git, shell, Docker

- Never `git stash`. For a temporary check copy files aside, or use a scratch worktree (`git worktree add`, removed afterwards).
- Stage exact paths, never `git add -A` or `git add .`. Commit only when asked; never push unless asked.
- Never `docker … prune`. Never read or commit `.env` files.


## Banned commands

The following commands are denied in `.claude/settings.json` and must never be run:

- `git stash`
- `docker system prune`, `docker image prune`, `docker container prune`, `docker volume prune`, `docker network prune`, `docker builder prune`

## Modular rules & skills

Detailed sections from `CLAUDE.md` live under `.agents/`:

- **Rules** (`.agents/rules/`):
  - [`domain-rules.md`](.agents/rules/domain-rules.md) (`model_decision`) — Domain rules
  - [`schema-changes.md`](.agents/rules/schema-changes.md) (`glob: "db/**"`) — Schema changes
  - [`collab.md`](.agents/rules/collab.md) (`model_decision`) — Collab
  - [`auth.md`](.agents/rules/auth.md) (`model_decision`) — Auth summary & pointer
- **Skills** (`.agents/skills/`):
  - [`auth-reference`](.agents/skills/auth-reference/SKILL.md) — Full Auth & API reference (split under `references/`)
  - [`run-local-api`](.agents/skills/run-local-api/SKILL.md) — Run the API locally
  - [`team`](.agents/skills/team/SKILL.md) — Manager / developer / strict-reviewer workflow

## Conventions

- TypeScript in every app and package.
- Database access through Kysely with types generated from the database (kysely-codegen); no ORM.
- Schema and migrations are hand-written plain SQL (additivity: see Domain rules).
- Every request runs in a transaction as `organizer_app` with `app.user_id` set, so RLS applies; only user resolution (lookup by `keycloak_sub`, first-sign-in insert, claim refresh) runs as `organizer_auth` (ADR-009).
- `organizer_app` cannot update `created_by`, `updated_by`, `deleted_by`, `version`, `created_at`,
  `updated_at` (column-level UPDATE grants on the seven entity tables, L2; 42501); triggers set them. INSERT is column-level too: only the columns the API
  creates with (no `version`, timestamps, `*_by` except `spaces.created_by`, `deleted_at`, `archived_at`,
  `home_changed_at`, or the collab-only document columns). It has no DELETE on them: hard deletes only through
  security definer functions (`delete_forever`, `empty_trash`, `delete_space_forever`, `purge_trash`, account deletion). L4: on INSERT, `created_by` (and `updated_by`) is always
  `app.user_id` when it is set, whatever the insert supplies (`bump_version`); only the sign-up trigger and
  the superuser (no `app.user_id`) keep a supplied `created_by`.
- Handlers touch user data only through `withUserTx(db, request.user.id, (trx) => …)` (`apps/api/src/db/with-user-tx.ts`: `set local role organizer_app`, `set_config('app.user_id', …, true)`, commit or rollback), never through `db` directly.
- The API's database login role is a member of `organizer_app` and `organizer_auth` (`with inherit false`) and has no table privileges of its own. `createDb` sets `statement_timeout` (default 10 s, `statementTimeoutMillis`) on every pooled connection.
- Response shapes are Zod schemas in `@organizer/shared` (`MeResponse`, `SpacesResponse`, …); handlers `.parse()` before sending.
- The host disk is the tight limit; keep images and backups small. The prune ban is in "Git, shell, Docker".

## CI

- Workflow `.github/workflows/ci.yml` ("CI"), run on every pull request and on pushes to `main`.
- Job `checks`: `pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test`.
- Job `db`: `pnpm db:test` against a `postgres:16` service container, through `DB_TEST_ADMIN_URL`.
- Job `web`: installs Chromium, then the token contrast check, web unit tests, the web build, the
  Storybook build and its a11y checks (`test-storybook`) and the Playwright e2e tests (`failOnFlakyTests`).
- Flaky tests fail the build (2026-12-29): Playwright runs in CI with `failOnFlakyTests` (its one retry
  only records the trace; a test that passes only on the retry turns the job red); Vitest has no
  retries (`retry: 0`). Tests wait for observable state (`expect(…)`, `findBy*`, `waitFor`,
  `expect.poll`, a server answer the test releases), never a fixed sleep; a fixed wait only to check
  that something does not happen. Testing Library's wait limit is 5 s (`src/test-setup.ts`) for loaded runners.


## Commands

Run from the repository root. If `pnpm` is missing or broken, `npx -y pnpm@12.28.0 <args>` works on this host.

- Install: `pnpm install`.
- Lint: `pnpm lint`. Typecheck: `pnpm typecheck`. Format: `pnpm format` (check only: `pnpm format:check`).
- Test: `pnpm test` (runs each workspace's `test` script: Vitest in `@organizer/shared`, `@organizer/rules`,
  `@organizer/editor`, `@organizer/api` and `@organizer/collab`). The api and collab database tests need `DB_TEST_ADMIN_URL`
  (superuser, scratch server only); without it they skip with a `WARNING` locally and fail when `CI=true`
  (`dbTestAdminUrl` in `@organizer/db/test-gate`; `SKIP_DB_TESTS=1` opts out, set only in the CI `checks` job,
  whose `db` job runs them). Targeted: `pnpm --filter <pkg> test`.
- Database checks: `pnpm db:test` (or `sh db/run.sh`; builds the schema from `db/migrations` with the runner,
  then `tests.sql`; PostgreSQL 16, superuser via `DB_TEST_ADMIN_URL` or the `PG*` variables; `DATABASE_URL` is ignored; exit status 0 means all checks pass; see `db/README.md`).
- Snapshot check: `pnpm db:check-snapshot` (`db/check-snapshot.sh`, needs `pg_dump`; same connection): exit 0
  only when `db/schema.sql` and the migrations give the same schema dump (owners and privileges included).
- Migrations: `MIGRATION_DATABASE_URL=… pnpm db:migrate` (see "Schema changes"); runner tests (targeted)
  `pnpm --filter @organizer/db test` (database tests, `DB_TEST_ADMIN_URL`); bundle
  `pnpm --filter @organizer/db build:migrate`.
- Recompute event instants: `MAINTENANCE_DATABASE_URL=… pnpm --filter @organizer/api recompute-events [--dry-run]`
  (superuser or table owner, never the API login; after a fix of the instant code or a tzdata update; only
  differing rows are updated, no version; see `docs/deploy/recompute-events.md`).
- Database types: `pnpm db:codegen` regenerates `packages/db/src/types.ts` from `db/schema.sql`; run it after every
  schema change and commit the result (CI fails on drift). Same connection as `pnpm db:test`.
- Editor prototype: see `docs/database/editor-prototype/README.md`.
- Web client (`apps/web`, see `apps/web/README.md`): test (targeted) `pnpm --filter @organizer/web test`, test
  (full) `pnpm test`, build `pnpm --filter @organizer/web build`, dev `pnpm --filter @organizer/web dev`, Storybook
  `pnpm --filter web storybook` (build `build-storybook`, a11y `pnpm --filter @organizer/web test-storybook`),
  end-to-end `pnpm --filter @organizer/web e2e` (Playwright, Chromium: `playwright install chromium` once).
- Tokens (`packages/tokens`, colours for Calm/Vivid × Light/Dark, contrast check in its tests; the pair
  `attention` / `attention-ink` is the warm "needs filing" colour of the In Inbox marker and the area's
  Inbox strip, not a warning): test (targeted)
  `pnpm --filter @organizer/tokens test`; regenerate the committed CSS with `pnpm --filter @organizer/tokens
generate` (a drift test fails otherwise). No raw hex colours in `apps/web/src` (a test greps for them).
- Deploy script tests: `pnpm deploy:test` (`deploy/tests/run.sh`, plain bash with fakes on PATH; shellcheck
  via `docker run --rm -v "$PWD:/mnt" -w /mnt koalaman/shellcheck:v0.11.0 -x <scripts>`); in CI (job `checks`).
- Deploy (`deploy/`, `docs/deploy/runbook.md`): image build `docker build -f apps/<api|collab|web>/Dockerfile
--build-arg GIT_SHA=<sha> .`; local stack smoke `bash deploy/local-smoke.sh up|down` (removes its images by
  name); images are built by `.github/workflows/images.yml`, deployed by `deploy.yml` (`deploy/deploy.sh`).
- Mobile (`apps/mobile`, placeholder): test, build, end-to-end `TBD`.
- Server (`apps/api`): test (targeted) `pnpm --filter @organizer/api test`, test (full) `pnpm test`, build
  `pnpm build:api`, dev `pnpm dev:api`, start `pnpm start:api`, end-to-end `TBD`.
- Co-editing server (`apps/collab`): test (targeted) `pnpm --filter @organizer/collab test`, test (full)
  `pnpm test`, build `pnpm build:collab`, dev `pnpm dev:collab`, start `pnpm start:collab`, end-to-end `TBD`.
- Editor package (`packages/editor`): test (targeted) `pnpm --filter @organizer/editor test`.
- Rules package (`packages/rules`, repeat-rule grammar and date arithmetic; `rrule` and `luxon`, pinned, also
  in `apps/api` and `apps/collab` `dependencies` (the collab build pre-check requires the declared deps of
  bundled workspace packages); `@organizer/rules/grammar` is dependency-free and used by `@organizer/shared`):
  test (targeted) `pnpm --filter @organizer/rules test`, test (full) `pnpm test`, no build (source package).

Add the install, test (targeted and full), build and end-to-end commands of each part here when that part is created. The `/team` manager reads them from this section.
