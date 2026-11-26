# Database design (PostgreSQL)

A PostgreSQL 16 design for the notes and tasks app: four entities (area, document, task, event), one
shared revision log (`revisions`), and spaces with roles that enforce access in the database.

The application code was removed on 2026-11-26 to start again from the database design, so this design is
the starting point for the new application (see the root `CLAUDE.md`). The reasons behind the main choices
are recorded in [`decisions.md`](decisions.md).

## Running the checks

Prerequisites:

- PostgreSQL 16 running locally.
- `psql` on the `PATH`.
- Connect as a PostgreSQL superuser (for example run as the `postgres` OS user, or set `PGUSER`, `PGHOST`
  and `PGPASSWORD` accordingly). `run.sh` drops and creates the database `organizer_test`, connecting
  through the `postgres` database.

From the repository root:

```sh
sh docs/database/run.sh
```

What `run.sh` does:

1. Changes into its own directory.
2. Drops the database `organizer_test` if it exists and creates it again (via the `postgres` database).
3. Loads `schema.sql` and then `tests.sql` into `organizer_test`.

It stops on the first error: `set -e` in the script and `-v ON_ERROR_STOP=1` in both `psql` calls. Success
is exit status 0; any failure gives a non-zero exit status. Each passing check prints a notice
`ok: <description>`. A failing check raises an exception (`FAILED: <description>`, or
`FAILED (no error raised): ...` for a statement that was expected to be rejected, or
`FAILED (N rows affected): ...` for one that was expected to touch no rows), which aborts the run with a
non-zero exit status.

## What each file covers

| File | What it is |
| --- | --- |
| `schema.sql` | Extension, types and the roles `organizer_app` and `organizer_auth`; tables `users`, `areas`, `space_members`, `space_invites`, `documents`, `tasks`, `events`, `revisions`; indexes; triggers (immutable fields, version bump, revision writer, cycle guard, personal-space and owner protection, guest rules); Row Level Security policies; functions. |
| `tests.sql` | 70 behavioural checks, run as ordinary users, a guest and the superuser (see below). |
| `run.sh` | Recreates the scratch database `organizer_test` and runs `schema.sql` then `tests.sql`. |
| `editor-prototype/` | BlockNote + Yjs + Hocuspocus prototype for toggle blocks and real-time co-editing. See its [README](editor-prototype/README.md). |
| `decisions.md` | Decision log (ADR) for the main design choices. |

Main functions in `schema.sql`:

- Access helpers: `app_user_id`, `space_role_of`, `has_role`, `shares_space_with`, `user_is_guest`.
- Invites: `create_invite`, `accept_invite`.
- Versions: `create_document_checkpoint`, `restore_revision`, `changed_fields_since`.
- Maintenance: `delete_expired_guests`, `purge_deleted`.
- Trigger functions: `guard_immutable`, `document_content_guard`, `bump_version`, `write_revision`,
  `forbid_cycles`, `area_set_space`, `area_add_owner`, `area_protect_personal`, `check_space_has_owner`,
  `forbid_guest_members`, `delete_user_spaces`, `user_create_personal_space`.

### What `tests.sql` covers

`tests.sql` contains 70 checks. The count is the number of `perform test.check(...)`,
`perform test.fails(...)` and `perform test.zero_rows(...)` calls (51 + 18 + 1; none is inside a loop). Groups:

- Sign-up creates a personal space and an owner membership; each entity writes revision 1 on create.
- Updates bump the version and record `changed_fields`; no-op updates and document autosaves do not create
  versions; checkpoints do, with all co-authors and the Yjs state; a second checkpoint without changes does
  nothing.
- Delete and restore from the trash write the right `op`; `restore_revision` creates a new version and keeps
  the whole history, for tasks and for documents (content and Yjs state).
- Stale writes (`WHERE version = $base`) touch zero rows; `changed_fields_since` returns the union of later
  changes.
- Isolation: another user sees none of the data, history or password hashes; a viewer can read but not
  write; an editor can write but not hard-delete or manage members; invites work once, only for the right
  email, and store only a hash.
- Integrity: cross-space references, assignees outside the space, `space_id` changes, cycles in task trees,
  invalid events and done tasks without `completed_at` are rejected; removing the last owner is rejected;
  guests cannot join other spaces; a personal space cannot be trashed or deleted.
- Maintenance: expired guests are removed with their space and log; purging the trash removes records and
  their versions; deleting a user removes memberships and the personal space.

## Not covered

- Performance under load and partitioning of `revisions`.
- The application server code that sets `app.user_id` and calls these functions.
