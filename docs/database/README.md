# Database design (PostgreSQL)

A PostgreSQL 16 design for the notes and tasks app: four entities (area, document, task, event), one
shared revision log (`revisions`), and spaces with roles that enforce access in the database.

The application code was removed on 2026-11-26 to start again from the database design, so this design is
the starting point for the new application (see the root `CLAUDE.md`). The reasons behind the main choices
are recorded in [`decisions.md`](decisions.md).

## Running the checks

The schema, the checks and the script that runs them live in [`db/`](../../db/README.md) at the repository
root. Prerequisites, connection variables (`DB_TEST_ADMIN_URL` or the `PG*` variables) and the Docker variant are
described there. From the repository root:

```sh
pnpm db:test        # or: sh db/run.sh
```

What `run.sh` does:

1. Changes into its own directory.
2. Drops the database `organizer_test` if it exists and creates it again (via the admin connection:
   `DB_TEST_ADMIN_URL`, or the `postgres` database).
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
| [`schema.sql`](../../db/schema.sql) | Extension, types and the roles `organizer_app` and `organizer_auth`; tables `users`, `areas`, `space_members`, `space_invites`, `documents`, `tasks`, `events`, `revisions`; indexes; triggers (immutable fields, version bump, revision writer, live-update notification, cycle guard, personal-space and owner protection); Row Level Security policies; functions. |
| [`tests.sql`](../../db/tests.sql) | Behavioural checks (237 `ok:` lines), run as ordinary users and the superuser (see below). |
| [`run.sh`](../../db/run.sh) | Recreates the scratch database `organizer_test` and runs `schema.sql` then `tests.sql`. |
| `editor-prototype/` | BlockNote + Yjs + Hocuspocus prototype for toggle blocks and real-time co-editing. See its [README](editor-prototype/README.md). |
| `decisions.md` | Decision log (ADR) for the main design choices. |

Main functions in `schema.sql`:

- Access helpers: `app_user_id`, `space_role_of`, `has_role`, `shares_space_with`.
- Invites: `create_invite`, `accept_invite`, `list_invites`, `revoke_invite`.
- Versions: `create_document_checkpoint`, `restore_revision`, `changed_fields_since`.
- Trash: `area_is_live`, `list_trash`. Order keys: `is_valid_position` (CHECK on every `position`). Maintenance: `purge_trash`.
- Live updates: `organizer_send_notify` (wraps `pg_catalog.pg_notify`).
- Trigger functions: `guard_immutable`, `document_content_guard`, `bump_version`, `write_revision`,
  `trash_set_deleted_by`, `notify_change`, `notify_member_change`, `forbid_cycles`, `area_set_space`, `area_add_owner`, `area_protect_personal`,
  `member_protect_personal`, `invite_protect_personal`, `check_space_has_owner`, `delete_user_spaces`, `user_create_personal_space`.

## Identity: Keycloak

Sign-in is Keycloak only (realm `myapps`; clients use PKCE; the API verifies the JWT). The app stores no
passwords and has no guest mode.

- `users.keycloak_sub` (`text not null unique`) holds the token's `sub` claim and identifies the user.
- `users.email` (`citext not null`) is not unique: it is owned by Keycloak, refreshed from the token claims
  together with `users.display_name`, and two accounts may share it. A plain index `users_email_idx` is for
  looking users up by email (for example an admin or invite-by-email search). The identity key is
  `keycloak_sub`.
- `users.email_verified` (`boolean not null default false`) is stored from the token's `email_verified`
  claim on every sign-in (missing = false). Every invite is bound to an email (`space_invites.email` is
  `not null`; there are no anonymous link invites), so `accept_invite` refuses an unverified user
  (`email_not_verified`, SQLSTATE 42501) before comparing the invite email.
