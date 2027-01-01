# Database design (PostgreSQL)

A PostgreSQL 16 design for the notes and tasks app, PARA model (ADR-019,
[`../architecture/para-model.md`](../architecture/para-model.md)): spaces with roles that enforce access in
the database; projects, areas and folders; documents, tasks and events, each with exactly one home (the
Inbox or Resources); links between them; one shared revision log (`revisions`) for the seven entity
kinds (space, project, area, folder, document, task, event).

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
| [`schema.sql`](../../db/schema.sql) | Extension, types and the roles `organizer_app`, `organizer_auth` and `organizer_collab`; tables `users`, `deleted_accounts`, `spaces`, `space_members`, `space_former_members`, `space_invites`, `projects`, `areas`, `folders`, `documents`, `tasks`, `task_completions`, `events`, `project_areas`, `item_links`, `link_log`, `revisions`, `restore_marks`, `undo_marks`; indexes; triggers (immutable fields, version bump, revision writer, live-update notification, home arrival time, folder cycle and depth guards, link rules, link log and link notification, personal-space and owner protection); Row Level Security policies; functions. |
| [`tests.sql`](../../db/tests.sql) | Behavioural checks (1107 `ok:` lines), run as ordinary users and the superuser (see below). |
| [`run.sh`](../../db/run.sh) | Recreates the scratch database `organizer_test` and runs `schema.sql` then `tests.sql`. |
| `editor-prototype/` | BlockNote + Yjs + Hocuspocus prototype for toggle blocks and real-time co-editing. See its [README](editor-prototype/README.md). |
| `decisions.md` | Decision log (ADR) for the main design choices. |

Main functions in `schema.sql`:

- Access helpers: `app_user_id`, `space_role_of`, `has_role`, `shares_space_with`.
- Invites: `create_invite`, `inspect_invite`, `accept_invite`, `list_invites`, `revoke_invite`,
  `invite_status` (derived status), `invite_require_usable` and `mask_email` (internal).
- Versions: `restore_revision`, `changed_fields_since`, `document_content_at`, `folder_exists` (whether the
  caller sees a folder; RLS applies), `position_after` (the fractional-index key after a key, as npm
  `fractional-indexing`).
- Co-editing server (`organizer_collab` only, ADR-018): `collab_resolve_user`, `collab_check_access`,
  `collab_load_document`, `collab_store_document`, `collab_create_checkpoint`, `collab_load_content_at`.
- Live state, archive and trash: `folder_state`, `item_state`, `item_is_active`, `entity_state`,
  `folder_chain_archived`, `is_system_move`, `archive_candidates`, `archive_preview`, `archive_container`,
  `list_trash`, `trash_items_inside`. Delete forever (security definer, `organizer_app` only):
  `delete_forever`, `empty_trash`, `delete_space_forever` (with `trash_require_owner`; the shared removal
  `trash_remove_entry` is executable by no API role). Order keys: `is_valid_position` (CHECK on every
  `position`). Maintenance: `purge_trash`. Batch resolve (security definer, `organizer_app` only):
  `resolve_items`.
- Live updates: `organizer_send_notify` (wraps `pg_catalog.pg_notify`).
- Trigger functions: `guard_immutable`, `document_content_guard`, `bump_version`, `write_revision`,
  `trash_set_deleted_by`, `archive_set_archived_by`, `archive_guard`, `item_set_home_changed_at`, `notify_change`, `notify_member_change`, `folder_lock_tree`, `forbid_cycles`, `folder_check_depth`,
  `space_check_owner`, `space_add_owner`, `space_protect_personal`,
  `member_protect_personal`, `invite_protect_personal`, `check_space_has_owner`, `users_refuse_deleted`, `user_create_personal_space`.

## Identity: Keycloak

Sign-in is Keycloak only (realm `myapps`; clients use PKCE; the API verifies the JWT). The app stores no
passwords and has no guest mode.

- `users.keycloak_sub` (`text unique`, null only for a tombstone) holds the token's `sub` claim and
  identifies the user.
- Names (para-model i.8, ADR-025): `users.idp_name` (1–80) is the token's name, refreshed on every
  sign-in; `users.display_name` (nullable, trimmed, 1–100 code points) is the name set in Organizer
  (`PATCH /api/me`); the generated column `users.shown_name` = `coalesce(display_name, idp_name,
  'Deleted user')` is the name shown everywhere (members, former members, assignees, the inviter).
  Preferences live in `users.settings` (a JSON object; `theme`, `weekStart`, validated by the API).
- Account deletion (`delete_account()`, security definer, `organizer_app` only, always `app.user_id`):
  locks the user row, then every space the user is a member of in id order (the trashed shared spaces
  it alone owns and deletes `for update`, the others `for no key update`; space before invite, the lock
  order of `accept_invite` and `delete_space_forever`; also, `for key share`, the spaces of invites the
  user accepted and no longer belongs to; no live current user, also a second concurrent deletion:
  42501 `account_deleted`); refuses with 55000 `sole_owner` (DETAIL the spaces `[{ id,
  name }]`, `account_deletion_blockers()` lists them) while the only owner of a live shared space;
  deletes the trashed shared spaces it alone owns (`trash_remove_entry`); leaves every shared space
  (`t9_former` records former member rows; content, authorship, assignees and completions keep the
  user's id); keeps every invite, but clears `email` on those the user accepted (2026-12-17; CHECK
  `space_invites_email_present`: only an accepted invite may have no email); trashes the personal space
  (the guard `space_protect_personal` allows it only for the table owner with `app.account_deletion`,
  which the function sets and clears; a client setting it has no effect); removes the id from
  `documents.unversioned_contributor_ids`; inserts the sub into `deleted_accounts`; and turns the row
  into an anonymised tombstone (`deleted_at` set; no sub, email, names, avatar or settings; CHECK
  `users_tombstone_anonymous`), kept forever. `purge_trash` removes the trashed personal space after 30
  days. There is no hard user delete (`delete_user_spaces` is gone; `organizer_auth` has no DELETE).
- `deleted_accounts (keycloak_sub primary key, deleted_on date)`: RLS on, no policies, no grants;
  read only through `account_deleted(sub)` (security definer, EXECUTE `organizer_auth` only) and the
  after-insert trigger `t0_deleted` on `users` (`users_refuse_deleted`, security definer), which raises
  42501 `account_deleted` for a deleted sub, also for a sign-in that raced the deletion (the insert waits
  on the unique index while the deletion holds the old row, then sees the tombstone).
- What stays after a deletion: the tombstone's id in `created_by`, `updated_by`, `deleted_by`,
  `archived_by`, `assignee_id`, `completed_by`, revision `author_ids` and snapshots, `link_log` and
  `space_former_members` (ids only, shown as "Deleted user"); invites the user created (other people's
  emails); invites the user accepted (`email` null, `accepted_by` the tombstone, listed as used);
  pending invites other users sent to the user's email; the user's own text inside shared
  content; the trashed personal space until the purge; the sub and date in `deleted_accounts` (forever).
- `users.email` (`citext`, null only for a tombstone) is not unique: it is owned by Keycloak, refreshed
  from the token claims, and two accounts may share it. A plain index `users_email_idx` is for
  looking users up by email (for example an admin or invite-by-email search). The identity key is
  `keycloak_sub`.
- `users.email_verified` (`boolean not null default false`) is stored from the token's `email_verified`
  claim on every sign-in (missing = false). Every invite is bound to an email (`space_invites.email` is
  null only on an accepted invite whose acceptor deleted the account, CHECK `space_invites_email_present`;
  there are no anonymous link invites; a used invite fails with `invite_used` before any email check), so `inspect_invite` and `accept_invite` refuse an
  unverified user (`email_not_verified`, SQLSTATE 42501), after the invite and email checks.
- Invites: the API generates the token (32 random bytes, base64url) and passes only its sha256
  (`token_hash`, 32 bytes) to `create_invite(space, role, email, token_hash)`; the token never reaches the
  database. Expiry is fixed at 7 days, an invite is single use and it grants editor or viewer only.
  `revoke_invite` sets `revoked_at` (the row stays; 55000 `invite_used` / `invite_revoked`); `accepted_by`
  records who accepted (on delete set null); a CHECK keeps used and revoked apart. The status is derived
  (`invite_status`: revoked > used > expired > pending); `list_invites` returns every invite with it (owner
  only, 42501 otherwise).
