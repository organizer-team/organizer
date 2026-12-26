# Database

The PostgreSQL 16 schema of Organizer and its behavioural checks. The data model and its decisions are
described in [`docs/database/README.md`](../docs/database/README.md).

| File                | What it is                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `migrations/`       | `0001_baseline.sql` (the schema frozen on 2026-12-26) and the migrations after it.        |
| `schema.sql`        | Snapshot of baseline + migrations: the readable whole schema (must equal the migrations). |
| `tests.sql`         | Behavioural checks, one `ok:` line each.                                                  |
| `run.sh`            | Recreates `organizer_test`, applies `migrations/` with the runner, then runs `tests.sql`. |
| `check-snapshot.sh` | Dumps the migrated schema and `schema.sql` (privileges included) and requires them equal. |
| `codegen.sh`        | Regenerates the Kysely types `packages/db/src/types.ts` from `schema.sql`.                |
| `lib.sh`            | Admin-connection helpers sourced by `run.sh`, `check-snapshot.sh` and `codegen.sh`.       |

`run.sh` passes the shared RRULE vectors (`packages/rules/src/rrule-vectors.json`) to `tests.sql` as the
psql variable `rrule_vectors`; running `tests.sql` by hand needs the same `-v rrule_vectors=...`.

Schema changes are migrations in `migrations/` (`NNNN_name.sql`), applied by `pnpm db:migrate`
(`packages/db/src/migrate.ts`, no library: advisory lock, `schema_migrations` with checksums, one
transaction per file, refuses an edited applied file). Each change also updates `schema.sql` and the
generated types in the same commit; `pnpm db:check-snapshot` proves `schema.sql` equals the migrations.
The workflow is in the root `CLAUDE.md` ("Schema changes"). `run.sh`, `check-snapshot.sh` need `node` and
the installed workspace (`pnpm install`) besides `psql`; `check-snapshot.sh` also `pg_dump`.

## Prerequisites

- PostgreSQL 16 and `psql` on the `PATH`.
- A superuser connection (`run.sh` drops and creates `organizer_test` and creates roles).

## Connection

- `DB_TEST_ADMIN_URL`: if set, the superuser admin connection, for example
  `postgresql://postgres:postgres@localhost:5432/postgres`. The scratch database is created through it, then
  `run.sh` switches to `organizer_test` with the same parameters.
  Warning: `run.sh` drops and creates databases and roles through it. Point it only at a local scratch server, never at a shared or production one, and not at `organizer_test` itself (the drop would fail).