- Invites: the API generates the token (32 random bytes, base64url) and passes only its sha256
  (`token_hash`, 32 bytes) to `create_invite(space, role, email, token_hash)`; the token never reaches the
  database. Expiry is fixed at 7 days, an invite is single use, it grants editor or viewer only, and revoking
  deletes the row (`revoke_invite`). `accept_invite(token_hash)` raises `invite_invalid` (unknown, used,
  revoked or another email; the email is checked before the expiry), `invite_expired` and `already_member`
  (the invite stays unused). Errors raised by our functions and triggers that the API maps carry a
  constraint name (`last_owner`, `personal_space`, `email_not_verified`, `invite_invalid`,
  `invite_expired`, `already_member`), so the API never parses message text.
- Only an owner may update a space row (a top-level area, e.g. rename); nested areas need editor
  (`areas_update`).
- A personal space is single-user: it is created only by the sign-up trigger (`areas_insert` rejects a
  client insert with `is_personal`), its only member is its creator as owner (`member_protect_personal`
  rejects other members and changes to that row; the creator's row is removed only with the space), it has no invites
  (`invite_protect_personal`), and it cannot be trashed or deleted by the app role.
- The API resolves `sub` to `users.id` and inserts the user on first sign-in as `organizer_auth`, which has
  full access to `users` (ADR-009 in [`../architecture/decisions.md`](../architecture/decisions.md)).
  The insert trigger creates the personal space.
- Every other request runs as `organizer_app` with `app.user_id` set to `users.id`. That role can read
  `id`, `email`, `display_name`, `avatar_url`, `settings` and `created_at` of itself and of people it shares
  a space with, can update `display_name`, `avatar_url` and `settings`, and cannot read `keycloak_sub`.

## Trash

- `areas`, `documents`, `tasks` and `events` have `deleted_at` and `deleted_by`. Moving a row to the trash
  sets `deleted_at`; trigger `t2_trash` (`trash_set_deleted_by`) sets `deleted_by` to `app_user_id()` when
  `deleted_at` becomes non-null and clears it on restore (a client value is ignored). `deleted_by` is not a
  metadata field (`meta_changed_fields` skips it), so the `delete`/`restore` revision lists only
  `deleted_at`.
- Only the trashed row is marked. `area_is_live(area)` is true when the area and every ancestor up to the
  space have `deleted_at` null; a document, task or event is visible when its own `deleted_at` is null and
  its area is live. So trashing an area or a whole space hides everything under it, and restoring brings
  it back unchanged. `area_is_live` is not security definer (RLS applies).
- `list_trash(space)` returns the trashed rows of a space (`entity_type, id, title, deleted_at,
  deleted_by`); it raises 42501 for anyone below editor.
- A space is trashed by its owner (`areas_update` needs owner for a space); a personal space cannot be
  trashed. `accept_invite` refuses an invite to a trashed space (`invite_invalid`).
- `purge_trash(older_than interval default '30 days')` (cron, as the database owner; not executable by
  `PUBLIC`) deletes rows trashed longer ago than the interval with their revisions. Deleting a trashed area
  or space cascades to everything under it. Personal spaces are never purged. It replaces `purge_deleted`.
  Revisions are kept forever otherwise (ADR-016).
- `restore_revision(type, id, version)` (H2): the snapshot's restorable fields become a new version
  (`op = restore`, `restored_from` set). Editor or owner (42501 otherwise); never a space (P0002). It never
  changes `deleted_at` and is not a checkpoint. Areas: title, description, color, icon, labels, links,
  position, archived_at and `parent_id`; documents: only title, `area_id`, position (never content, ydoc,
  `plain_text`); tasks: every metadata field and `area_id` (the assignee only if still a member); events:
  every metadata field and `area_id`. Cycle, `cross_space` and the position CHECK apply through the
  triggers; the API checks the target area is live first (`parent_trashed`). Restoring the current state
  creates no version.
- Grants (L2, UPDATE only): `organizer_app` has `UPDATE` on every column of `areas`, `documents`, `tasks`, `events`
  except `created_by`, `updated_by`, `deleted_by` (and the generated `documents.search`); only triggers and
  the FK actions on account deletion (run as the table owner) change them. INSERT keeps its table-wide grant,
  but (L4) `bump_version` overwrites `created_by` (and so `updated_by`) with `app.user_id` whenever it is set;
  only without it (the sign-up trigger, the superuser) is a supplied `created_by` kept.
- Errors carry constraint names for the API: `cycle` (an area or task tree loop) and `cross_space` (an area
  moved under another space's area, or a `space_id` change), both SQLSTATE 23514.

## Live updates: channel `organizer_changes`

Changes are pushed to clients as: `pg_notify` → API `LISTEN` → Server-Sent Events (`GET /api/stream`, see
`CLAUDE.md`, Live updates, and ADR-017) → the client refetches.

- Trigger `t9_notify` (function `notify_change`) runs `AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW` on
  `areas`, `documents`, `tasks` and `events`; trigger `t9_notify` (function `notify_member_change`) on
  `space_members` and `space_invites`.
- They call `public.organizer_send_notify('organizer_changes', payload)`, schema-qualified; that small
  function calls `pg_catalog.pg_notify`. The functions have a fixed `search_path = pg_catalog, public`, so
  the caller's `search_path` cannot redirect the call. The payload is small JSON with no row data (NOTIFY
  payloads are limited to 8000 bytes), exactly these four keys:

  ```json
  {"type": "<kind>.<op>", "id": "<uuid>", "spaceId": "<uuid>", "version": 3}
  ```

  - `kind`: `area`, `document`, `task`, `event`; `space` for an area without a parent; `member` (`id` = the
    member's `user_id`) and `invite` (`id` = the invite id), whose `version` is `null`.
  - `op`: `created` (INSERT); `deleted` (`deleted_at` set, i.e. moved to the trash, or a hard DELETE such as
    `purge_trash`, with `id` and `version` from `OLD`); `restored` (`deleted_at` cleared); `updated` (any other
    change; for members a role change, for invites the acceptance).
  - Creating a space sends `member.created` (the owner row, trigger `t8_owner`) and `space.created`; accepting
    an invite sends `member.created` and `invite.updated`; revoking one `invite.deleted`.
- An `UPDATE` of the four content tables notifies only when a metadata field changed (the same rule as
  `meta_changed_fields`, which ignores `version`, `updated_at`, `updated_by`, `search`, `ydoc`, `content`,
  `plain_text` and `has_unversioned_changes`). So a no-op update, a document content edit (`ydoc`, `content`,
  `plain_text`) and a document checkpoint send nothing: Hocuspocus carries document content.
- Notifications are delivered on commit and never for a rolled-back transaction. PostgreSQL drops a
  notification whose channel and payload equal another one in the same transaction.
- The API forwards a notification only to the streams whose space set holds its `spaceId`; `member.*` and
  `space.deleted`/`space.restored` update those sets (ADR-017). The client refetches through the normal API,
  so RLS still decides what it reads. Hard-deleting a space cascades its members away; the API reaches the
  former members through the space sets it keeps per open stream.
- One transaction may emit several notifications for the same row (for example an insert and then an
  update). Clients should debounce by type and `id` (about 50–100 ms) and ignore a notification whose
  `version` is not newer than the version they have loaded.

## Document content: Yjs

`documents.ydoc` holds the Yjs update of the document (column comment in `schema.sql`). The BlockNote XML
fragment inside it is named `"blocknote"` everywhere (editor, Hocuspocus, server-side conversion); the
name is confirmed by `prototypes/editor-webview/shared/src/fragment.ts` (constant `FRAGMENT`, used by
`editor/src/CollabEditor.tsx`).
`content` and `plain_text` are derived from it at each save.

## What `tests.sql` covers

A run of `tests.sql` prints 237 `ok:` lines (on 2026-12-11): one per call of `test.check(...)`,
`test.fails(...)`, `test.fails_c(...)`, `test.zero_rows(...)` and the notification helpers
`test.one_notice(...)` / `test.no_notice(...)` / `test.notices_are(...)`, counted per execution (the D4 section runs its checks in a
loop for two users). Count them with `pnpm db:test 2>&1 | grep -c 'ok:'`. Groups:

- Error checks assert the exact SQLSTATE, and for errors raised by our own functions and triggers also a
  message fragment; a self-test shows that `test.fails` rejects a wrong code or message.
- `keycloak_sub` is required and unique; two users with different `keycloak_sub` may share an email.
- Sign-up creates a personal space and an owner membership; each entity writes revision 1 on create.
- Updates bump the version and record `changed_fields`; no-op updates and document autosaves do not create
  versions; checkpoints do, with all co-authors and the Yjs state; a second checkpoint without changes does
  nothing.
- Delete and restore from the trash write the right `op`; `restore_revision` creates a new version
  (`op = restore`, `restored_from` set) and leaves older revisions unchanged; it never changes `deleted_at`;
  restoring the current state creates no version; an unknown version or a space fails (P0002); a document
  restore changes only the title (content, `plain_text` and Yjs state untouched, not a checkpoint); an area
  restore brings its parent back and refuses a cycle; a viewer gets 42501.
- Stale writes (`WHERE version = $base`) touch zero rows; `changed_fields_since` returns the union of later
  changes.
- Isolation: another user sees none of the data or history, and the app role cannot read `keycloak_sub`; a viewer can read but not
  write; an editor can write but not hard-delete or manage members; invites work once, only for the right
  email, and store only a hash.
- Integrity: cross-space references, assignees outside the space, `space_id` changes, cycles in task trees,
  invalid events and done tasks without `completed_at` are rejected; removing the last owner is rejected;
  a personal space cannot be trashed or deleted, created by a client, given other members or invites, and
  its owner row cannot be changed or removed; `accept_invite` refuses an unverified email.
- Live updates: a payload has exactly the keys `type`, `id`, `spaceId`, `version`; exactly one notification
  on `organizer_changes`, with the expected payload, for each create, update and hard delete of an area,
  document, task and event, for trashing and restoring an area and a task (`deleted` / `restored` with the
  new version), for creating, renaming, trashing and restoring a space, for adding a member, changing their
  role and removing them, and for creating and revoking an invite; `member.created` and `invite.updated` on
  accepting an invite; `space.deleted` and the cascaded `member.deleted` when a space is hard-deleted; one
  notification each for a task and its area when the area is hard-deleted; none for a no-op task update, a
  `ydoc`-only or `content`/`plain_text`-only document update, or a document checkpoint. For this section the
  tests replace `public.organizer_send_notify` with a recording version that writes each call to
  `test.notices` (no `search_path` shadowing), and restore the real one afterwards (a check confirms the restored body calls
  `pg_catalog.pg_notify`); they do not test delivery
  over `LISTEN` (the API test `apps/api/src/stream.db.test.ts` does).
- L4: an insert as a user that supplies another user's `created_by` (nested area, document, task, event and
  a new space) records the current user as `created_by` and `updated_by`, and the new space's owner is the
  current user.
- Trash: trashing sets `deleted_by` and writes a `delete` revision whose `changed_fields` is only
  `deleted_at`; a trashed area hides its sub-areas, documents, tasks and events (`area_is_live`) without
  marking them, and restoring brings them back; `list_trash` lists trashed rows for an editor and refuses a
  viewer; a trashed space hides all its content and its invites cannot be accepted.
- Column grants (L2): `organizer_app` cannot update `created_by`, `updated_by` or `deleted_by` of any of the
  four tables (42501); the triggers still set `updated_by` and `deleted_by`.
- Moves and RLS per entity: an area cannot move under its descendant or itself (`cycle`) or into another
  space (`cross_space`); an editor can insert and update areas, documents, tasks and events, a viewer can do
  neither.
- Order keys: `is_valid_position` accepts fractional-index keys and rejects malformed ones; the CHECK
  rejects a malformed `position`.
- Account deletion clears `created_by`, `updated_by` and `deleted_by` of the user's content in other
  people's spaces without a new version (the triggers let the FK's `set null` through; `created_by` is not a
  metadata field).
- Maintenance: `purge_trash` removes records trashed longer ago than the interval (an old trashed area with
  everything under it) together with their versions and keeps newer trash; deleting a user removes
  memberships and the personal space.

## Not covered

- Performance under load and partitioning of `revisions`.
- The application server code that sets `app.user_id` and calls these functions.