- `inspect_invite(token_hash)` (the invite screen) and `accept_invite(token_hash)` are security definer
  (pinned `search_path`, qualified names, EXECUTE for `organizer_app` only) and share
  `invite_require_usable` (para-model i.10, D15): the invite first, then the user, in this order: no row
  or a malformed hash (P0002 `invite_not_found`), revoked, used, expired, space trashed (22023
  `invite_revoked` / `invite_used` / `invite_expired` / `space_deleted`), another email (citext compare;
  42501 `invite_email_mismatch`, DETAIL the masked email from `mask_email`: first character, `***`,
  `@domain`), unverified (42501 `email_not_verified`), already a member (23505 `already_member`, DETAIL
  `{"spaceId", "spaceName"}`). Nothing about the space is returned or raised before every check passed.
  `accept_invite` looks up the invite's space without a lock, locks the space (`for share`, so a
  concurrent trash waits or is seen as `space_deleted`), then the invite row (`for update`; the lock order
  of every writer is space, then invite), re-checks, inserts the member (t9_former drops a
  former member row) and sets `accepted_at`, `accepted_by`; a concurrent second accept waits on the lock
  and fails with `invite_used`.
- `space_invites` has no policy and no privilege for `organizer_app` (RLS stays enabled): it is read and
  written only by `create_invite` (sets `created_by` from `app.user_id`), `list_invites` (all invites of a
  space, owner only; the API filters and pages), `revoke_invite`, `inspect_invite` and `accept_invite`, all
  security definer with a pinned `search_path` and EXECUTE for `organizer_app` only. A direct SELECT,
  INSERT, UPDATE or DELETE is 42501, for owners too.
- Members are added only through invites (2026-12-15): `organizer_app` has no INSERT on `space_members`
  (no grant, no policy) and may UPDATE only `role`; members come from `accept_invite` and `t8_owner` (the
  creator of a space, also the personal space at sign-up), both security definer. `t8_owner`
  (`space_add_owner`) re-reads the creator's `users` row `for key share` and raises 42501
  `account_deleted` if it is a tombstone (2026-12-17): a space insert racing its creator's
  `delete_account` waits on the row lock and is refused, or commits first and is handled by it.
  Before a remove, leave or role change the API calls `lock_membership(space, user)` (security
  definer, EXECUTE `organizer_app` only; since 2026-12-17 it locks only when `user` is a member of the
  space and the caller is that user or an owner of the space, else it is a no-op without an error, so a
  viewer or editor cannot hold another member's row or the space until their request ends with 403; the
  checks are plain selects): it takes the member's users row (`for key share`) and the space (`for no key update`) before the membership
  row, the order of `delete_account` (user, space, membership), so such a change racing the member's
  deletion waits instead of deadlocking. A row trigger cannot do this (the executor locks the
  membership row first); a direct `space_members` write that skips the call keeps the old order. `delete_account` finds accepted invites through
  `space_invites_accepted_by_idx`.
- Errors raised by our functions and triggers that the API maps carry a constraint name (`last_owner`,
  `personal_space`, `email_not_verified`, `invite_not_found`, `invite_revoked`, `invite_used`,
  `invite_expired`, `space_deleted`, `invite_email_mismatch`, `already_member`, `account_deleted`), so the API never parses
  message text.
- Only an owner may update a space row (rename, trash; `spaces_update`). The app role cannot hard-delete
  any space or content row (no DELETE grant, no delete policy): rows are removed only by security definer
  functions (`delete_forever`, `empty_trash`, `delete_space_forever`, `purge_trash`, account deletion).