- Otherwise the libpq variables (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`) are used, connecting to the
  database `postgres`.
- `DATABASE_URL` is reserved for the apps and is ignored: `run.sh` and `codegen.sh` unset it and never connect
  through it.
- `codegen.sh` also needs a URL for `kysely-codegen` (not psql): `DB_TEST_ADMIN_URL` with its database name
  replaced by `organizer_codegen` (query string kept), or, without it,
  `postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/organizer_codegen` (defaults `$USER`, no password,
  `localhost`, `5432`; values are not URL-encoded).
- In that `PG*` fallback `PGHOST` must be a TCP host name, not a Unix socket directory, and `PGPASSWORD` is not
  URL-encoded, so a password with `@`, `:`, `/` or `%` breaks the URL; set `DB_TEST_ADMIN_URL` instead.
- The scratch databases have fixed names (`organizer_test`, `organizer_codegen`, and `organizer_api_*_test` /
  `organizer_collab_test` for the api and collab tests, e.g. `organizer_api_trash_test`), so concurrent runs against one server clash; run them one at a time.

## Running the checks

From the repository root (or `pnpm -w db:test` from a package folder):

```sh
pnpm db:test        # or: sh db/run.sh
```

Exit status 0 means every check passed; the run stops at the first failure.

What the checks cover is listed in [`docs/database/README.md`](../docs/database/README.md) ("What `tests.sql` covers"); among
them the event columns (local times, dates, zone, rule, exceptions and their shape check
`is_valid_exceptions`; the shape CHECK, the unknown-zone
trigger, derived instants outside `changed_fields`), the task columns (`due_date`, statuses without
`cancelled`, the description limit), assignees and
former members (`not_a_member`, `space_former_members`, `shares_space_with`, `restore_revision`), routines
(`is_valid_rrule`, the `repeat_*` columns, `task_completions`, `complete_task`, `undo_task_completion`,
`use_complete`), the column-level INSERT and UPDATE grants of `organizer_app` (no `version`,
`created_at`, `updated_at` on update; no INSERT on `space_members`, UPDATE of its `role` only), invites
(`inspect_invite`, `accept_invite`: the check order and codes, the masked email, `already_member` only
after the email check, statuses, `revoke_invite` keeping the row, grants and `search_path`, and an
owner's direct SELECT, INSERT, UPDATE or DELETE on `space_invites` refused) and search: the trigram and `<table>_search_idx` indexes and the
security definer `search_candidates` (ADR-026: grants, owner, pinned `search_path`, both passes,
visibility, boost, keyset, input checks, and no candidates for a non-member, a removed member, a member
of a trashed space, a session without `app.user_id`, crafted patterns, cursors and boost spaces, or
`search_path` tricks), and account deletion (ADR-025: `delete_account`, `sole_owner`, the anonymised
tombstone, accepted invites without their email (pending ones untouched), `t8_owner` refusing a deleted
creator, the avatar URL check, `deleted_accounts`, `account_deleted`, the users trigger `t0_deleted`, the personal-space
guard with `app.account_deletion`, `shown_name` and the own-row updates of `display_name` and
`settings`).

`tests.sql` deletes accounts with `test.delete_account(user)` (as `organizer_app` with that
`app.user_id`, like the API). The two-connection checks (a sign-in racing a deletion; `accept_invite`
against `delete_space_forever` and `delete_account`; a space insert and a second `delete_account`
racing a deletion) are in the api test `apps/api/src/users.db.test.ts`.

`tests.sql` seeds memberships with `test.add_member` and reads invites with `test.invite_id` and
`test.invite_count` (security definer, as the superuser), since `organizer_app` cannot insert members or
touch `space_invites` at all.

The api and collab database tests create the cluster-wide roles once through the vitest global setup
`@organizer/db/test-roles` (`packages/db/src/test-roles.ts`, `pg` from `@organizer/db`).

Without `psql` on the host, run it inside a `postgres:16` container:

```sh
docker run -d --rm --name organizer-pg16 -e POSTGRES_PASSWORD=postgres -v "$PWD/db:/db:ro" postgres:16
until docker exec organizer-pg16 pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec -u postgres organizer-pg16 sh /db/run.sh
docker stop organizer-pg16
```

## Generated types (codegen)

`packages/db/src/types.ts` (package `@organizer/db`) holds the Kysely types of every table, generated from the
schema. Run it after every change to `schema.sql` and commit the result:

```sh
pnpm db:codegen     # or: sh db/codegen.sh
```

It recreates the scratch database `organizer_codegen`, loads `schema.sql`, runs `kysely-codegen` (options in
`packages/db/.kysely-codegenrc.json`: dialect `postgres`, schema `public`, snake_case kept, no runtime enums),
adds the "generated — do not edit" header, formats the file with Prettier and drops the database (also on
failure). The output is deterministic: two runs give byte-identical files. Never edit `types.ts` by hand.

Type mappings (the `pg` driver defaults, except `date`: codegen `dateParser: "string"`, and `timestamp`
without zone: an override, see below; `createDb` installs a per-pool parser that returns both as text):

| PostgreSQL         | TypeScript (select)                         | Note                           |
| ------------------ | ------------------------------------------- | ------------------------------ |
| `timestamptz`      | `Date` (`Timestamp`; insert `Date\|string`) |                                |
| `date`             | `string` (`YYYY-MM-DD`)                     | `projects.deadline`            |
| `timestamp`        | `string` (`YYYY-MM-DD HH:MM:SS`)            | `events.start_local`, override |
| `bigint` / `int8`  | `string`                                    | `revisions.id`, `link_log.id`  |
| `int`, `smallint`  | `number`                                    |                                |
| `jsonb`            | `Json` (a JSON value type)                  |                                |
| `bytea`            | `Buffer`                                    |                                |
| `citext`           | `string`                                    |                                |
| `text[]`, `uuid[]` | `string[]`                                  |                                |
| enums              | string-literal unions                       | e.g. `SpaceRole`, `TaskStatus` |

Overrides (`overrides.columns` in `packages/db/.kysely-codegenrc.json`), for columns PostgreSQL generates
itself, which the default types would wrongly allow in inserts and updates:

- `revisions.id` and `link_log.id` (`bigint generated always as identity`): `ColumnType<string, never,
never>`, select only.
- `item_links.created_by`, `project_areas.created_by` (set by trigger `t0_link_creator`, no INSERT or UPDATE
  grant to `organizer_app`): `ColumnType<string | null, never, never>`, select only.
- `spaces.space_id` (`uuid generated always as (id) stored`): `ColumnType<string, never, never>`, select only.
- `events.start_local`, `events.end_local` (`timestamp` without zone, a wall-clock time): `string | null`;
  `createDb` returns `timestamp` as the text PostgreSQL sends (`YYYY-MM-DD HH:MM:SS`), never a `Date` read in
  the server's zone.

If a later schema change produces `unknown` or a wrong type, add an entry there and list it here.

CI (job `db`) runs `pnpm db:codegen` after the database checks and fails with "Generated types are out of date
with db/schema.sql" when `git diff --exit-code packages/db/src/types.ts` finds a difference.
