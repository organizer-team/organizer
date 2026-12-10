# Organizer

A website for keeping notes (block documents) and task lists, with events and shared spaces. The application code was removed on 2026-11-26 to start again from the database design; for now the repository holds only that design.

## Where to look

- `README.md`: project overview, planned stack and repository layout.
- `docs/database/README.md`: the data model and its key decisions; `schema.sql` is the source of truth for tables, triggers and Row Level Security policies.
- `docs/database/decisions.md`: the decision log (ADR) behind the data model.
- `docs/database/editor-prototype/`: the block editor and co-editing prototype (BlockNote, Yjs, Hocuspocus).
- `docs/architecture/`: stack and architecture (README) and decisions ADR-006 onwards.
- `CHANGELOG.md`: what changed, newest first.
- `.claude/commands/team.md`: the `/team` workflow (manager, `developer` and `strict-reviewer` subagents).

## Definition of done

1. Every task that changes files ends with a new entry at the top of `CHANGELOG.md`, in its existing format: heading `## YYYY-MM-DD · Title`, the commit line ("Not committed yet." until committed), then **Changes**, **Verified**, **Open**. Newest first; never edit an older entry.
2. The "Done when" part of a task prompt adds conditions and never replaces this rule.
3. The final report quotes the new changelog entry.
4. The final report gives, for each test suite run: the command, its exit status and its whole summary. A suite "passed" only with exit status 0, however its summary reads.

A Stop hook (`.claude/hooks/require-changelog.sh`) stops Claude from finishing while files changed but `CHANGELOG.md` did not.

## Git, shell, Docker

- Never `git stash`. For a temporary check copy files aside, or use a scratch worktree (`git worktree add`, removed afterwards).
- Stage exact paths, never `git add -A` or `git add .`. Commit only when asked; never push unless asked.
- Never `docker … prune`. Never read or commit `.env` files.

## Domain rules

- Every item is one of four entities: area, document, task, event. Every entity belongs to a space (a top-level area); each user has a personal space.
- Access is granted per space by role (owner, editor, viewer) and enforced in PostgreSQL by Row Level Security. The client and the API never replace that check.
- Every change to every entity leaves a full snapshot in `revisions`. Restoring an old version adds a new revision; history is never rewritten.
- Document text is a block tree (BlockNote) co-edited in real time through Yjs; it is saved by the collaboration server as checkpoints. Tasks, events and areas are edited with a `baseVersion` and a field-level conflict check, not co-edited.
- Schema changes are additive migrations; an applied migration is never edited. Exception: until there is production data, the initial schema (`docs/database/schema.sql`) may be edited in place; after that, only new additive migrations.

## Conventions

- TypeScript in every app and package.
- Database access through Kysely with types generated from the database (kysely-codegen); no ORM.
- Schema and migrations are hand-written plain SQL (additivity: see Domain rules).
- Every request runs in a transaction as `organizer_app` with `app.user_id` set, so RLS applies; only the first-sign-in user insert runs as `organizer_auth` (ADR-009).
- The host disk is 37 GB (43% used on 2026-11-27) and is the tight limit; keep images and backups small. The prune ban is in "Git, shell, Docker".

## Commands

- Database checks: `sh docs/database/run.sh` (from the repository root; PostgreSQL 16, run as a superuser; exit status 0 means all checks pass).
- Editor prototype: see `docs/database/editor-prototype/README.md`.
- Client (not created yet): install `TBD`, test (targeted) `TBD`, test (full) `TBD`, build `TBD`, end-to-end `TBD`.
- Server (not created yet): install `TBD`, test (targeted) `TBD`, test (full) `TBD`, build `TBD`, end-to-end `TBD`.

Add the install, test (targeted and full), build and end-to-end commands of each part here when that part is created. The `/team` manager reads them from this section.