- A personal space is single-user: it is created only by the sign-up trigger (`spaces_insert` rejects a
  client insert with `is_personal`), its only member is its creator as owner (`member_protect_personal`
  rejects other members and changes to that row; the creator's row is removed only with the space), it has no invites
  (`invite_protect_personal`), and it cannot be trashed or deleted by the app role (only
  `delete_account` trashes it and `purge_trash` removes it after that).
- Former members (D5, para-model i.9): `space_former_members (space_id, user_id, left_at)` gets a row (or
  a new `left_at`) when a member leaves or is removed, and loses it when that user joins again (trigger
  `t9_former`, `member_track_former`, security definer, after insert or delete on `space_members`). A
  membership removed together with its space (`delete_space_forever`, `purge_trash`, the trashed spaces
  `delete_account` removes) records nothing; account deletion leaves the other spaces and records rows. RLS: any member reads; `organizer_app` has SELECT only. `shares_space_with`
  is also true for a former member of a space I am a member of, so `users_select` keeps their name and
  email readable.
- Tasks (para-model e.1, D4, D5, D20): `status` is `todo | in_progress | done` (no `cancelled`; `done`
  exactly when `completed_at` is set; `completed_by` (`on delete set null`) is the user who set it done,
  set by trigger `t2_completed` on a transition to done or a new `completed_at` while done (any path:
  PATCH, `complete_task`, undo, `restore_revision`, which records the restoring user), cleared when not
  done, kept otherwise; not
  writable by `organizer_app`, not in `changed_fields`; no backfill), `due_date` is a `date`, `description` plain text (at most 10 000
  code points). `assignee_id` references `users` (`on delete set null`), not `space_members`: leaving the
  space keeps the assignee. Trigger `t1_assignee` (`task_check_assignee`, security definer) requires an
  assignee that is set on insert or changed on update to be a current member (the membership row locked
  `FOR KEY SHARE`), else SQLSTATE 23514 constraint `not_a_member` (API 422); an unchanged former assignee
  stays valid. Indexes for the Tasks view, partial on `deleted_at is null and archived_at is null`:
  `(space_id, due_date, id)`, `(space_id, created_at, id)`, `(space_id, title collate "C", id)`,
  `(space_id, assignee_id)`.
- The API resolves `sub` to `users.id` and inserts the user on first sign-in as `organizer_auth`
  (ADR-009 in [`../architecture/decisions.md`](../architecture/decisions.md)): SELECT, INSERT of
  `keycloak_sub`, `email`, `email_verified`, `idp_name`, `avatar_url`, UPDATE of `email`,
  `email_verified`, `idp_name`, `avatar_url` only (`avatar_url` is the token's `picture`: an `https://`
  URL of at most 2048 printable ASCII characters, `'^https://[!-~]+$'`, CHECK `users_avatar_url_check`,
  else null; `resolveUser` retries without the avatar if the CHECK refuses one), no DELETE, and its policy `users_auth` hides tombstones. Only when no user has the sub it asks
  `account_deleted(sub)`. The insert trigger creates the personal space.
- Every other request runs as `organizer_app` with `app.user_id` set to `users.id`. That role can read
  `id`, `email`, `email_verified`, `idp_name`, `display_name`, `shown_name`, `avatar_url`, `settings`,
  `created_at` and `deleted_at` of itself and of people it shares (or shared) a space with, can update
  only `display_name` and `settings` and only its own row (`users_update`), and cannot read
  `keycloak_sub`.

## Entity registry and dormant rows (migration 0006, ADR-029, ADR-035)

- `entities (id, space_id, kind, version, kind_changed_at, created_at)`: one row per project, area,
  folder, document, task and event id; each per-kind table references it (`<table>_entity_fkey`,
  `(space_id, id)`, on delete cascade). Written only by triggers: `t0_entity` registers an insert and
  refuses an id already registered (42501 `entity_exists`); `t9_entity_gone` removes the registry row
  with the id's last kind row. `organizer_app` reads it (members, RLS) and writes nothing. Kinds of
  projects, areas and folders are immutable (`t1_entity_kind`); kind changes are refused until PR 8
  (`t2_entity_kind`).
- `entities.version` is the version counter of the id; the per-kind `version` is a copy written by
  `bump_version` through `entity_bump_version` (locks and bumps the registry row; refused outside a
  trigger, and under `app.user_id` for a non-editor).
- `dormant` on documents, tasks and events (CHECK `<table>_dormant_check`: Inbox, no folder, not archived
  or trashed): all false until kind changes exist. Hidden by RLS, the partial indexes and an explicit filter in every function reading items; no version, revision or
  update notification (`WHEN (not new.dormant)`); `t9_one_live` (deferred) keeps one live row per id.
  Delete forever deletes the registry row, so every kind row goes with it.

## Model (ADR-019)

- `spaces`: the top level (membership, roles, invites, the personal flag, the space trash).
  `space_id uuid generated always as (id) stored` lets the shared triggers read `new.space_id`, so space
  revisions and notifications carry it. It is NULL inside BEFORE triggers (PostgreSQL computes it
  afterwards), so `meta_changed_fields` ignores `space_id` (immutable everywhere anyway).
- `projects` (title, plain-text description, date-only `deadline`, `status` active|completed with
  `completed_at`), `areas` (flat: title, description), both with `activity_at` (last activity: trigger
  `t2_activity` moves it on any counted change of the row, also archive and trash, and `link_write_log`
  on every logged link add or remove of that project or area (both ends of `project_areas`; `FOR NO
  KEY UPDATE SKIP LOCKED`, so it never waits and cannot deadlock); changes of
  linked items do not move it; no version, revision, notification or `changed_fields` entry, excluded by
  `meta_changed_fields`; not writable by `organizer_app`), and `"column"` (0011, smallint 0 | 1, CHECK
  `<table>_column_check`: the card column of the Active projects / Areas list, 0 left, 1 right; the
  manual order is `"column", position`, indexes `projects_column_idx`, `areas_column_idx`; written by a
  move, create and reopen (`organizer_app` INSERT and UPDATE grant); excluded by `meta_changed_fields`
  like `activity_at` (no version, revision or `changed_fields` entry; never taken from a
  snapshot: `restore_revision` keeps it, except that restoring an active version over a completed
  project puts it into the column with fewer active cards, like a reopen), but `archive_guard` still
  counts it (archived rows are read only for it too) and `notify_change` still sends `<kind>.updated`
  for a change of it alone;
  backfilled: card i of each space's manual order in column i % 2), `folders` (Resources only, nested by `parent_id`, null
  = the Resources root; trigger `t4_cycles` refuses a loop, `t4_depth` more than 20 levels:
  `folder_too_deep`, SQLSTATE 23514). Before both, trigger `t4_0lock` (`folder_lock_tree`) takes
  `pg_advisory_xact_lock(hashtextextended('folders:' || space_id, 0))` on every folder insert with a parent
  and every `parent_id` change, so concurrent tree changes of a space are checked one after the other and
  cannot together form a cycle or exceed 20 levels (item moves do not take it). Titles are trimmed and 1–200 code points (documents 0–200);
  descriptions at most 10 000.
- Items (`documents`, `tasks`, `events`) have exactly one home: `home` (`inbox` | `resources`, default
  `inbox`) and `folder_id` (null = the Resources root; only with `resources`, CHECK `<t>_home_check`;
  composite FK to `folders (space_id, id)`, no action). `home_changed_at` is set by trigger `t2_home` on
  insert and whenever `home` changes (Inbox order, newest arrival first) and cannot be written otherwise.
  `position` is the order in the home. There are no `area_id`, `parent_document_id`, `parent_task_id` or
  `links` columns any more.
  Superseded 2026-12-28 (design, not implemented) by ADR-029 and ADR-030 in
  [`../architecture/decisions.md`](../architecture/decisions.md) ([`capture-classify.md`](../architecture/capture-classify.md)):
  every item is registered in `entities (id, space_id, kind)` and its kind can change (dormant rows); a new
  kind `inbox_entries`; homes `inbox`, `resources` (documents only), `tasks`, `calendar`; tasks and events
  have no `folder_id`.
- Reserved columns (kept for later features): `documents.labels`, `documents.is_pinned`, `tasks.labels`,
  `events.reminders`, `events.attendee_ids`, `events.labels`. Reserved, not used by the API; clients must
  not display or write them (column comments in `schema.sql`). They appear only in the column grants,
  revision snapshots and version restore, and a series split (`following`) copies them unchanged.
- Links (not entities: no version, no revision; ADR-020): `project_areas` (project ↔ area, one row,
  a position per side, unique pair) and `item_links` (exactly one owner of project, area, folder and
  exactly one target of document, task, event; `item_links_one_owner`, `item_links_one_target`; unique pair
  `item_links_pair_idx`). Every FK is composite with `space_id`, so both ends are in the link's space; they
  cascade when an end is deleted. `created_by` is the current user: trigger `t0_link_creator`
  (`link_set_creator`) sets it from `app.user_id` like L4, and `organizer_app` cannot supply it (column
  INSERT grant); only positions can be updated. Triggers on both tables:
  - `t5_link_check` (`link_check`, before insert, invoker so RLS applies): locks the owner, then the target `FOR KEY SHARE` before reading their states (an archive locks the row `FOR UPDATE`, so a link waits for a pending archive and an archive for a pending link), then reads
    `entity_state`: an end not visible or trashed (itself, folder chain, space) is SQLSTATE P0002
    constraint `not_found`; an archived end (itself or under an archived folder) is 55000 `archived`; both in the link's space, else 23514 `cross_space`; a folder links
    only an item with `home = 'resources'` that does not live directly in that folder, else 23514
    `link_folder_target`; a pair at most once, else 23505 `already_linked` (the unique index and constraint
    back it up under concurrency; the API maps all three to 409 `already_linked`). Existing links are never
    checked again: they stay when an end is trashed or moves to the Inbox, and the list queries hide them.
    The allowed pairs are the table shapes (project ↔ area, project/area/folder → item).
    Superseded 2026-12-28 (design, not implemented) by ADR-029 and ADR-034: the target becomes one column
    `item_id` referencing `entities` (the pair index no longer relies on uuids being unique across the
    item tables), and a folder links only a live document in Resources.
  - `t9_log` (`link_write_log`, security definer, after insert or delete, not on position updates): one
    `link_log` row (`op` `linked` | `unlinked`, `owner_type`/`owner_id` = project, area or folder,
    `target_type`/`target_id` = area for `project_areas`, else the item, `link_id`, `created_by` =
    `app.user_id`). A delete cascaded from deleting an end or the space (`purge_trash`, account deletion)
    is not logged.
  - `t9_notify` (`notify_link_change`): `link.created`, `link.deleted`, and `link.updated` when a position
    changed; `id` = the link id, `version` null.
- `link_log` (para-model g): the record of link changes (a project↔area change is read by both ends through
  `link_log_owner_idx` and `link_log_target_idx`); no FK to the ends, so it outlives the link; it cascades
  with its space. `organizer_app` can only select it (viewer, RLS); it is never updated or deleted, and an
  undo (API) is a new row.
- RLS: content and link tables and `link_log` are readable by any member (viewer); insert and update need
  editor; links can be deleted (unlinked) by an editor; content rows have no delete policy; `link_log` has
  no write policy or grant.

## Events: local time, zone, rule (para-model f, ADR-023; EV-01 to EV-07)

- A timed event stores its wall clock `start_local`, `end_local` (`timestamp` without zone) and an IANA
  `timezone` (default `UTC`; the API requires it on create); an all-day event stores plain dates
  `start_date`, `end_date` (end inclusive, the same dates for every viewer, D7). CHECK
  `events_shape_check`: exactly one of the two pairs, per `all_day`, with the end not before the start.
- `rrule` (CHECK `events_rrule_check`: `is_valid_rrule`; CHECK `events_rrule_until_check`: UNTIL is a
  local date-time on a timed event, a date on an all-day one; `tasks_rrule_until_check`: a task's UNTIL
  is a date); `exceptions` jsonb (f.3, default `{}`, CHECK
  `events_exceptions_check`: an object with at most 500 keys, `jsonb_key_count`, and
  `is_valid_exceptions(exceptions, all_day)`: keys `YYYY-MM-DDTHH:MI` (timed) or `YYYY-MM-DD` (all-day),
  real dates, the occurrence's original local start; values exactly `{"cancelled": true}` or
  `{"fields": {…}}` with at least one of `title` (trimmed, 1–200), `description` (≤ 10 000),
  `startLocal`/`endLocal` (timed) or `startDate`/`endDate` (all-day). That a key is an occurrence of the
  rule and an override's end is not before its start are the API's checks. Exceptions share the event's
  version, revisions and `restore_revision`; `changed_fields` names `exceptions`, and the API diffs it
  per key against the snapshot at `baseVersion`);
  `description` plain text ≤ 10 000 code points (`events_description_check`). The old `recurrence` column
  is gone.
- Derived, written by the API only (`@organizer/rules`, the expansion's zone code; never `at time zone`):
  `start_at`, `end_at` (the first occurrence; all-day: the dates at 00:00 UTC, `end_at` the day after
  `end_date`) and `recurrence_end_at` (the end of the last occurrence; null = the series never ends; a single
  event: `end_at`). `meta_changed_fields` excludes them, so they never make a version, are never in
  `changed_fields` and send no notification by themselves; `restore_revision` leaves them: the API writes
  the snapshot's derived values just before calling it (same transaction), so the restored version's
  revision has them.
- Trigger `t0_event_check` (before insert or update): the zone must be one PostgreSQL knows (22023
  `unknown_timezone`) and `start_at` / `end_at` must be present (22023 `event_fields`); both are API 400.
- `events_range_idx (space_id, start_at, recurrence_end_at) where deleted_at is null and archived_at is
  null and not dormant`: the calendar's candidate series (`start_at < to + 1 day` and `recurrence_end_at` null or
  `> from - 1 day`).
- `events_exceptions_idx (space_id) where rrule is not null and exceptions <> '{}' and deleted_at is null
  and archived_at is null`: the calendar's second candidate query (series with moved occurrences, f.3).
- `organizer_app`: INSERT and UPDATE on the local, date, zone, rule, `exceptions` (inserted by the
  "this and following" split, f.4) and derived columns; never `version`, `created_at`, `updated_at` or `*_by`, on insert or update (as
  for every entity table: they are trigger-owned, 42501).

## Routines (para-model e, D21; TK-09 to TK-11)

- A routine is one task with a repeat rule: `tasks.repeat_rule` (CHECK `is_valid_rrule`), `repeat_start`
  (the rule's DTSTART; CHECK: required with a rule), `repeat_mode` (`by_schedule` default |
  `from_completion` | `ask`), `repeat_count` (completions counted for COUNT, default 0).
- `is_valid_rrule(text)` (immutable, grammar only, the same rules as `@organizer/rules` `parseRule`): one
  line, no `RRULE:` prefix, `KEY=VALUE` parts joined by `;`, keys unique, any order; `FREQ` DAILY | WEEKLY |
  MONTHLY | YEARLY (required); `INTERVAL` 1–999; `BYDAY` for WEEKLY a list of MO..SU (no duplicates), for
  MONTHLY one of `1MO`..`4MO` or `-1MO`; `BYMONTHDAY` 1–31 (MONTHLY, one value, not with BYDAY); at most one
  of `UNTIL` and `COUNT` 1–1000; `UNTIL` is a real date `YYYYMMDD` (tasks, all-day events) or a local
  date-time `YYYYMMDDTHHMMSS` without `Z` (timed events; which form an object needs is the API's check);
  nothing else. A COUNT or UNTIL that makes no sense for the start (no date at all) is the API's 400.
- CHECK `routine_needs_start` (a rule needs `repeat_start`).
- `task_completions` (`id`, `space_id`, `task_id`, `completed_at`, `completed_by` (on delete set null),
  `due_date` completed, `next_due_date` (null: no date, one-off task, or the routine ended), `before_state` jsonb
  (status, due_date, completed_at, repeat_rule, repeat_start, repeat_count), `task_version` = the version
  the completion produced; `unique (space_id, task_id, id)`; FK `(space_id, task_id)` → tasks on delete cascade, so deleting a task forever,
  purging, deleting the space or the account removes it). Used for all tasks (one-off and routines). RLS: select for any member (viewer); no
  insert, update or delete grant for `organizer_app`.
- `task_time_logs`: finished work intervals (`ended_at > started_at`, `duration_seconds > 0`) on a task, optionally linked 1-to-1 with a calendar event (`event_id`) and many-to-one with a completion (`completion_id`, composite FK `(space_id, task_id, completion_id)` → `task_completions (space_id, task_id, id)` on delete set null; partial index `task_time_logs_completion_idx`).
- `complete_task(task, base_version, next_due, ended)` (security definer; editor or owner): works for both one-off tasks and routines. For a one-off task (`repeat_rule is null`), sets `status = 'done'`, `completed_at = now()`, inserts a `task_completions` row without changing `repeat_count`. For a routine, the API locks
  the task, checks `baseVersion`, computes the next date in TypeScript (`@organizer/rules`) and calls it in
  the same transaction. It re-checks access (`task_require_editable`: P0002 `not_found`, 42501 viewer,
  55000 `archived`) and the version (22023 `base_version_ahead` / `base_version_stale`). Not ended: `due_date` = next (null allowed), `status` todo,
  `completed_at` null, `repeat_count + 1`; ended: `status` done, `completed_at` now(), `repeat_rule` null,
  `repeat_count + 1`. In both cases it inserts one `task_completions` row and automatically links all unlinked `task_time_logs` of that task (`completion_id is null`) to the new completion. Completing a one-off task via `UPDATE tasks SET status = 'done'` outside `complete_task` triggers `t9_task_one_off_completion` (`task_log_one_off_completion`, security definer) which logs the `task_completions` row and links unlinked `task_time_logs`.
- `undo_task_completion(task, completion, base_version)` (security definer): works for both one-off tasks and routines. Only the latest completion
  (highest `task_version`) and only while the task is at that version and `base_version` equals it (else
  22023 `base_version_stale`; above it `base_version_ahead`); unknown completion P0002 `not_found`.
  Restores `before_state` as a new version and deletes the row (unlinking any `task_time_logs` via `on delete set null`). Its new revision carries
  `revisions.undid_version` = the completion's `task_version` (migration 0004, ADR-028, the Activity
  feed's `completion_undone`): it writes a row to `undo_marks` (`txid`, `task_id`, `undid_version`; owner
  only, no grants, like `restore_marks`) before its update, `write_revision` reads it for that task in the
  same transaction and inserts it with the revision, and the mark is deleted after the update; no
  revision row is ever updated. Both functions write with
  `app.completing` set, honoured only for the table owner (`is_completing`, the `is_system_move` pattern);
  the other security definer functions that write tasks (`delete_forever`, `empty_trash`,
  `delete_space_forever`, `purge_trash`, `trash_remove_entry`) clear it on entry, so a forged marker
  never reaches them.
- Trigger `t1_routine` (`task_routine_guard`, invoker): outside those functions, `repeat_count` resets to
  0 when `repeat_rule` or `repeat_start` changes, and a routine cannot become done (insert done with a
  rule, or status changed to done while a rule is set after the update): 23514 `use_complete` (API 422).
  Setting a rule on a task that is already done is allowed.
- `restore_revision` restores `repeat_rule`, `repeat_start`, `repeat_mode` and `due_date`, never
  completion rows; `repeat_count` is not written (no grant): `t1_routine` resets it when the rule or start
  changes, else it keeps counting the logged completions. `organizer_app` may insert and update
  `repeat_rule`, `repeat_start`, `repeat_mode`, never `repeat_count`.

## Trash

- `spaces`, `projects`, `areas`, `folders`, `documents`, `tasks` and `events` have `deleted_at` and
  `deleted_by`. Moving a row to the trash sets `deleted_at`; trigger `t2_trash` (`trash_set_deleted_by`)
  sets `deleted_by` to `app_user_id()` when `deleted_at` becomes non-null and clears it on restore (a client
  value is ignored). `deleted_by` is not a metadata field (`meta_changed_fields` skips it), so the
  `delete`/`restore` revision lists only `deleted_at`.
- Only the trashed row is marked. `folder_state(folder)` is `'trashed'` when the folder or a folder above it
  is in the trash, `'archived'` when one is archived (see Archive), `'live'` otherwise, NULL for an unknown
  or invisible folder. `item_is_active(type, id)` (document, task, event) is true when the item's own
  `deleted_at` and `archived_at` are null, its folder chain is live (or it has no folder) and its space is
  not in the trash. So trashing a folder or a whole space hides everything
  under it, and restoring brings it back unchanged. Neither is security definer (RLS applies).
- `list_trash(space, section default null, q default null)` returns the rows of a space of all six content
  kinds whose own `deleted_at` is set (`entity_type, id, title, deleted_at, deleted_by, section, purge_at`);
  rows hidden by a trashed folder are not listed, they count in the folder's `trash_items_inside(folder)`
  (items in its subtree not trashed themselves, stopping at subfolders trashed separately; the API calls
  it only for the folders of the returned page). `section` is `inbox` (items in the Inbox), `projects`, `areas` or `resources`
  (folders and items in Resources); another value raises 22023. `q` is a case-insensitive literal title
  search (`ILIKE` with `%`, `_` and `\` escaped). `purge_at` = `deleted_at` + 30 days. Any member may
  call it (viewers read the trash); a non-member gets 42501. The API pages it (deleted_at desc, id).
- Delete forever (para-model d.3, ADR-024, D31; owner only, not undoable): `delete_forever(type, id)`,
  `empty_trash(space)` → `(deleted, skipped jsonb)`, `delete_space_forever(space, confirm_name)`. A
  non-member (or a trashed space, for the first two) gets P0002 `not_found`, a non-owner 42501; the row is
  locked `FOR UPDATE` and `deleted_at` re-read: not in the trash 55000 `not_in_trash` (`empty_trash`
  skips such an entry and returns it as `{type, id, title}`). `delete_space_forever` also refuses a
  personal space (23514 `personal_space`) and a name that is not exactly the title (22023
  `name_mismatch`). All three, and `purge_trash`, remove an entry with one routine,
  `trash_remove_entry(type, id)`: a space with its revisions and link log (the FKs cascade the rest); a
  folder with its subfolders hidden with it and every item in them, after moving items trashed separately
  to the Inbox and detaching subfolders trashed separately to the Resources root (appended, under
  `app.system_move`, which is set right before these moves and cleared right after; they stay in the
  trash); any other row by itself; then the `revisions` and `link_log` rows (as owner or target) of every
  removed row. Hard deletes notify `<kind>.deleted`.
- A space is trashed by its owner (`spaces_update`); a personal space cannot be trashed
  (`personal_space`). `accept_invite` refuses an invite to a trashed space (`space_deleted`).
- `purge_trash(older_than interval default '30 days')` (cron, as the database owner; not executable by
  `PUBLIC`) removes every entry trashed longer ago than the interval with `trash_remove_entry` (spaces
  first, then projects, areas, folders and items; each locked and re-read), so with its revisions and link
  log; links go with their ends (cascade). Items and subfolders trashed separately inside a purged folder
  are moved out and keep their own timer. Personal spaces are never purged. Revisions are kept until their
  object is deleted forever (ADR-016, D31).
- `restore_revision(type, id, version)` (H2): the snapshot's restorable fields become a new version
  (`op = restore`, `restored_from` set). Editor or owner (42501 otherwise); never a space (P0002). It never
  changes `deleted_at` and is not a checkpoint. Projects: title, description, deadline, status,
  `completed_at`, position; areas: title, description, position; folders: title, `parent_id`, position;
  documents: only title, `home`, `folder_id`, position (never content, ydoc, `plain_text`); tasks: every
  metadata field with `home` and `folder_id` (the snapshot's assignee if it is the current assignee or a
  current member, else null: a restore never fails on an assignee who left); events: every metadata
  field (local times, dates, zone, rule, exceptions) with `home` and `folder_id`, never the derived
  instants (the API recomputes them). Cycle, `folder_too_deep`, the home CHECK and the position CHECK apply
  through the triggers and constraints; the API checks the target folder is live first
  (`parent_trashed`). A snapshot folder that no longer exists for the caller (deleted forever by
  `purge_trash`, or invisible; `folder_exists`) is replaced: an item goes to the Inbox (`home = 'inbox'`,
  `folder_id` null; API `movedToInbox: true`), a folder to the Resources root (`parent_id` null; API
  `movedToRoot: true`); a folder that still exists, even in the trash, is kept. An active snapshot
  restored over a completed project gets a new position after the last active project
  (`position_after`). Restoring the current state creates no version.
- Grants (L2, UPDATE only): `organizer_app` has `UPDATE` on every column of the seven entity tables except
  `created_by`, `updated_by`, `deleted_by`, `archived_by` (and the generated `spaces.space_id`, and
  `home_changed_at`), and on `documents` also not `content`, `ydoc`, `plain_text`, `has_unversioned_changes`
  (written only by the co-editing functions, ADR-018). It has no `DELETE` on them. No function is executable
  by PUBLIC; the API roles get them back explicitly; only triggers and the FK actions on account deletion
  (run as the table owner) change them. INSERT is column-level too: only the columns the API creates
  with (never `version`, `created_at`, `updated_at`, `updated_by`, `deleted_*`, `archived_*`,
  `home_changed_at`, nor the co-editing columns `content`, `ydoc`, `plain_text`,
  `has_unversioned_changes`, `unversioned_contributor_ids`, `content_updated_at` of documents; 42501).
  `created_by` is insertable only on `spaces` (the `spaces_insert` policy checks it), and (L4)
  `bump_version` overwrites it (and so `updated_by`) with `app.user_id` whenever it is set; only without it
  (the sign-up trigger, the superuser) is a supplied `created_by` kept.
- Errors carry constraint names for the API: `cycle` (a folder tree loop), `folder_too_deep` (more than 20
  folder levels) and `cross_space` (a `space_id` change), all SQLSTATE 23514. A reference to a folder,
  project or area of another space fails its composite FK (23503).

## Archive (ADR-021, para-model c)

- `projects`, `areas`, `folders`, `documents`, `tasks` and `events` have `archived_at` and `archived_by`
  (not `spaces`). Trigger `t2_archive` (`archive_set_archived_by`) sets `archived_by` to `app_user_id()`
  when `archived_at` becomes non-null and clears it when it is cleared; `organizer_app` has no UPDATE grant
  on `archived_by` (L2), and `meta_changed_fields` skips it, so an archive revision lists only
  `archived_at`. No expiry. The list and Inbox indexes are partial on `deleted_at is null and archived_at is
  null`.
- Only the archived row is marked. `folder_state(folder)` is `'trashed'` if the folder or one above it is
  trashed, else `'archived'` if one is archived, else `'live'` (trash wins). `item_state(type, id)` is
  `trashed` / `archived` / `live` (NULL if unknown or invisible); `item_is_active` is `item_state = 'live'`;
  `entity_state(type, id)` covers all six kinds (and the space). The API's visible expression (GET by id)
  includes archived rows; the active expression (lists) excludes them and everything under an archived
  folder.
- Read only (`t1_archived`, `archive_guard`, before update, invoker): on an effectively archived row (own
  `archived_at`, or for folders and items an archived folder above it) any metadata change other than
  `archived_at` and `deleted_at` raises SQLSTATE 55000 constraint `archived` (API 409). `home`,
  `folder_id`, `position` and `parent_id` may change in the update that clears `archived_at` (unarchive to
  the Inbox) or `deleted_at` (restore `{ toInbox: true }`), and while `app.system_move` is honoured
  (`is_system_move`: only for the table owner, so only inside `delete_forever`, `empty_trash` and
  `purge_trash`; a client setting it gains
  nothing). A task's `assignee_id` set to NULL by the table owner passes: the FK action on account
  deletion (`on delete set null`); leaving a space no longer touches it (D5).
  `archived_at` may be cleared but not moved to another time while archived. Trashing and
  restoring an archived row is allowed; it stays archived. `t1_archived_place` (`archive_place_check`, on
  insert and on a `folder_id` / `parent_id` change of items and folders) refuses a target folder whose
  chain is archived (55000 `archived`; only `app.system_move` is exempt); it locks the target folder
  `FOR KEY SHARE` before reading its state, so a create or move into a folder whose archive (`FOR UPDATE`)
  is not yet committed waits for it and then gets 409.
  `restore_revision` of an archived object raises 55000 `archived`. `collab_store_document` and
  `collab_create_checkpoint` clear `app.system_move` on entry.
- `archive_candidates(owner)`, `archive_preview(type, id)` (`unique_count`, `shared_count`) and
  `archive_container(type, id, base_version, action keep|archive|inbox)` (invoker): the project or area row
  `FOR UPDATE`, `base_version` above the current one 22023 `base_version_ahead` (API 422), below 22023
  `base_version_stale` (API 409 conflict; the API answers the PATCH-shaped 409 first), already archived 55000 `archived`, a viewer 42501; then the
  linked items `FOR UPDATE` in id order, the unique ones (linked by no other active project or area; folder
  links do not count) computed from that set; `archive` sets their `archived_at`, `inbox` moves those not
  in the Inbox there (appended); `keep` moves nothing; finally the project or area is archived (links
  kept). Returns `affected` (rows the action changed) and `shared`.
- Co-editing: `collab_check_access` returns at most `viewer` for an effectively archived document;
  `collab_store_document(doc, ydoc, content, plain_text, edited_at default null)` refuses one (P0002)
  unless `edited_at` (the time of the last edit in the store, the co-editing server's clock; NULL = now)
  is not later than the archive time (the earliest `archived_at` of the document and the folders above
  it). That final store of edits made before the archive is written like any store (content only: no
  revision, no new version; `document_archive_time` locks the folder chain `FOR KEY SHARE`). `edited_at`
  comes from the co-editing server's clock and `archived_at` from the database's: the hosts must be
  clock-synced (NTP). `collab_create_checkpoint` writes nothing for an archived document (current version,
  flag kept; the contributors are kept in `documents.unversioned_contributor_ids`, not metadata, and merged
  into the next checkpoint's authors if still members; non-member contributors are dropped before they
  are kept, 2026-12-17) and raises P0002 for a content restore of one. `collab_load_document` returns `(ydoc,
  space_id)`. The co-editing server stores pending edits on `document.archived` (that document) and
  `folder.archived` (the loaded documents of that space) before making connections read-only.
- `purge_trash` never deletes archived rows that are not effectively trashed. In a purged folder's subtree,
  items trashed separately and more recently are moved to the Inbox first and such subfolders are detached
  to the Resources root, each appended after the last sibling (under `app.system_move`); they stay in the trash with their own timer.

## Search and batch resolve (para-model i.6, i.7)

- Search is a literal, case-insensitive substring (`ILIKE '%q%' ESCAPE '\'`, the API escapes `\`, `%` and
  `_`), any language, from 2 characters in titles; document text only when the query has a run of 3
  letters or digits (2026-12-16). Extension `pg_trgm`; GIN trigram indexes `<table>_title_trgm_idx`
  on `title` of projects, areas, folders, documents, tasks and events, and `documents_plain_text_trgm_idx`
  on `documents.plain_text` (written by `collab_store_document`). The old `documents.search` column
  (`tsvector`, fixed to `'russian'`) is gone.
- `ILIKE` is not leakproof, so under RLS the planner never uses the trigram indexes (the policy must run
  first) and a search read every row of the user's spaces (about 1.1 s, `CHANGELOG.md` 2026-12-16).
  Since the follow-up (ADR-026) the ids come from `search_candidates(p_pattern, p_pass, p_limit,
  p_boost_space, p_after_rank, p_after_at, p_after_id, p_after_type)` → `(type, id, updated_at, rank)`:
  - security definer, owned by the table owner, `search_path = pg_catalog, public, pg_temp`, every name
    qualified; `EXECUTE` for `organizer_app` only (revoked from PUBLIC, `organizer_auth`,
    `organizer_collab`);
  - the spaces come only from `app.user_id` and `space_members` (no or an unknown `app.user_id`: no rows;
    trashed spaces excluded), never from an argument; it returns no title or text;
  - visibility as the route: not trashed, not under a trashed folder (chain computed once per call);
    archived included;
  - `p_pass = 'title'` (the six kinds) or `'text'` (documents whose `plain_text` matches and title does
    not); `rank` 0 for `p_boost_space` (if the caller is a member), 1 for the rest; order `rank,
    updated_at desc, id, type`; the cursor is the last row returned (all four or none; `p_after_type`
    only in the title pass); `p_limit` 1–101; bad input is 22023; the text pass with a pattern (after
    unescaping `\x` to x; `%` and `_` break a run) without a run of 3 `[[:alnum:]]` characters is 22023
    with constraint `search_text_too_short` (400 `invalid_request` in `mapDbError`; 2026-12-16). It
    assumes a UTF-8 libc ctype, where `[[:alnum:]]` and pg_trgm's word characters are both `iswalnum`
    (Unicode Alphabetic plus decimal digits, the API's `[\p{Alphabetic}\p{Nd}]`; pinned in
    `db/tests.sql`, a C ctype fails there);
  - plan: for each kind, of two forms planned with the pattern (`EXPLAIN` through `EXECUTE … USING`) the
    one with the lower estimated cost: per space a `LIMIT` over the btree `<table>_search_idx (space_id,
    updated_at desc, id)` filtered by the pattern (stops after the limit when hits are common), or one
    query over `space_id = any(...)` (one trigram bitmap scan and a top-N sort when hits are rare); the
    function is `volatile` only because of `EXPLAIN`;
  - `app.search_form` (`per_space` | `all`) forces a form for the tests (no `EXPLAIN` then); it changes
    only the plan. Each statement takes a new snapshot, so the route's RLS re-read of the page must stay;
  - a 2-character pattern has no trigram, so in document text a rare or absent one would read the text of
    every document of the user (0.5–0.8 s on the step 9 data): the text pass needs a run of 3.
- The route (`apps/api/src/content/search.ts`) asks for `limit + 1` title candidates, then (if short and
  `hasTextRun(q)`; else `textSearched: false`) text candidates, and reads the page rows by id under RLS
  as `organizer_app` (title, `homePath`, snippet, `entity_state` for `archived`); a row RLS hides then
  is dropped.
- `resolve_items(uuid[])` (security definer, `organizer_app` only): for each distinct id, `visible` if a
  project, area, folder, document, task or event with that id is in a space the caller is a member of
  (the API then reads it under RLS), else only `no_access` (a row exists) or `purged` (none); no data of a
  row the caller cannot see. Leaking the existence of a uuid is accepted (2026-12-12).

## Live updates: channel `organizer_changes`

Changes are pushed to clients as: `pg_notify` → API `LISTEN` → Server-Sent Events (`GET /api/stream`, see
`CLAUDE.md`, Live updates, and ADR-017) → the client refetches.

- Trigger `t9_notify` (function `notify_change`) runs `AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW` on
  `spaces`, `projects`, `areas`, `folders`, `documents`, `tasks` and `events`; trigger `t9_notify` (function `notify_member_change`) on
  `space_members` and `space_invites`.
- They call `public.organizer_send_notify('organizer_changes', payload)`, schema-qualified; that small
  function calls `pg_catalog.pg_notify`. The functions have a fixed `search_path = pg_catalog, public`, so
  the caller's `search_path` cannot redirect the call. The payload is small JSON with no row data (NOTIFY
  payloads are limited to 8000 bytes), exactly these four keys:

  ```json
  {"type": "<kind>.<op>", "id": "<uuid>", "spaceId": "<uuid>", "version": 3}
  ```

  - `kind`: `space`, `project`, `area`, `folder`, `document`, `task`, `event` (the table's kind); `link`
    (`id` = the link id, `version` null; `created`, `updated` on a position change, `deleted`, also when
    cascaded); `member` (`id` = the
    member's `user_id`) and `invite` (`id` = the invite id), whose `version` is `null`.
  - `op`: `created` (INSERT); `deleted` (`deleted_at` set, i.e. moved to the trash, or a hard DELETE such as
    `purge_trash`, with `id` and `version` from `OLD`); `restored` (`deleted_at` cleared); `archived` /
    `unarchived` (`archived_at` set / cleared; the six content kinds); `updated` (any other
    change; for members a role change, for invites the acceptance).
  - Creating a space sends `member.created` (the owner row, trigger `t8_owner`) and `space.created`; accepting
    an invite sends `member.created` and `invite.updated`; revoking one `invite.deleted`.
- An `UPDATE` of the seven entity tables notifies only when a metadata field changed (the same rule as
  `meta_changed_fields`, which ignores `version`, `updated_at`, `updated_by`, `ydoc`, `content`,
  `plain_text`, `has_unversioned_changes`, `content_updated_at`, `space_id` and `home_changed_at`) or a new version was created. So a no-op
  update and a document content edit (`ydoc`, `content`, `plain_text`) send nothing through the trigger, and
  a document checkpoint or content restore sends `document.updated` with the new version.
- `collab_store_document` (the co-editing server's autosave, ADR-018) sends its own payload on the same
  channel: `{"type": "document.content", "id", "spaceId", "contentUpdatedAt"}` (ISO 8601 UTC, milliseconds).
  The API forwards it like the others (every member of the space, viewers too).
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
`content` is derived from it at each save by the co-editing server (`apps/collab`, `@blocknote/server-util`,
ADR-018), which stores through `collab_store_document`: `ydoc`, `content`, `plain_text` (from the same
blocks, `blocksToPlainText`), `has_unversioned_changes = true` and `content_updated_at` only (no revision, no
new version). `plain_text` is the searched text (trigram index `documents_plain_text_trgm_idx`, para-model i.6), so a
store keeps search current.

- `has_unversioned_changes` belongs to the content: a content store sets it, a checkpoint
  (`collab_create_checkpoint`) clears it, and any other update (API metadata changes, `restore_revision`)
  keeps it, whatever it supplies.
- A checkpoint creates a revision only when the flag is set. Its `content` column holds the block tree (never
  a Yjs copy), `contributor_ids` the users whose edits went in, `created_by` the requester of a manual
  checkpoint or content restore (NULL for an automatic one), and `restored_from` the version a content
  restore came from (`op = restore`).
- Every other revision (metadata through the API, tasks, events, the other kinds) has `content` NULL ("content
  unchanged"), `created_by` the current user and `contributor_ids = {created_by}`. The content at version N is
  that of the latest revision at or below N with non-null `content` (`document_content_at`, `'[]'` if none).
- The document snapshot in `revisions.snapshot` carries no `content`, `plain_text`, `ydoc` or
  `content_updated_at`.

## What `tests.sql` covers

A run of `tests.sql` prints 1117 `ok:` lines (on 2026-12-21): one per call of `test.check(...)`,
`test.fails(...)`, `test.fails_c(...)`, `test.zero_rows(...)` and the notification helpers
`test.one_notice(...)` / `test.no_notice(...)` / `test.notices_are(...)`, counted per execution (some sections
run their checks in a loop). Count them with `pnpm db:test 2>&1 | grep -c 'ok:'`. Groups:

- `is_valid_rrule` is checked against the shared RRULE vectors
  (`packages/rules/src/rrule-vectors.json`, also used by the `@organizer/rules` tests); `run.sh` passes the
  file's content as the psql variable `rrule_vectors` (no file path inside the server).
- Review item 16: `write_revision` records a restore only for a row marked in `restore_marks` (migration
  0002); the settings `app.revision_op` and `app.restored_from` are no longer read.
- Undo marks (migration 0004): `undo_task_completion` sets `revisions.undid_version` only on its own new
  revision (the completion's `task_version`) and leaves every older revision unchanged (md5 of their row
  text before and after); `organizer_app` cannot update `undid_version`, and `organizer_app`,
  `organizer_collab` and `organizer_auth` cannot insert into or read `undo_marks` (42501).
- Error checks assert the exact SQLSTATE, and for errors raised by our own functions and triggers also a
  message fragment or the constraint name; a self-test shows that `test.fails` rejects a wrong code or message.
- `keycloak_sub` is required for a live user and unique; two users with different `keycloak_sub` may share
  an email.
- Names and account deletion (ADR-025): `shown_name`, the `display_name` and `settings` checks, own row
  only, column grants; `delete_account` refuses `sole_owner` (DETAIL), a client cannot trash a personal
  space with `app.account_deletion`; after a deletion: the anonymised tombstone, the `deleted_accounts`
  row, the solely owned trashed space deleted, former member rows, the trashed personal space, the
  assignee kept, `unversioned_contributor_ids` cleared without a version, accepted invites kept without
  their email (also in a space already left; `list_invites` shows them used with a null email,
  `inspect_invite` answers `invite_used`), a pending invite to the email untouched,
  `space_invites_email_present`, `users_avatar_url_check`, `t8_owner` refusing a deleted creator
  (`account_deleted`), a second `delete_account` 42501 `account_deleted`, a tombstone cannot update its row, the
  notifications (`member.deleted`, `space.deleted`); `account_deleted`, the trigger `t0_deleted`, no hard
  delete and no tombstone access for `organizer_auth`, EXECUTE grants, security definer with pinned
  `search_path`, `deleted_accounts` without policies or grants; `purge_trash` removes the trashed
  personal space and keeps the tombstone.
- Sign-up creates a personal space and an owner membership; `spaces.space_id = id`, and every space
  revision carries it; each entity writes revision 1 on create; a new item is in the Inbox with
  `home_changed_at` set.
- Updates bump the version and record `changed_fields`; no-op updates and document autosaves do not create
  versions; checkpoints do, with all contributors and the content (no Yjs copy, `created_by` NULL when
  automatic); a second checkpoint without changes does nothing; a metadata revision stores content NULL,
  `created_by` and `contributor_ids = {created_by}`.
- Delete and restore from the trash write the right `op`; `restore_revision` creates a new version
  (`op = restore`, `restored_from` set) and leaves older revisions unchanged; it never changes `deleted_at`;
  restoring the current state creates no version; an unknown version or a space fails (P0002); a document
  restore changes only the title (content, `plain_text` and Yjs state untouched, not a checkpoint); a folder
  restore brings its parent back and refuses a cycle; an item restore brings its home and folder back; a
  project restore its status; a viewer gets 42501.
- Stale writes (`WHERE version = $base`) touch zero rows; `changed_fields_since` returns the union of later
  changes.
- Isolation: another user sees none of the data or history, and the app role cannot read `keycloak_sub`; a viewer can read but not
  write; an editor can write but not hard-delete (no DELETE grant) or manage members; nobody (owners
  included) inserts members directly or moves a membership (UPDATE of `role` only); invites work once, only
  for the right email, and store only a hash; `inspect_invite` and `accept_invite` check in the documented
  order (not found, revoked, used, expired, space trashed, email mismatch with only the masked email,
  unverified, already a member with the space), revoking keeps the row, statuses are derived, and the
  invite functions are security definer with a pinned `search_path`, executable by `organizer_app` only.
- Integrity: references to a folder of another space, an Inbox item with a folder, a newly set assignee
  who is not a member (`not_a_member`), `space_id` changes (also the generated `spaces.space_id`), invalid events and done tasks without
  `completed_at` are rejected; items have no `area_id`, `parent_*_id` or `links`; removing the last owner is
  rejected; a personal space cannot be trashed or deleted (also by a non-owner role with a DELETE grant, or
  with a forged temp `pg_class`), created by a client, given other members or invites, and its owner row
  cannot be changed or removed; `accept_invite` refuses an unverified email (`email_not_verified`).
- Projects, areas, folders: a project is completed exactly when `completed_at` is set; titles are trimmed,
  1–200 code points (documents may be empty), descriptions at most 10 000; areas have no parent; folders nest
  20 levels, a 21st level and a move that would push a subtree past 20 are `folder_too_deep`, a loop is
  `cycle`; deleting a folder deletes its subfolders.
- Links: `project_areas` and `item_links` reject cross-space ends (`cross_space`), duplicates
  (`already_linked`), no or two owners and no or two targets (CHECKs), malformed positions, missing or
  disallowed pairs, trashed ends and ends under a trashed folder (`not_found`, also for a non-member), and
  folder links to an Inbox item or an item of that folder (`link_folder_target`); existing links stay when
  an end is trashed or moved to the Inbox; only positions can be updated; a viewer reads but
  cannot link, reorder or unlink; an editor reorders and unlinks (the item never moves); deleting an item,
  project or area deletes its links; `created_by` is the current user and cannot be supplied (forced also
  for the table owner when `app.user_id` is set). `link_log` gets a row on link and unlink, none on a position
  change; `organizer_app` cannot insert, update or delete it; viewers read it, non-members do not;
  `purge_trash` removes links with their ends without logging them, and the log of every purged object and
  of a purged space; restoring
  a project or item version leaves links and the log unchanged.
- Live updates: a payload has exactly the keys `type`, `id`, `spaceId`, `version`; exactly one notification
  on `organizer_changes`, with the expected payload, for each create, update, trash, restore and hard delete
  of a project, area and folder, and each create, update and hard delete of a document, task and event, for
  trashing and restoring a task (`deleted` / `restored` with the new version), for creating, renaming,
  trashing and restoring a space, for adding a member, changing their role and removing them, and for
  creating and revoking an invite; `member.created` and `invite.updated` on accepting an invite;
  `space.deleted` and the cascaded `member.deleted` when a space is hard-deleted; `link.created`,
  `link.updated` and the cascaded `link.deleted` for links; none for a no-op link update, a
  no-op task update, a `ydoc`-only or `content`/`plain_text`-only document update; `document.updated` with
  the new version for a document checkpoint. For this section the
  tests replace `public.organizer_send_notify` with a recording version that writes each call to
  `test.notices` (no `search_path` shadowing), and restore the real one afterwards (a check confirms the restored body calls
  `pg_catalog.pg_notify`); they do not test delivery
  over `LISTEN` (the API test `apps/api/src/stream.db.test.ts` does).
- L4: a new project, area, folder, document, task and event records the current user as `created_by` and
  `updated_by`; a new space that supplies another user's `created_by` is still owned by the current user.
- INSERT grants: `organizer_app` cannot supply the co-editing columns of a document (`content`, `ydoc`,
  `has_unversioned_changes`, `unversioned_contributor_ids`, `plain_text`, `content_updated_at`), nor
  `archived_at`, `deleted_at`, `created_by`, `updated_by`, `deleted_by`, `archived_by`, `version`,
  `created_at` of a content row, nor `home_changed_at`, nor `deleted_at` of a space (42501).
- Tasks: the status enum has no `cancelled`; `due_date` is a date; a description of 10 001 characters is
  rejected; a non-member assignee (insert, update; another user in a personal space) is `not_a_member`; an
  assignee who leaves keeps the task, which stays editable (also setting the same assignee again), and
  cannot be set on another task; `restore_revision` keeps a departed snapshot assignee only while current,
  else null, and keeps a current member.
- Routines: `repeat_mode` values and the four columns; `is_valid_rrule` accepts the grammar and rejects
  every case outside it (prefix, case, empty part, unknown and forbidden keys, INTERVAL 0/1000, COUNT
  0/1001, UNTIL with COUNT, impossible UNTIL dates, BYDAY misuse, BYMONTHDAY with BYDAY); a rule without
  `repeat_start`; `organizer_app` cannot write `repeat_count` or `task_completions`; a routine cannot be
  updated or inserted done (`use_complete`, also with a forged `app.completing`), a rule may be set on a
  done task; `complete_task` (stale and ahead versions, not a routine, the completion row and its
  `before_state`, one revision with `due_date` and `repeat_count`, "No date", the ending completion);
  `undo_task_completion` (not the latest, stale, unknown, another task's, after another edit; restores
  as a new version and deletes the row; undoing the final completion); `repeat_count` reset on rule or
  start change, kept on a mode change; `restore_revision` restores the rule fields and keeps completions;
  archived 55000; a viewer reads completions but cannot complete, a non-member reads none and gets
  `not_found`; an editor completes; `organizer_auth` cannot execute the functions; `delete_forever`
  (which clears a forged `app.completing`), `empty_trash`, `purge_trash` and `delete_space_forever` delete
  the completions; account deletion keeps a shared space's completions (`completed_by` the tombstone).
- Events: the columns and `events_range_idx`; `is_valid_rrule` accepts a local date-time UNTIL and rejects
  malformed ones; `events_shape_check` (missing end, end before start, dates on a timed event, times on an
  all-day one, end date before start date); `t0_event_check` (`unknown_timezone` on insert and update,
  `event_fields`); `events_rrule_check`; `events_rrule_until_check` and `tasks_rrule_until_check`; the description limit; 500 exceptions accepted, 501 and a non-object
  rejected; `is_valid_exceptions`: date keys and overrides on an all-day event, local ones on a timed
  event; the other key form, unreal dates, `cancelled: false`, mixed or empty values, unknown or
  other-kind fields, untrimmed or empty titles, a long description, and switching `all_day` with keys of
  the old form rejected; `organizer_app` cannot UPDATE `version`, `created_at`, `updated_at`, `*_by`,
  `home_changed_at` or `tasks.repeat_count` (42501); a change of only the derived instants makes no version, and `changed_fields` names the local
  field, not the derived one; `restore_revision` restores the local fields and leaves the derived ones; the
  column grants of `organizer_app`.
- Former members: a row on removal and on leaving, dropped on rejoining; readable by members (a viewer
  too), not by the former member; no client insert, update or delete; `shares_space_with` and
  `users_select` keep a former member's name and email readable; deleting a space records no row,
  account deletion records one per shared space left.
- Trash and homes: trashing sets `deleted_by` and writes a `delete` revision whose `changed_fields` is only
  `deleted_at`; a trashed folder hides its subfolders and their items (`folder_state`, `item_is_active`)
  without marking them, and restoring brings them back; the Inbox is not affected; `list_trash` lists
  trashed rows for an editor and refuses a viewer; a trashed space hides all its content (the Inbox too) and
  its invites cannot be accepted; `home_changed_at` stays while `home` stays and is set when it changes (the
  revision lists `home` and `folder_id`, not `home_changed_at`).
- Column grants (L2): `organizer_app` cannot update `created_by`, `updated_by` or `deleted_by` of any of the
  seven entity tables, nor `home_changed_at` (42501); the triggers still set `updated_by` and `deleted_by`.
- Moves and RLS per entity: a folder cannot move into another space and an item not into a folder of another
  space (FK); an editor can insert and update projects, areas, folders, documents, tasks and events, a
  viewer can do neither.
- Order keys: `is_valid_position` accepts fractional-index keys and rejects malformed ones; the CHECK
  rejects a malformed `position`.
- Account deletion clears `created_by`, `updated_by` and `deleted_by` of the user's content in other
  people's spaces without a new version (the triggers let the FK's `set null` through; `created_by` is not a
  metadata field).
- Co-editing (`organizer_collab`, ADR-018): the role has no SELECT, INSERT, UPDATE or DELETE on any table
  (direct statements fail with 42501) and executes exactly the six `collab_*` functions (security definer,
  pinned `search_path`) and no other function of `public` (PUBLIC executes none), which `organizer_app` and
  `organizer_auth` cannot execute; with `app.user_id` set it still cannot run `create_invite`,
  `accept_invite` or `has_role` (42501); `organizer_app` cannot update `content`, `ydoc` or
  `has_unversioned_changes` (42501), and setting `app.checkpoint`, `app.author_ids` or
  `app.revision_source` itself has no effect (no version, flag kept, authors and source not forged);
  `collab_create_checkpoint` refuses a non-member `created_by` (22023) and a restore without stored
  changes (55000), and silently drops null and non-member contributors (2026-12-17: mixed lists, all
  dropped (the checkpoint is still written, empty `contributor_ids`), the archived branch's
  `unversioned_contributor_ids` and a restore are covered); `collab_resolve_user`
  maps a known `sub` and returns NULL for an unknown one; `collab_check_access` returns the role, NULL for
  non-members, a trashed document, a trashed space or a trashed folder above the document (and the role
  again once the folder is restored); `collab_store_document` stores without a version or
  revision, sets the flag and `content_updated_at`, sends exactly one `document.content` notification and
  fails for a trashed document (P0002); a store, then a rename through the metadata path (which keeps the
  flag; the API cannot clear it), then a checkpoint gives a content revision; `collab_create_checkpoint`
  creates nothing without unversioned changes, records a manual initiator and a content restore (`op =
  restore`, `restored_from`); `collab_store_document` sets `plain_text` and an `ILIKE` substring matches it;
  `document_content_at` and `collab_load_content_at` return the content valid at a metadata-only version;
  `collab_load_content_at` fails (P0002) for version 0, a version above the current one and a version
  before any content.
- Archive: the six tables have `archived_at`, `archived_by` and the triggers `t1_archived`, `t2_archive`
  (spaces none); `organizer_app` may update `archived_at`, not `archived_by`; archiving sets `archived_by`
  and a revision listing only `archived_at`; an archived item, an item or subfolder under an archived
  folder, an archived project or area cannot be edited, moved, completed, reordered or restored to a version
  (55000 `archived`); unarchiving or restoring from the trash may change only the home fields; trashing and
  restoring keeps an archived row archived; `folder_state` is `archived` for an archived folder and its
  subfolders and `trashed` wins; `app.system_move` set by a client gains nothing, set by the table owner it
  exempts only the home fields; an item whose folder is archived is unarchived into the Inbox in the same
  update; restore `{ toInbox: true }` of an archived-then-trashed item; no new link to or from an archived
  project, area, folder or item (or one under an archived folder), removing one is allowed, a trashed end is
  still `not_found`; `archive_preview` counts (completed projects count, archived areas and folder links do
  not, trashed items are skipped); `archive_container` keep / archive / inbox, `base_version_ahead`, stale
  `base_version_stale`, unknown action, already archived, a viewer 42501; notifications `task.archived`,
  `task.unarchived`, `folder.archived`, `folder.unarchived`; `collab_check_access` at most viewer for an
  archived document (owners too) or one under an archived folder, `collab_store_document` refuses them and
  clears `app.system_move`; an assignee who leaves stays on an archived task; `purge_trash` of a
  folder holding an archived, separately trashed item (to the Inbox) and an archived, separately trashed
  subfolder (to the root, with its contents), and never of archived rows that are not trashed.
- Trash: viewers list the trash; sections, `purge_at`, `trash_items_inside` and the literal title search;
  non-members get nothing; `delete_forever` and `empty_trash` (owner only: 404 non-member first, 403
  others, 409 `not_in_trash` for a live or merely hidden row) remove the object with its links,
  revisions and link log, keep the other ends; a folder holding an archived, separately trashed item and
  subfolder (moved to the Inbox / detached to the root, still trashed and archived) with `delete_forever`,
  `empty_trash` and `purge_trash`; `app.system_move` cleared after every call; a client setting it gains
  nothing; `delete_space_forever` (not in the trash, personal, non-member, editor, name compared exactly)
  removes the space with its content, revisions, link log and memberships; `collab_store_document`
  accepts edits made before `archived_at` (no revision, no version) and refuses later ones.
- Search: `pg_trgm` installed, no `tsvector` column left, the seven trigram indexes and the six
  `<table>_search_idx`; `search_candidates` is security definer, owned by the table owner, `search_path`
  pinned, executable only by `organizer_app`; for a member: both passes, the visibility rules, the
  order, the boost inside the pass, keyset paging and input checks (22023); a non-member, a removed
  member, a member of a trashed space only, no `app.user_id` and an unknown one get no candidates with
  any pattern, boost space or crafted cursor; a temp `space_members`, `spaces`, `documents` and
  `pg_temp.app_user_id()` with `search_path` `pg_temp` first change nothing; `organizer_app` cannot
  create functions in `public`; `resolve_items` is
  security definer and executable only by `organizer_app` (not `organizer_auth`, `organizer_collab`,
  PUBLIC); a member gets `visible` (duplicates once, null ignored), an unknown id `purged`; a non-member
  gets only `no_access` / `purged`.
- Maintenance: `purge_trash` removes records trashed longer ago than the interval (an old trashed folder with
  its subfolders and the items in them, old trashed projects and areas, an old trashed space with its
  folders and items) together with their versions and keeps newer trash; deleting a user removes
  memberships and the personal space.

## Not covered

- Performance under load and partitioning of `revisions`.
- The application server code that sets `app.user_id` and calls these functions.
