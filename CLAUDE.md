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

## Domain rules

- PARA model (ADR-019, `docs/architecture/para-model.md`): a space (table `spaces`) holds projects, areas
  (flat), folders (Resources, nested, at most 20 levels) and items (document, task, event). Every item has
  exactly one home (ADR-037, 0008, per-table CHECKs `<table>_home_check`): the Inbox (`home = 'inbox'`) or
  its kind's home: documents Resources (`home = 'resources'`, `folder_id` null = the Resources root), tasks
  `tasks`, events `calendar` (never a folder). Folders link documents only (`link_folder_target`). Projects, areas and folders link items (`item_links`, the item by id: `item_id`, 0007) and
  projects link areas (`project_areas`); links are not entities. Each user has a personal space.
- A personal space is single-user, enforced in the schema: `is_personal` is set only by the sign-up trigger
  (a client insert with it is rejected by RLS, and it is immutable); its only member is its creator as owner
  (no other members, that row cannot be changed or removed); it has no invites; the API role cannot trash or
  delete it (only `delete_account` trashes it, `app.account_deletion` honoured only for the table owner,
  and `purge_trash` removes it 30 days later).
- Users and accounts (para-model i.8, ADR-025): `users.idp_name` is the token's name (refreshed on
  sign-in), `users.display_name` the name set in Organizer (nullable, trimmed, 1–100); the shown name
  everywhere (members, former members, assignees, the inviter) is the generated column `shown_name` =
  `coalesce(display_name, idp_name, 'Deleted user')`. Email and avatar come from the token (avatar: the
  `picture` claim, an absolute `https://` URL of at most 2048 printable ASCII characters, else null; CHECK
  `users_avatar_url_check`). Account
  deletion (`delete_account`, security definer, always `app.user_id`) keeps the row forever as an
  anonymised tombstone (`deleted_at`; no sub, email, names, avatar, settings), so authorship, assignees,
  completions and revision authors stay valid and show "Deleted user"; its sub goes to
  `deleted_accounts` (forever; no user is ever created again for it: `account_deleted()` in
  `resolveUser`, trigger `t0_deleted`). There is no hard user delete. Lock order of every writer: a
  space before its invites (`accept_invite` looks the space up first); accept and `delete_account` take
  the user row first (accept `for key share`, the deletion `for update`), then the space, then the invite,
  so an accept racing its own deletion waits and gets 403 `account_deleted`; a membership change (remove,
  leave, role) takes the member's user row (`for key share`) and then the space (`for no key update`)
  first: the API calls `lock_membership(space, user)` before the UPDATE or DELETE of `space_members`
  (security definer, `organizer_app` only; it locks only when `user` is a member and the caller is that
  user or an owner of the space, else a no-op without an error, 2026-12-17).
- Access is granted per space by role (owner, editor, viewer) and enforced in PostgreSQL by Row Level Security. The client and the API never replace that check.
- Members are added only through invites (decided 2026-12-15): `organizer_app` has no INSERT on
  `space_members` (no grant, no policy; 42501 for owners too) and may UPDATE only `role`; members come only
  from `accept_invite` and the security definer space triggers (`t8_owner`: the creator of a new space, also
  the personal space at sign-up). Leaving and removing (DELETE) and role changes stay.
- Invites are read and written only through security definer functions (`create_invite`, `list_invites`,
  `revoke_invite`, `inspect_invite`, `accept_invite`; owner checks inside, `organizer_app` only):
  `organizer_app` has no privilege and no policy on `space_invites` (42501 for owners too), so no client
  can revive, extend, forge (`created_by` is always `app.user_id`) or delete an invite.
- Tasks (para-model e.1, i.9): status `todo | in_progress | done`, `due_date` a date, description plain
  text (≤ 10 000). `assignee_id` references `users`: a newly set assignee must be a current member (trigger
  `t1_assignee`, 422 `not_a_member`); an assignee who leaves stays (a former member). Leaving or being
  removed records a `space_former_members` row (dropped on rejoin; members read it; their name and email
  stay readable through `shares_space_with`).
- Routines (para-model e, D21, TK-09–TK-11): a routine is ONE task with `repeat_rule` (RRULE subset, dates
  only: `is_valid_rrule` in the database, `@organizer/rules` in TypeScript, which fast-forwards the start so
  the cost does not depend on its age), `repeat_start`, `repeat_mode`
  (`by_schedule | from_completion | ask`) and `repeat_count`. Completing it (`complete_task`, security
  definer) logs a `task_completions` row and moves the due date by the rule (the API computes the date);
  the last completion (UNTIL passed or COUNT reached) sets it done and clears the rule. Only the latest
  completion can be undone, and only while the task is at the version it produced (a new version; the
  row is deleted). A routine is never set done by PATCH or create (trigger `t1_routine`, 422
  `use_complete`); `organizer_app` cannot write `repeat_count` or `task_completions`.
- Events (para-model f, ADR-023, EV-01–EV-07): an event stores local time plus a zone: timed events
  `start_local`/`end_local` (wall clock) and an IANA `timezone` (required on create; changing it keeps the
  wall clock and moves the instant, EV-04 c3); all-day events plain dates `start_date`/`end_date` (end
  inclusive, the same dates for every viewer, D7). `rrule` is the same RRULE subset (`UNTIL` a local
  date-time `YYYYMMDDTHHMMSS` for timed events, a date for all-day events and tasks); `exceptions` (jsonb,
  ≤ 500 keys, f.3) lives in the event row: keyed by the occurrence's original local start
  (`YYYY-MM-DDTHH:mm`, all-day `YYYY-MM-DD`; a moved occurrence keeps its key), values exactly
  `{ "cancelled": true }` or `{ "fields": { … } }` (`title`, `description`, `startLocal`/`endLocal` or
  `startDate`/`endDate` per kind; CHECK `events_exceptions_check` with `is_valid_exceptions`), sharing the
  event's version, revisions and restore; a key must be an occurrence of the current rule (the API).
  `start_at`, `end_at` (the first occurrence; all-day: the
  dates at 00:00 UTC, `end_at` the day after `end_date`) and `recurrence_end_at` (end of the last
  occurrence, null = never ends, a single event: `end_at`) are derived by the API with the one zone code
  (`@organizer/rules` `seriesBounds`, `localToInstant`: a nonexistent local time moves forward by the gap,
  an ambiguous one takes the earlier instant), never by `at time zone`; they make no version and are not
  in `changed_fields`; on a version restore the API writes the snapshot's derived values just before
  `restore_revision`, so the new revision has them. Expansion (`expandSeries`) runs
  in floating local time, at most 1000 occurrences per series and 5000 per request (422
  `range_too_large`); it drops cancelled keys and applies overrides (`modified`). A series PATCH edits the
  whole series; `…/occurrences/:key` scope `this` is "only this event", `all` the series PATCH and
  `following` splits the series: the old one ends before the occurrence (UNTIL, a COUNT converted), a
  new event (own history, no parent link) starts at it with the change, the overrides from it onward
  and copies of the old one's links. Overrides follow a series time change (2026-12-15): a new start
  under the same rule pattern shifts every key and override time by the same wall-clock difference
  (a rule with BYDAY, BYMONTHDAY or an Nth weekday: only the time-of-day difference, keys keep their
  dates; all-day there: no shift).
- Search (para-model i.6, NV-05): a literal, case-insensitive substring (`ILIKE '%q%'`, `\`, `%`, `_`
  escaped; `pg_trgm` trigram indexes on the seven titles, `documents.plain_text` and `inbox_entries.text`; no `tsvector`) of the
  titles of projects, areas, folders, documents, tasks, events, inbox entries and of document and inbox entry text, across every space
  the user is a member of (any role). Trash is excluded (own, under a trashed folder, a trashed space);
  archived rows are included with `archived: true` (own or under an archived folder). Under RLS the
  planner cannot use the trigram indexes (`ILIKE` is not leakproof), so the ids of a page come from
  `search_candidates` (ADR-026; security definer, `organizer_app` only, `search_path` pinned): the
  caller's live spaces only from `app.user_id` and `space_members` (never an argument), ids only
  (`type, id, updated_at, rank`), the route's visibility, one pass at a time (`title`: seven kinds,
  `text`: documents and inbox entries whose title does not match, merged by rank, updated_at, id), `rank, updated_at desc, id, type`, stopping after the
  limit (at most 101; the text pass refuses a pattern without a run of 3 letters or digits, 22023
  `search_text_too_short`). The route then reads those rows by id under RLS; never search content
  tables directly.
- Every change to every entity (space, project, area, folder, document, task, event) leaves a full snapshot in `revisions`. Restoring an old version adds a new revision; history is never rewritten. Deleting forever (owner only: delete forever, empty trash, delete a space forever, or the 30-day purge) removes the object together with its revisions and `link_log` rows (D31); it is not undoable. Exception (2026-12-12): links between entities are not entity revisions; every add and remove is a row in `link_log` (ADR-020, written by a trigger, never updated), undone one entry at a time with `POST /api/link-log/:logId/undo` (the undo is logged too); version restore never touches links.
- Archive (ADR-021): projects, areas, folders and items can be archived (no expiry). Archived objects are read
  only for everyone, owners included, enforced in the database (trigger `t1_archived`, 409 `archived`):
  only unarchive and trash are allowed; a folder's subfolders and items are archived with it (not marked).
  They stay readable by id (`archivedAt`, `archivedBy`) and are hidden from every working view; archiving
  and unarchiving are revisions. Completing a project and archiving it are separate.
- Document text is a block tree (BlockNote) co-edited in real time through Yjs; it is saved by the collaboration server as checkpoints. Tasks, events, projects, areas and folders are edited with a `baseVersion` and a field-level conflict check, not co-edited.
- Inbox entries (capture-classify §4, ADR-036, 0009): table `inbox_entries` (kind `inbox`): `title`
  (trimmed, ≤ 200, may be empty), `text` (plain, ≤ 10 000), `home` always `inbox`, `folder_id` always null
  (CHECK `inbox_entries_home_check`), `dormant`; RLS, triggers (registry, versions, revisions,
  `inbox.*` notifications, archive, trash) like tasks. Projects and areas may link them (`link_check`),
  folders never; `link_log.target_type` `inbox`. Shown as the title, else the first line of the text,
  else "Untitled" (`inboxEntryLabel` in `@organizer/shared`; lists carry `firstLine`).
- Entity registry (ADR-029, ADR-035, capture-classify.md 2.1–2.3): every project, area, folder, document,
  task, event and inbox entry id has one (seven kinds) `entities` row (kind, version); `t0_entity` registers each insert and refuses
  (42501 `entity_exists`) an id already registered; `organizer_app` only reads it (RLS: members). The kind
  of a project, area or folder is immutable (55000); an item's kind changes only through
  `change_item_kind` (below). `entities.version` is the counter; the per-kind `version` is a copy written
  by `bump_version` (registry row locked). Delete forever deletes the `entities` row (the cascade removes
  every kind row). `dormant` (documents, tasks, events, inbox entries) is trigger-maintained, never
  written by `organizer_app`; a dormant row is hidden by RLS, the partial indexes and an explicit filter
  in every function reading items (`tests.sql` lint over security definer functions), makes no version,
  revision or notification (also on insert and delete, 0010: delete forever sends one deleted message,
  for the live kind); a deferred `t9_one_live` keeps exactly one live row per id, of the registry kind.
- Type change (capture-classify.md 2.2, 5.2, 5.4, 6, 7; ADR-030, ADR-033, ADR-035, ADR-038; 0010):
  `change_item_kind(id, kind, base_version, values, restore_version?)` (security definer,
  `organizer_app` only; P0002 not visible or trashed, 42501 viewer, 55000 `archived`, 22023
  `base_version_ahead` / `base_version_stale`) writes a `kind_marks` row (owner only, removed before it
  returns) and `entities.kind`, `kind_changed_at = now()`; `t2_entity_kind` puts the old kind's row to
  sleep (Inbox, no folder) and wakes the new kind's dormant row (its values, overridden by `values`) or
  inserts it (first time, with `values`); the item lands in the Inbox; links are untouched. While the id
  is marked, `bump_version` always bumps (`entities.version + 1`), `write_revision` writes exactly one
  revision of the new kind with `kind` (and `home` when it left another home) in `changed_fields` (op
  `restore` with `restored_from` for a cross-kind restore), and the only notification is
  `entity.kind_changed`. The API computes `values` (DB column names, `kind_change_columns`): the dormant
  values (`item_dormant_values`, editors) or the carry-over, then the request's `fields`. Carry-over
  (`apps/api/src/content/carry-over.ts`, section 6): only the first time a kind's row is created; title;
  text (inbox `text`, document `plain_text`, task/event `description`) into the new kind's text (a
  document: one paragraph block per line, `textToBlocks` in `@organizer/shared`, `content` and
  `plain_text`, `ydoc` null); task due date → all-day event on it; event start date → task due date;
  nothing else. ADR-038: a task's or event's empty title → the first line of the text (≤ 200), else
  "Untitled" (a document takes the first line or stays empty); an event without a date source → all-day
  on `today` (zone `UTC`); a timed event needs a zone from its dormant event row or `fields.timezone`
  (else 400); text cut at 10 000 code points on a line boundary → `warnings:
["description_truncated"]`. Waking never rewrites a document's `content` / `plain_text` (collab owns
  them; only the first insert sets them); `fields` that move a woken series' start re-key its overrides
  like a series PATCH (`seriesExceptions`). A write that waited on a type change of its item (the row
  it locks went dormant meanwhile: PATCH, complete, archive, move, Send, another type change) answers
  409 `conflict` with `current: null` and `conflictingFields: ["kind"]` (`lockLive` re-reads
  `entities.kind`), not 403.
- Send (capture-classify.md 5.3): only from the Inbox (409 `not_in_inbox`), an inbox entry 422
  `not_classified`; task → `tasks`, event → `calendar`, document → `resources` (a folder: 404 / 422
  `cross_space` / 409 `parent_trashed` / `archived`; `folderId` for a task or event 400); a stale
  `baseVersion` conflicts only when the kind changed since; a normal update (revision, `<kind>.updated`).
- `link_check` reads the target's kind with `entity_kind_share` (security definer, `organizer_app` only;
  membership first, then `for share`; a role session needs `app.user_id`), so a
  link racing a type change waits for it and sees the new kind; a link is deleted by id whatever its
  target's kind (ADR-036).
- Schema changes are additive migrations (`db/migrations/NNNN_name.sql`); an applied migration is never
  edited (the runner refuses a changed checksum). `db/schema.sql` is no longer edited on its own: it is the
  snapshot of baseline plus migrations and changes only together with a new migration (see "Schema changes").

## Schema changes

- `db/migrations/0001_baseline.sql` is the schema as frozen on 2026-12-26; every change after it is a new
  file `NNNN_name.sql` (next number, lower-case name), applied by `pnpm db:migrate` in its own transaction.
- One change = three edits in the same commit: the new migration; the same objects in `db/schema.sql`
  (the snapshot, the same text for replaced functions); `pnpm db:codegen`. Then `pnpm db:test` (tests.sql on
  the migrated schema) and `pnpm db:check-snapshot` (schema.sql and the migrations dump equal, privileges
  included; CI fails otherwise). Never edit a migration that is in `main`.
- The runner (`packages/db/src/migrate.ts`, no library): `MIGRATION_DATABASE_URL` (never `DATABASE_URL`),
  `MIGRATIONS_DIR` (default the repository's `db/migrations`), `MIGRATION_LOCK_TIMEOUT` (each file's
  `lock_timeout`, default `10s`); takes `pg_advisory_lock(7302026001)`, keeps
  `schema_migrations(version, name, checksum, applied_at)`, refuses (nothing applied, exit 1) when an
  applied file changed or is missing, and refuses a login that can `SET ROLE` to `organizer_app`,
  `organizer_auth` or `organizer_collab` (run it as the owner, `organizer_owner`). Bundle for the api image:
  `pnpm --filter @organizer/db build:migrate` → `packages/db/dist/migrate.js` (`node migrate.js`).
- Restores in revisions (0002): `write_revision` records `op = restore` / `restored_from` only for a row
  marked in `restore_marks` (by `mark_restore`, which checks the whole call stack: only `restore_revision`
  called as a top-level statement, nothing after it, as the API does; a superuser session may add frames;
  or by `collab_create_checkpoint`); the GUCs `app.revision_op` / `app.restored_from` are no longer read. TEMP on
  the database is revoked from PUBLIC.
- Item link lookups by target (0003, historical): partial indexes on the three old target columns, because under
  RLS the planner cannot use an expression index (`coalesce` is not leakproof). Replaced in 0007 by
  `item_links_item_idx`: filter the plain column `item_id = any(…)`.
- Activity feed (0004, ADR-028): indexes `task_completions_feed_idx`, `link_log_feed_idx`
  (`space_id, created/completed_at desc, id desc`), the partial `revisions_done_task_idx` (task revisions
  done or with `undid_version`) and `revisions_undid_idx` (`entity_id, undid_version`); column
  `revisions.undid_version` (null except on the revision `undo_task_completion` produces: the task version
  the undone completion produced), set as that row is inserted: `undo_task_completion` writes
  `undo_marks` (owner only, no grants; the `restore_marks` pattern) and `write_revision` reads it;
  revisions are never updated; `apps/api/src/activity-index.db.test.ts` checks the plans.
- Entity registry (0006, ADR-029, ADR-035): table `entities (id, space_id, kind entity_kind, version,
kind_changed_at, created_at)`, one row per project, area, folder, document, task and event (backfilled);
  composite FKs `<table>_entity_fkey` `(space_id, id)` on delete cascade; `dormant` (+ CHECK
  `<table>_dormant_check`) on documents, tasks, events; triggers `t0_entity`, `t9_entity_gone`,
  `t1_entity_kind`, `t2_entity_kind`, deferred `t9_one_live`; `t3_bump_update`, `t9_revision_update`,
  `t9_notify_update` (the UPDATE firings, `WHEN (not new.dormant)`); `not dormant` in the item policies
  and list/trigram/search indexes (same names); `entity_bump_version`;
  `apps/api/src/entity-version.db.test.ts` checks the registry lock across sessions.
- Item links by id (0007, capture-classify.md 11, 14 PR 4): `item_links.item_id` (not null, composite FK
  `item_links_item_fkey` `(space_id, item_id)` → `entities`, on delete cascade) replaces `document_id`,
  `task_id`, `event_id` (dropped with `item_links_one_target`, `item_links_target_idx` and the 0003
  indexes); pair index `item_links_pair_idx` `(coalesce(project_id, area_id, folder_id), item_id)`, lookup
  index `item_links_item_idx (item_id)` (plain column, usable under RLS: queries filter
  `item_id = any(…)`; `apps/api/src/link-index.db.test.ts` checks the plans as `organizer_app`).
  `link_check`, `link_write_log` (`link_log.target_type` = the registry kind at the time of the change),
  `archive_candidates` and `archive_container` take the kind from `entities`; a non-item id is 404
  `not_found`. Not additive: rollback across it only by the pre-migration dump (runbook).
- Homes (0008, ADR-037): tasks moved to `tasks`, events to `calendar` (`folder_id` null; trash and
  archive state copied from the topmost trashed / archived folder of the old chain), folder links to
  tasks and events deleted (`link_log` `unlinked`, `created_by` null), home CHECKs per table,
  `t5_link_check` folder rule documents only; system changes: `system_marks` + `mark_system_change`
  (owner only, no grants; read through `system_marked`, security definer) keep `updated_by`,
  `deleted_by`, `archived_by` and write a revision with `source = 'system'`, no authors, `created_by`
  null; `restore_revision` restores an old task/event snapshot in Resources into Tasks / Calendar;
  `trash_section(item_home)`: an item's Trash and Archive section is its home (`inbox`, `resources`,
  `tasks`, `calendar`); folders are `resources`. Not
  additive for rollback: only the pre-migration dump restores an older release (runbook).
- Inbox entries (0009): table `inbox_entries`, indexes `inbox_entries_inbox_idx`, `…_title_trgm_idx`,
  `…_text_trgm_idx`, `…_search_idx` (`where not dormant and deleted_at is null`), helper
  `entity_table(entity_type)`; added to `entity_unregister`, `entity_check_one_live`, `item_state`,
  `item_is_active`, `entity_state`, `resolve_items`, `search_candidates` (title pass; text pass over
  documents and inbox entries), `list_trash`, `delete_forever`, `empty_trash`, `purge_trash`, `archive_container`,
  `restore_revision`, `link_check`, `link_write_log` and the dormant guard lint of `tests.sql`.
- Type change (0010, capture-classify.md 2.2, 9): table `kind_marks` (owner only), `kind_marked`,
  `kind_change_columns`, `entity_kind_share`, `change_item_kind`, `item_dormant_values`;
  `t2_entity_kind` (`entity_kind_change`, now security definer) does the switch; `entity_register`,
  `bump_version`, `write_revision`, `notify_change` honour the mark; `meta_changed_fields` ignores
  `dormant`; `item_set_home_changed_at` also sets `home_changed_at` when a row wakes or sleeps;
  `link_check` locks the kind; `collab_load_document` (dropped and recreated) also returns `content`
  while `ydoc` is null; `collab_seed_document`, `is_seeding` (and `document_content_guard` honours it);
  `collab_store_document`, `collab_create_checkpoint` and
  `collab_lock_document_version` handle a dormant document. Only new and replaced objects, no data
  change: rolling back the application needs no schema rollback.
- Card columns (0011, decision 70): `projects.column`, `areas.column` (smallint 0|1, default 0; backfill
  i % 2 of each space's manual order); indexes `projects_column_idx`, `areas_column_idx`; `organizer_app`
  INSERT and UPDATE on it; excluded from `meta_changed_fields`: a column-only move makes no version or
  revision but still notifies `<kind>.updated` (same version); written only by create, reopen and `…/move`;
  `archive_guard` (replaced) still counts it, so archived rows are read only for it; never restored from a
  snapshot, but `restore_revision` (replaced) puts a project restored active over a completed one into the
  column with fewer active cards, like a reopen.
- Capture-classify enums (0005, ADR-034): new values `item_home` `tasks`, `calendar` and `entity_type`
  `inbox`, new type `entity_kind` (`inbox, document, task, event, project, area, folder`); unused until
  later capture-classify PRs (an enum value cannot be used in the transaction that added it).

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

## Auth

- Every API route needs a valid Keycloak access token (`Authorization: Bearer <token>`, header only); the verified
  identity is resolved to our user (see the flow below). Mark a route public with `config: { public: true }` (only `GET /health`,
  `GET /health/ready`, their aliases `GET /api/health` and `GET /api/health/ready` (bodies `{ status, version }`; HEAD answers each of them like GET without a body, in collab too,
  `version` = `APP_VERSION`), `GET /api/client-config` and `POST /api/client-errors` so far). Failures get 401, `WWW-Authenticate: Bearer error="invalid_token"`, body `{"error":"unauthorized"}`.
  When the signing keys cannot be fetched (Keycloak unreachable, timeout, bad JWKS response; `@organizer/auth`
  `createKeySet`, `AccessTokenError` reason `unavailable`) the answer is 503 `{"error":"auth_unavailable"}` with
  `Retry-After: 10` (logged at error); a token whose key was fetched before keeps working (the last fetched
  key set is the fallback when a refetch fails).
  The token must carry the client role `user` of client `organizer` (`resource_access.<OIDC_CLIENT_ID>.roles`
  contains `user`; Keycloak: in `default-roles-myapps`, `docs/deploy/keycloak-organizer-client.md`),
  checked last by `@organizer/auth` (reason `no_access`, `NO_ACCESS`): a valid token without it gets 403
  `{"error":"no_access"}` (not 401, no `WWW-Authenticate`, no user resolved); collab rejects the connect with `no_access`.
  Unknown routes get 401 without a token and 404 `{"error":"not_found"}` with one. `request.user` is `{ id, sub } | null` (null on public routes); protected handlers narrow it.
- Flow: verify the token → `resolveUser` (as `organizer_auth`: select by `keycloak_sub`; if missing or email/name changed, `insert … on conflict (keycloak_sub) do update … where distinct`, then select). The insert's triggers create the personal space and the owner membership; concurrent first sign-ins end with one user. Only when the select misses, `account_deleted(sub)` (`organizer_auth` only) is asked: a deleted account's sub gets 403 `{"error":"account_deleted"}` and nothing is created (also when the insert races the deletion: trigger `t0_deleted`, 42501). The sign-in refreshes `email`, `email_verified`, `idp_name` and `avatar_url` (the `picture` claim read by `@organizer/auth` `avatarUrlOf`: a string starting `https://`, ≤ 2048 characters, printable ASCII only (U+0021–U+007E), a URL with a host and no user or password; anything else, or no claim, stores null), never `display_name`. A token without `email` gets 403 `{"error":"missing_email"}`; other `UserForbiddenError` reasons 403 `{"error":"forbidden"}`. `users.email_verified` is stored from the
  `email_verified` claim on every sign-in (missing = false); accepting an invite needs a verified email
  (`inspect_invite` / `accept_invite` raise `email_not_verified`, SQLSTATE 42501: 403). Any unexpected error answers 500 `{"error":"internal_error"}` (details only in the log).
- Routes: `GET /api/me` → `{ id, name, displayName, customName, email, emailVerified, avatarUrl,
preferences: { theme, weekStart, style }, personalSpaceId }` (`name` = `displayName` = the shown name,
  `customName` the name set in Organizer or null; preferences from `users.settings`, Zod defaults
  `system`, `monday`, `calm`); `PATCH /api/me` `{ displayName?: string | null, preferences?: { theme?:
system|light|dark, weekStart?: monday|sunday|saturday, style?: calm|vivid } }` → Me (last write wins, no `baseVersion`;
  preferences merged key by key; notifies nothing; `organizer_app` may UPDATE only `display_name` and
  `settings` of its own live row, `users_update`; a request that raced its own deletion gets 403
  `account_deleted`); `GET /api/me/deletion-check` → `{ blockedBy: [{ id, name }] }` (live shared
  spaces where I am the only owner); `DELETE /api/me` `{ confirmEmail }` → 204 (`confirmEmail` compared
  case-insensitively, no trim, else 400 `{ error: "email_mismatch" }`; a second, concurrent deletion
  403 `account_deleted`; 409 `{ error: "sole_owner", spaces: [{ id,
name }] }`; `delete_account` in one transaction: deletes the trashed shared spaces I alone own, leaves
  every shared space (former member rows; `member.deleted`; invites stay; those I accepted lose their
  `email` (null, CHECK `space_invites_email_present`: only an accepted invite may), pending invites others
  sent to my email are untouched; the spaces of those accepted invites are locked first), trashes my
  personal space (`space.deleted`), clears me from `unversioned_contributor_ids`, records my sub in
  `deleted_accounts` and anonymises my row). Client flow after the 204 (ADR-025): the client drops only
  its own tokens (no RP-initiated logout) and starts an auth request with `kc_action=delete_account`;
  Keycloak's own page confirms and deletes the Keycloak user (success: Keycloak's page, no redirect); the
  Organizer kc_action return page handles `kc_action_status=cancelled|error` ("Your sign-in account was
  not deleted", never success); deploy checklist `docs/deploy/keycloak-account-deletion.md`.
  `GET /api/client-config` (public) → `{ minVersion: { ios, android }, latestVersion: { ios, android } }`
  (CE-07, from the env); `POST /api/client-errors` (public; a valid Bearer token, if any, adds the user id;
  any auth failure is ignored) `{ route, message, stack?, version, userAgent }` (Zod `ClientErrorReport`, strict,
  stack ≤ 8 KB, body ≤ 16 KB else 413) → 204, logged at `warn` as `clientError` with `userId?`, `ip`; never
  document content; 20 per minute per IP and per user (in memory, per process) else 429 `rate_limited`;
  the web reports route-boundary errors, `error` and `unhandledrejection` (deduplicated, ≤ 10 per page
  session). `trustProxy` is `['loopback','uniquelocal']` (the shared Caddy reaches the API over Docker);
  `GET /api/spaces` → `{ spaces: [{ id, name, role, isPersonal, version, memberCount }] }` (Zod `SpaceListEntry`; spaces visible by RLS; `isPersonal` means my own personal space;
  `version` is the `baseVersion` of a rename; `memberCount` the current members, counted under RLS).
- Space routes (`apps/api/src/routes/spaces.ts`, shapes in `@organizer/shared`): `POST /api/spaces` `{ name }` → 201
  SpaceSummary; `PATCH /api/spaces/:id` `{ name, baseVersion }` → 200 (E2 like every PATCH: missing `baseVersion` 400, too high 422,
  the name changed since 409 `conflict` with `current` (SpaceSummary) and `conflictingFields: ["name"]`; SpaceSummary has `version`); `DELETE /api/spaces/:id` → 204 (soft: to the trash);
  `POST /api/spaces/:id/restore` → 200 SpaceSummary (owner; the only space route that reaches a trashed space);
  `GET …/:id/members` → `{ members: [{ userId, name, email, avatarUrl, role }] }` (`?former=true`: the former members
  `{ members: [{ userId, name, email, avatarUrl, leftAt }] }`, newest first; a deleted account has
  the name "Deleted user" and `email` null; `former` not `true`/`false` 400); `PATCH …/members/:userId` `{ role }` → 200 Member;
  `DELETE …/members/:userId` → 204; `POST …/invites` `{ email, role: editor|viewer }` → 201 `{ id, email, role, expiresAt, url }`
  (`url` = `${WEB_BASE_URL}/invite/<token>`, shown once; only the sha256 is stored, 7 days, single use);
  `GET …/invites?status=&limit=&cursor=` (owner) → paginated
  `{ items: [{ id, email, role, status, createdAt, createdBy, expiresAt, acceptedAt?, acceptedBy?, revokedAt? }], nextCursor }`
  (`email` null only for a used invite whose acceptor deleted the account)
  (para-model i.10), every invite, newest first (`createdAt desc, id desc`); `status` a comma list of
  `pending|used|expired|revoked` (derived: revoked > used > expired > pending; absent: all);
  `DELETE …/invites/:inviteId` (owner) → 200 the now revoked Invite (`revoke_invite` sets `revoked_at`, the
  row stays; 409 `invite_used` / `invite_revoked`, unknown 404); `GET /api/invites/:token` →
  `{ spaceId, spaceName, inviterName, inviterAvatarUrl, role, expiresAt }` (`inviterName`, `inviterAvatarUrl` null if that account is gone);
  `POST /api/invites/accept` `{ token }` → 200 SpaceSummary. Any token string that is not an `InviteToken`
  is 404 `invite_not_found` on both routes (the router's `maxParamLength` is 1000, `MAX_PARAM_LENGTH` in
  `app.ts`: a longer `:token` segment matches no route: 404 `not_found` with a valid token, 401 without, through
  `frameworkErrors`). The request log redacts
  `/api/invites/<token>` to `/api/invites/[redacted]` (`redactUrl`, req serializer set in `buildApp`). Both through `inspect_invite` / `accept_invite` (security definer, organizer_app only),
  invite first, then the user (D15), in this order: a token that is not an `InviteToken` (checked by the
  API) or no row (also a purged space's) 404 `invite_not_found`; revoked 410 `invite_revoked`; used 410
  `invite_used`; expired 410 `invite_expired`; space trashed 410 `space_deleted`; the invite's email is
  not mine (citext, case-insensitive) 403 `invite_email_mismatch` with `maskedEmail` (first character of
  the local part, `***`, `@domain`; nothing without a local part: `***`); my email not verified 403
  `email_not_verified`; already a member 409 `already_member` with `spaceId`, `spaceName`. No space data
  before every check passed. Accept locks the invite row (`for update`) and its space (`for share`, so a
  concurrent trash is seen: 410 `space_deleted`), re-checks, adds the member
  (a former member row is dropped) and sets `accepted_at`, `accepted_by` in one transaction; a concurrent
  second accept of the token gets 410 `invite_used`; two invites of one user accepted at once: one 200, the
  other 409 `already_member`.
- Content routes (`apps/api/src/routes/content.ts`, helpers in `apps/api/src/content/`, shapes in
  `@organizer/shared` `content.ts`): `GET /api/spaces/:id/documents`, `…/events?from=&to=` (both required, `to > from`, ≤ 366 days; event rows
  (series, not occurrences: use the calendar) with `start_at < to` and `recurrence_end_at` null, `> from` or
  `start_at >= from`, by start, id) (the trash list is in the Trash routes below);
  `POST /api/documents|tasks|events` (`spaceId`; optional `home`, `folderId`, `linkTo` (b.6, ADR-037): none → the
  kind's home (document the Resources root, task `tasks`, event `calendar`), `home: "inbox"` → the Inbox,
  `folderId` (documents only) → that folder (404 not visible, 422 `cross_space`, 409 `parent_trashed`);
  a task or event with any `folderId` or a home other than `inbox` or its own 400, `home: "inbox"` with a
  folder or a non-empty `linkTo` 400; `linkTo: [{ type: project|area, id }]` without a
  place → the kind's home, the links appended in the same transaction (any invalid target, 404 / 422
  `cross_space` / 409, fails the whole create); `areaId` is gone: 400) → 201;
  `GET|PATCH|DELETE /api/<kind>/:id`, `POST /api/<kind>/:id/restore` (items: optional `{ toInbox: true }`,
  into the Inbox whatever the folder chain; other kinds 400) → 200 object (PATCH never takes
  `position`, `home` or `folderId`: 400; use `…/move`). Every object has
  `id, spaceId, version, createdAt, updatedAt, createdBy, updatedBy, archivedAt, archivedBy`; items also have `home` (`inbox` |
  `resources` | `tasks` | `calendar`) and `folderId` (null = Inbox or the Resources root). Documents are metadata only (title may
  be empty). Tasks expose `status` (`todo|in_progress|done`) and derived `done`, `dueDate` (`YYYY-MM-DD` or
  null), `description` (plain text, ≤ 10 000), `assigneeId`; POST and PATCH take them (`dueAt` 400; a
  non-member assignee 422 `not_a_member`); PATCH `status` sets `completedAt`; `completedBy` (read
  only, a user id or null) is who set it done (trigger `t2_completed`, every path; null when not done). Tasks also expose
  `repeatRule` (null: not repeating), `repeatStart`, `repeatMode`, `repeatCount` (read only); POST and
  PATCH take the first three and `today` (`YYYY-MM-DD`, within one day of the server's UTC date, else 400;
  default the server's date): with a rule and no due date (TK-09 c3) the due date is the rule's first date
  on or after `today`; `repeatStart` absent (also when the rule changes): the due date, given or stored, else
  that first date; `repeatStart: null` with a rule 400; a routine's `repeatStart` and `dueDate` (and `ask`'s
  `nextDueDate`) at most 10 years before `today` (`checkRoutineDate`; the format caps them at 9999-12-31),
  else 400; a rule with no date at all 400;
  `repeatRule: null` stops repeating (due date kept); rule fields take part in the conflict check, and a
  completion since `baseVersion` conflicts with `status` and `dueDate`; a PATCH that sets a new rule
  without `repeatStart` (which rewrites the start) conflicts with a `repeatStart` change since. Events
  (`content/events.ts`): POST and PATCH write `startLocal`/`endLocal` (`YYYY-MM-DDTHH:mm`) and `timezone`
  (IANA, required on create; unknown 400), or `allDay: true` with `startDate`/`endDate`; `rrule`,
  `description` (plain text ≤ 10 000), `location` (plain text ≤ 200, CHECK `events_location_check`); end before start, the wrong `UNTIL` form, `UNTIL`
  before the start, `COUNT` < 1 or a rule without any date 400; `startsAt`/`endsAt` (old write names) 400. PATCH: fields of the other kind 400; switching `allDay` needs both fields of the new kind (the
  other pair is cleared and counts in the conflict check); rule and time fields take part in the
  conflict check (API names); it edits the whole series: a field it changes (a new value) is removed from
  every override (EV-06 c4; an override left empty is removed); a start change under the same rule
  pattern (FREQ, INTERVAL, BYDAY, BYMONTHDAY, the Nth weekday, end form) re-keys every exception by the
  start's shift (wall clock; all-day in days; with BYDAY, BYMONTHDAY or an Nth weekday only the
  time-of-day shift, all-day none) and shifts the overrides' own times instead of stripping
  them (`editExceptions` in `@organizer/rules`); then keys that are no longer occurrences are cleared
  (a new `timezone` keeps them; an `allDay` switch clears all) and override values equal to the series
  are dropped; keys it rewrites (old and new key of a re-keyed one) that someone else changed since
  `baseVersion` conflict (`exceptions.<key>`). The object also has `startsAt`, `endsAt`,
  `recurrenceEndsAt` (derived, read only) and `exceptions` (Zod `Exceptions`).
- Occurrences (`content/occurrences.ts`, `content/series.ts`, shapes `OccurrencePatchBody`
  (`OccurrenceThisBody` | `OccurrenceSeriesBody`), `OccurrenceDeleteQuery`, `OccurrenceResult`,
  `OccurrenceDeleteResult` in `@organizer/shared`; para-model f.3, f.4, i.5, EV-06 c2–c4, c6, c8):
  `PATCH /api/events/:id/occurrences/:key` `{ baseVersion, scope: "this", title?, description?,
startLocal?, endLocal? | startDate?, endDate? }` → `{ event }`: scope `this` merges the fields into that key's
  override (fields of the other kind 400; effective end before start 400; a value equal to the series'
  title/description or the original start, or the original end while the start is not moved, is
  dropped; an empty override is removed; only a start: the end is start + the series' duration);
  `DELETE /api/events/:id/occurrences/:key?scope=&baseVersion=` → `{ event }` sets `{ cancelled: true }`
  (already cancelled: unchanged; PATCH of a cancelled key 404, any scope). Scopes `all` and `following`
  take the series PATCH fields (`{ baseVersion, scope, title?, description?, timezone?, allDay?,
startLocal?, …, rrule?, location? }`): `all` is `PATCH /api/events/:id` → `{ event }`; DELETE `all`
  trashes the series → `{ event: null }` (no stale check, like DELETE; also an archived one, ADR-021). `following` (f.4, one
  transaction): the old series gets `UNTIL` = the key minus one second (all-day: the day before; a
  COUNT becomes that UNTIL) and loses the overrides from the key on; a new event (POST-like: same home
  and folder, appended) gets the body's fields over the old ones, its start/end the body's or the
  occurrence's original times, the rule from the key (remaining COUNT, else the old UNTIL or none; a
  body `rrule` replaces it), the moved overrides (stripped and re-keyed like a series edit; inserted with
  the row, one version) and copies of the old series' `item_links`
  (appended through `addLink`, so `link_log` rows and `link.created`; only these refusals are skipped:
  owner not found or trashed, archived, already linked, cross space, a folder that no longer accepts the
  event (`link_folder_target`); a copy skipped for a trashed owner is not recreated on its restore) → `{ event,
newSeries }`; DELETE `following` only ends the old series → `{ event }`. On the first occurrence
  `following` is `all` (PATCH without `newSeries`; DELETE trashes, `{ event: null }`). Conflicts of a
  split: the body's fields plus `rrule` and the start field against `changed_fields_since`, and the
  removed keys per key (`exceptions.<key>`). Editors and owners (viewer 403, not visible 404, archived 409 `archived`); an
  event without a rule 422 `invalid_request`; a key that is not an occurrence of the rule 404; too high
  `baseVersion` 422; stale: per key (the snapshot at `baseVersion` vs now): only keys changed on both
  sides 409 `conflict` with `conflictingFields: ["exceptions.<key>"]`, others merge. A new version,
  revision (`changedFields: ["exceptions"]`) and `event.updated`; a version restore restores
  `exceptions`.
- Type change and Send (`apps/api/src/routes/items.ts`, helpers `content/kind-change.ts`,
  `content/carry-over.ts`, shapes `KindChangeBody`, `KindChangeResult`, `SendBody`, `SendBatchBody`,
  `SendBatchResponse` in `@organizer/shared` `content.ts`; capture-classify.md 5.2–5.4; editors and
  owners, viewer 403, not visible or trashed 404, archived 409 `archived`; `:id` any item, the kind read
  from `entities`, a project, area or folder id 400): `POST /api/items/:id/kind { kind: inbox | document
| task | event, baseVersion, today?, fields? }` → 200 `{ item, previousKind, carried, warnings }`
  (`item` in the new kind's shape, in the Inbox; the same kind: 200, nothing changes; `baseVersion` above
  the entity version 422, below 409 `conflict` with `current` and `conflictingFields: ["kind"]` when the
  kind changed since, else the fields changed since: no merge; `fields` strict per kind (inbox `title`,
  `text`; document `title`; task `title`, `description`, `status`, `dueDate`, `assigneeId`, `priority`;
  event `title`, `description`, `timezone`, `allDay`, `startLocal`, `endLocal`, `startDate`, `endDate`,
  `location`, with the time rules of the event PATCH), else 400; an assignee who is not a member 422
  `not_a_member`; `carried` the new kind's API fields filled by the carry-over, `[]` when a dormant row
  woke); `POST /api/items/:id/send { baseVersion, folderId?, position? }` → 200 the item;
  `POST /api/items/send-batch { items: [{ id, baseVersion, folderId? }] }` (1–100, else 400) →
  `{ results: [{ ok: true, item } | { error }] }` in order, each in its own savepoint;
  `POST /api/items/kind-batch { items: [{ id, kind, baseVersion }], today? }` (1–100, else 400; no
  `fields`; Zod `KindBatchBody`, `KindBatchResponse`) → `{ results: [{ ok: true, item, previousKind,
carried, warnings } | { error, current? }] }` in order, each in its own savepoint with the rules of
  `…/:id/kind` (mixed kinds; a viewer gets `forbidden` per entry; `current` of a conflict). A version restore
  (`POST /api/<kind>/:id/revisions/:version/restore`, the item's current kind in the path) of a snapshot
  of another kind is a type change (`change_item_kind` with the version: the snapshot's values, one
  revision `op = restore`, into the Inbox) and answers in the snapshot's kind's shape with
  `movedToInbox: true`. `POST /api/items/:id/escalate { to: project | area, title, description?,
deadline?, areaIds?, baseVersion? }` (5.5, ADR-032; Zod `EscalateBody`, `EscalateResult` in `links.ts`)
  → 201 `{ project | area, link, item }` in one transaction: an inbox entry first becomes a document (the
  type change above, no `fields`; `baseVersion` required, missing 400, stale 409, too high 422), other
  kinds keep kind, id, home and content (`baseVersion` ignored); then the project (Active, appended,
  `areaIds` as `POST /api/projects`) or area (appended) and the link appended (`addLink`: `link_log`,
  `link.created`); `deadline` / `areaIds` with `to: "area"` 400; any failure creates nothing.
  Revision `changedFields` name `kind` (and `home`); Activity shows a type change
  as an `edited` entry and names every item target by its live kind (an untitled inbox entry adds
  `target.firstLine`).
- Calendar (`apps/api/src/routes/calendar.ts`, helpers `content/calendar.ts`, shapes in `@organizer/shared`
  `calendar.ts`; para-model i.5, f.5, EV-07): `GET /api/spaces/:id/calendar?from=&to=&tz=&types=` (any
  member; non-member 404) → `{ events: [Occurrence], tasks: [Task], projects: [ProjectDeadline] }`, not
  paginated, every key always present (a type left out of `types`, comma list of `events,tasks,projects`,
  default all, is `[]`). `from`/`to` dates, `to <= from` 400, more than 366 days 422 `range_too_large`;
  `tz` IANA (unknown 400): the range is `[from 00:00, to 00:00)` in `tz`. Occurrence `{ eventId, key,
title, startsAt, endsAt, allDay, startDate?, endDate?, timezone, recurring, modified, location, home }`
  (`home` the event's `inbox` | `calendar`) (`key` the
  original local start `YYYY-MM-DDTHH:mm` or the date; all-day: dates overlapping `[from, to)`, instants
  at 00:00 UTC; exceptions applied: cancelled keys dropped, an overridden one `modified: true` with its
  title and moved instants, `key` the original), by `startsAt`, `eventId`, `key`; candidates by `start_at <
to + 1 day` and `recurrence_end_at` null or `> from - 1 day` (`events_range_idx`), plus a second query
  (merged by id; only rows with a rule and non-empty `exceptions`, `events_exceptions_idx`) for series with
  an override that moves an occurrence whose local start/end lies within the range's dates ± 2 days (moved
  occurrences are checked on their own, so a move into or out of the range shows correctly; stored
  exceptions that do not parse are ignored there with a warning, while write paths answer 500). Tasks: due date in
  `[from, to)`, done included, by due date, id. ProjectDeadline `{ id, title, deadline, status }`: deadline
  in `[from, to)`, both statuses, by deadline, id. Active rows only (`activeInList`). A stored event that
  cannot be expanded is skipped with a warning in the log, not a 500.
- Agenda (`apps/api/src/routes/agenda.ts`, helpers `content/agenda.ts`, `content/agenda-days.ts`, shapes in
  `@organizer/shared` `agenda.ts`; NV-13, NV-14, decisions 43, 50): `GET /api/spaces/:id/agenda?tz=&types=
&assignees=&links=&notLinked=&showDone=&showPast=&showTomorrow=` (any member; non-member 404; the path space
  only) → `{ now, overdue, overdueTotal, today, tomorrow, truncated: { today, tomorrow } }`, not paginated.
  `tz` required (IANA, unknown 400); every day boundary is local midnight in `tz` (`@organizer/rules`
  zone code; the clock is `buildApp({ now })`, default `Date.now()`). Items by `kind`: `task` `{ id, title, status, done, dueDate,
completedAt, completedBy, isRoutine, assignee: { id, name, avatarUrl, former } | null, version, home }`,
  `routine_completion` `{ id (the completion), taskId, title, done, isRoutine, completedAt, completedBy,
dueDate, home }`, `event` (the calendar Occurrence with `id` = event id, plus `location`, `ended`, `dayIndex`,
  `dayCount`, `home`), `project_deadline` `{ id, title, deadline, status }` (`home` the item's `inbox` |
  `resources`, a completion its routine's); every item has `links: [{ id, title,
kind: project|area }]` (direct links to active projects and areas; a deadline: its project's areas), all
  in one query. `now`: timed occurrences of one local day in progress; `overdue`: open tasks due before
  today (a routine once, its current due date) and deadlines before today of active projects, oldest first
  (date, deadlines first, id), ≤ 50, `overdueTotal` all; `today`: occurrences covering today (`ended`),
  deadlines of today (both statuses), tasks due today or completed today (done included; a routine's last
  completion logged today shows only as its completion), routine completions of today
  (`task_completions`); order (total): all-day and multi-day occurrences and deadlines by local start in `tz` (all-day
  `startDate` 00:00, timed its local start, a deadline its date 00:00), then event before deadline, title byte order, id, key; then
  one chronological sequence of timed occurrences (start), done tasks and completions (completion time;
  ties event < task < completion, id, key), then open tasks (due date, title byte order, id);
  ≤ 200 then `truncated.today`;
  `tomorrow` the same without completions. A multi-day occurrence (more than one local day; an end at
  local midnight belongs to the day before) is on each covered day with `dayIndex` / `dayCount`; never in
  `now`. Filters (default all; applied in SQL before the caps and to `overdueTotal`, events after the
  expansion): `types` comma list `tasks` (with completions), `events`, `deadlines`; `assignees` comma list
  `me`, user ids (former members too), `unassigned` (tasks by assignee, completions by `completed_by`;
  events and deadlines never); `links` (project/area ids) and `notLinked=true` (entries linked to any listed
  one, plus those linked to none; a deadline matches its project or one of its areas, never `notLinked`);
  `showDone=false` (no done tasks, no completions), `showPast=false` (no ended events), `showTomorrow=false`
  (`tomorrow: []`); booleans `true|false` only, else 400. Active rows only (`activeInList`); a constant
  number of queries.
- Activity (`apps/api/src/routes/activity.ts`, helpers `content/activity.ts`, shapes in `@organizer/shared`
  `activity.ts`; ADR-028, AC-01–AC-05): `GET /api/activity?spaceId=&allSpaces=&who=&types=&from=&to=&tz=
&limit=&cursor=` (any member; `spaceId` required unless `allSpaces=true` (else 400), of a space I am not a member of 404; `allSpaces=true`: every live
  space of mine, `spaceId` ignored; a former member sees nothing) → paginated `ActivityEntry` `{ id, kind,
at, actors: [{ id, name, avatarUrl }], spaceId, spaceName, target: { type, id, title, state }, details,
undo, undoBlockedByLater }`. `who` comma list `me`, user ids (former members too), by actor; `types`
  comma list of kinds (absent: all; `completion` includes `completion_undone`); `from`/`to` local dates in
  `tz` (required with them; `to` exclusive, after `from`). Sources (one UNION ALL, each by space through
  its feed index): rank 0 `c:<uuid>` routine completions (`task_completions`, actor `completed_by`), rank
  1 `r:<id>` revisions (actors `author_ids`), rank 2 `l:<id>` `link_log` (actor `created_by`); order
  `at desc, rank, id desc`, cursor `[at, rank, id]`. Kinds: `completion` `{ isRoutine, dueDate,
nextDueDate, completionId? }` (routine from its log row; one-off: a task revision done whose previous
  one was not done and not a routine, no restore; a since-undone routine completion: its revision,
  `completionId: null`), `completion_undone` `{ isRoutine: true, dueDate (returned to), completionId:
null }` (the revision of `undo_task_completion`, `revisions.undid_version` set; the revision with the
  undone version is the `completion`), `created` (version 1),
  `edited` `{ changedFields, restoredFrom? }` (also the one-off undo by PATCH), `link` `{ op, owner, other
}`, `trash` / `archive` `{ op }`; a revision a log row produced and one without changed fields are not
  shown. `target.state` as now under RLS: `live` | `archived` (openable), `trashed`, `deleted` (purged or
  not visible: title "Deleted"). `undo` (editors and owners, live task; else null): routine `{ kind:
"routine", taskId, completionId, baseVersion }` for the latest completion while the task is at the version
  it produced (an older one `undoBlockedByLater: true`), one-off `{ kind: "task", taskId, baseVersion,
status }` while the task is at the completion's version and done (`PATCH` with the previous status);
  every other entry `undo: null`. A constant number of queries per page.
- Tasks view (`content/tasks-list.ts`, para-model i.5, TK-07): `GET /api/spaces/:id/tasks?status=&assignee=
&dueBefore=&dueAfter=&noDue=&projectId=|areaId=|folderId=&subfolders=&includeDone=&repeating=&sort=&order=` (any
  member; active tasks only, `activeInList`; an Inbox task without a due date is not listed; `folderId`
  scopes give no tasks since 0008) → paginated `TaskListEntry` `{ id, title, status, done, dueDate,
home, folderId, homePath: [{ id, title }] (root first, [] in the Inbox or the Resources root), assignee:
{ id, name, avatarUrl, former } | null, repeatRule, repeatMode, description, links: [{ id, title, kind:
project|area }], completedAt, version, createdAt, updatedAt }` (`completedAt` null when not done; `description` plain text, may be empty; `links` the
  direct links to active projects and areas (`activeInList`; folder links and trashed or archived ends are not listed),
  ordered by each link's position in its owner's list, then the owner id (across owners a tie-break
  only), one more query per page). `repeating=true`: routines
  only, `false`: none (other values 400). `status` and `assignee` are comma lists
  (`assignee`: user ids, `me`, `none`, `former` = not a current member); due dates inclusive; `noDue=true`
  with a due bound 400; at most one of `projectId` / `areaId` (linked tasks) / `folderId` (directly in it,
  `subfolders=true`: the whole subtree), else 400; `subfolders` without `folderId` 400; a scope not active
  or of another space 404. Done tasks hidden unless `includeDone=true` or `status` names `done`.
  Status is always the first key (todo, in_progress, done, whatever `order`; TK-07), then
  `sort=due|updated|created|title` (default `due`, undated last in their status group in both orders;
  `updated` = `updated_at`; title byte order, `collate "C"`), `order=asc|desc`; ties by id in the same
  direction; cursor `[sort, order, status, key, id]`; a cursor of another sort or order (or without the
  status) 400.
- Routine routes (`apps/api/src/routes/routines.ts`, helpers `content/routines.ts`, shapes in
  `@organizer/shared` `routines.ts`; para-model e.3, e.4, i.5): `POST /api/tasks/:id/complete`
  `{ baseVersion, completedOn, nextDueDate? }` → `{ task, completion | null }` (editor, owner; viewer 403,
  not visible 404, archived 409; `completedOn` within one day of the server's UTC date, else 400; too high
  `baseVersion` 422). A routine: stale `baseVersion` 409 conflict (PATCH-shaped); next date by mode:
  `by_schedule` the rule's next date (anchored on `repeatStart`) after the due date, or after
  `completedOn` without one; `from_completion` one rule step from `completedOn` (`nextFromCompletion`);
  `ask` the body's `nextDueDate` (null: no date, stays a routine; absent: the `by_schedule` date;
  `nextDueDate` in another mode or on a task that does not repeat 400); ended when the date is null (UNTIL) or COUNT is reached (for `ask`
  with a supplied date: COUNT, or the `by_schedule` date null): done, rule null, logged with
  `nextDueDate` null. A task that does not repeat: like PATCH `status: done` (field merge),
  `completion: null`; but if its rule was removed since `baseVersion`: 409 conflict with `current`. `GET /api/tasks/:id/completions` (any member) → paginated `{ id, completedAt,
completedBy, dueDate, nextDueDate, taskVersion }` (`taskVersion` read only: the task version that
  completion produced) newest first (`completedAt desc, id desc`);
  `POST /api/tasks/:id/completions/:cid/undo` `{ baseVersion }` → Task (not the latest, the version moved
  on or a stale `baseVersion`: 409 conflict with `current`, `conflictingFields: ["version"]`; unknown 404).
  Both write the task through the normal triggers: a revision (completion: `dueDate`, `repeatCount`) and
  `task.updated`.
- PARA routes (`apps/api/src/routes/para.ts`, mappers `content/para-map.ts`, shapes in `@organizer/shared`
  `para.ts`; GET, DELETE, restore and history of projects, areas and folders are the common routes above):
  `POST /api/projects` `{ spaceId, title, description?, deadline? (YYYY-MM-DD), areaIds? }` → 201 Project
  (`deadline` a date string, `status`, `completedAt`, `column`; appended to Active, into the column with fewer cards (ties: left); `areaIds` insert `project_areas`
  in the same transaction: an invisible or trashed area 404, another space's 422 `cross_space`);
  `POST /api/areas` `{ spaceId, title, description? }`; projects and areas expose `activityAt` (read
  only: the row's own changes and link adds/removes, no version, not in `changed_fields`); `POST /api/folders` `{ spaceId, parentId?, title,
position? }` (parent 404 / 422 `cross_space` / 409 `parent_trashed`, 422 `folder_too_deep`); PATCH
  `{ baseVersion, … }` of projects (title, description, deadline), areas (title, description), folders
  (title) never changes home, parent, position or status; `POST /api/projects/:id/complete|reopen`
  `{ baseVersion }` (stale: 409 conflict; reopen appends to Active, into the column with fewer cards); moves without `baseVersion` (last write
  wins): `POST /api/documents|tasks|events/:id/move` `{ home?, folderId?, position? }` (neither home nor
  folder: reorder in place; `folderId: null` without `home`: 400; tasks and events only between `inbox`
  and their own home, a folder or another home 400), `POST /api/folders/:id/move` `{ parentId? (null = root), position? }` (422
  `cycle` / `folder_too_deep`, 409 `parent_trashed`), `POST /api/projects|areas/:id/move` `{ position?, column? (0|1) }` (at least one; a new `column` without `position` appends to it)
  (completed project: 422 `invalid_request`); a new home without `position` appends (Resources: folders and
  items share one order). Lists: `GET /api/spaces/:id/inbox` (live items with home `inbox`; items with `type` and `links: [{ id, title, kind: project|area }]`
  (direct links to active projects and areas, one more query per page), `home_changed_at desc, id`),
  `…/resources?folderId=` (folders and documents only; `{ entry: "folder" | "item", … }`; a folder entry adds `folderCount` (active
  subfolders directly inside) and `itemCount` (active items directly inside, its links not counted), an
  item entry `links: [{ id, title, kind: project|area }]` like the Inbox; and for a folder `{ entry: "link", linkId,
position, item }` while the item is active, in Resources and not directly in that folder, all by `position, id`; folder not active: 404),
  `…/projects?status=active|completed&sort=&order=&include=&tz=` (PA-17; active: `sort=manual|deadline|
title|updated|created`, default `manual` = (`column`, position), cards in two columns, 0011; `order=asc|desc` (ignored for manual); `deadline`
  undated last in both orders, `title` `lower(title)` byte order, `updated` = `activity_at`; ties by id in
  the same direction; cursor `[sort, order, key, id]`, another sort or order 400; completed: always
  `completed_at desc, id`, `sort`/`order` ignored), `…/areas?sort=manual|title|updated|created&order=&include=
&tz=` (PA-18, `deadline` 400) are paginated like every list; `include=openTasks` (one more query per
  page, `content/para-lists.ts`) adds per row `openTasks` (≤ 10 directly linked tasks todo/in progress,
  by due date, undated last, id: `{ id, title, dueDate, overdue (dueDate < today in tz), isRoutine }`),
  `openTaskCount`, `docCount`, `upcomingEventCount` (linked events with `recurrence_end_at` null or after
  today's local midnight in `tz`; a series once), and `areas: [{ id, title }]` (project, its link order) or
  `projects: [{ id, title, deadline }]` (area, active not completed); only direct links, active ends
  (`activeInList`); `tz` the client's IANA zone, required with `include` (missing or unknown 400; `today` is no longer read); `…/folders` → `{ folders: [{ id, parentId, title,
position }] }` (whole active tree, not paginated); `…/counts?tz=` → `{ inbox, inboxReady, projects, areas, tasks }`
  (active Inbox items; `inboxReady` those of them whose kind is not `inbox`, the "File all ready · N" of
  the web; active projects not completed, active areas, open tasks: todo or in progress,
  not an unsent Inbox task without a due date);
  with `tz` (IANA, optional, unknown 400) also `tasksOverdue` and `tasksToday` (open tasks due before /
  on today's date in that zone). Every list and get uses the
  one visible/active expression of `content/store.ts` (`visibleExpr`, `activeInList`).
- Link routes (`apps/api/src/routes/links.ts`, helpers `content/links.ts`, shapes in `@organizer/shared`
  `links.ts`; ADR-020, para-model i.1, i.2): `POST /api/links` `{ from: { type: project|area|folder, id },
to: { type?: area|document|task|event, id }, position? }` → 201 Link `{ id, spaceId, from, to, position,
toPosition? }` (`to.type` optional, 2026-12-28: absent, the kind comes from the registry; given and not
  the target's live kind 404 `not_found`; responses always carry the live kind; area only from a project, else 400; `toPosition` = the area's side of project ↔ area; no
  position: appended to the owner, both sides for project ↔ area, a folder's shared order of subfolders,
  items and links; a viewer 403 before any other check of the target); `POST /api/links/batch` `{ add: [{ from, to }], remove: [linkId] }` (`to` as above, `type` optional) (≤ 100, else 400)
  → `{ results: [{ ok: true, link? } | { error }] }` in order (adds, then removes), each in its own
  savepoint (a viewer gets `forbidden` per entry); `PATCH /api/links/:id` `{ position }`, project ↔ area
  `{ side: project|area, position }` (side required there, forbidden otherwise: 400; last write wins, not
  logged); `DELETE /api/links/:id` → 204; `POST /api/link-log/:logId/undo` → `{ link | null }` (editor;
  `linked`: removes the link it added (by `link_id`), gone (even if the pair was linked again) → 409
  `already_unlinked`; `unlinked`: re-adds it at the end, end
  inactive 404, archived 409 `archived`, already linked 409 `already_linked`). Lists (active ends only,
  `activeInList`): `GET /api/projects/:id/links` → `{ areas, items, hiddenArchivedCount }`,
  `GET /api/areas/:id/links` → `{ projects, items, hiddenArchivedCount }` (in that owner's order;
  `hiddenArchivedCount`: links hidden because the other end is archived, itself or under an archived
  folder, and not trashed), `GET /api/documents|tasks|events/:id/links` → `{ home: { type, folderPath },
projects, areas }` (no `hiddenArchivedCount`: an item's chips list archived projects and areas too, with
  `archived: true`); entries `{ linkId, position, otherPosition?, type, id, title, status?, version? }` (`status` a
  project's; task entries of a project's or area's `items` carry the task's `status` and `version`,
  read only, 2026-12-25; per kind also: an area's project entries `deadline`, task entries `dueDate`,
  `repeatRule`, `assigneeId`, document entries `updatedAt`, event entries `startsAt`, `endsAt`,
  `allDay`, `startDate`; item entries of `items` also `home`, so the web marks unsent ones "In Inbox"). Rules in the
  database (`t5_link_check`, locks both ends `for key share`): both ends not trashed (404), neither archived
  (409 `archived`; also a batch entry's `{ error: "archived" }`; removing is allowed), same space (422 `cross_space`), a folder links only
  documents in Resources not directly in it (422 `invalid_request`; a task or event too, 0008), no duplicate (409 `already_linked`);
  existing links are never rechecked and stay (hidden) when an end is trashed or leaves Resources.
- History (H1–H4): `GET /api/<kind>/:id/revisions` (any member; paginated like lists, newest first) →
  items `{ version, authorIds, changedFields, createdAt, kind, entityKind }`, `kind` = `restore` (restored_from set) |
  `checkpoint` (source checkpoint/manual) | `edit`; `entityKind` the snapshot's kind (`revisions.entity_type`);
  `changedFields` in that kind's API names (plus `deletedAt`, and
  `content` for documents); an item's list (documents, tasks, events, inbox entries; the path kind must be its
  live kind, else 404) has every revision of the id, of every kind it had (capture-classify.md 7), also
  through the alias `GET /api/items/:id/revisions[/:version]` (kind from `entities`, a project, area or
  folder id 400); `<kind>` includes projects, areas and folders, whose lists also merge their
  `link_log` entries (as owner or target) by `createdAt` desc: `{ kind: "link", op: linked|unlinked,
target: { type, id } (the other end), authorIds, createdAt, logId }` (Zod `HistoryEntry`). `GET …/revisions/:version` adds `snapshot` (the object's API shape, never
  content/ydoc; an item's in its snapshot's own kind's shape, also a kind it no longer has: Zod `ItemRevision`). `POST …/revisions/:version/restore` `{ baseVersion }` (editor, owner) → 200 object: a new
  version (`restore_revision`) with the snapshot's fields and home (`home`, `folderId`), never `deleted_at`;
  documents only title, home, folder, position (metadata only: content is restored through collab, ADR-018). Current version above `baseVersion`: 409 conflict (PATCH shape; fields changed
  since; if only fields the API does not expose changed, `conflictingFields` is `["version"]`); below: 422; a snapshot folder that differs from the current one must be live (409 `parent_trashed`, 422 `cross_space`); unknown
  version 404, bad `:version` 400; trashed object or a space 404; the current state again: no new version.
  History items have `manual: true` for a manual checkpoint. `GET /api/documents/:id/revisions/:version/content`
  (any member) → `{ version, content }` (Zod `DocumentRevisionContent`): the block tree of the latest
  revision with content at or before that version (`[]` before any; unknown version 404), the web preview.
  An item whose snapshot folder no longer exists for the user (deleted forever, or in a space they cannot
  see: indistinguishable) is restored into the Inbox and the answer adds `movedToInbox: true`; a folder
  whose snapshot parent is gone goes to the Resources root with `movedToRoot: true` (both absent
  otherwise; Zod `Restored<Kind>` in `@organizer/shared`). A task or event snapshot from before 0008 (home
  Resources, a folder) restores into Tasks / Calendar (`restore_revision`), never a folder. A trashed folder that still exists stays 409
  `parent_trashed`; a visible folder of another space 422 `cross_space`. Restoring an active version of a
  completed project appends it to the Active list.
  Revisions are kept until their object is deleted forever (`delete_forever`, `empty_trash`,
  `delete_space_forever`, `purge_trash`) or by account deletion.
- Archive routes (`apps/api/src/routes/archive.ts`, helpers `content/archive.ts`, shapes in
  `@organizer/shared` `archive.ts`; para-model c, i.3; editors and owners, a viewer 403, not visible 404):
  `POST /api/documents|tasks|events|folders/:id/archive` `{ baseVersion }` → object (stale: PATCH-shaped 409
  `conflict`; too high 422; already archived, itself or under an archived folder: 409 `archived`);
  `GET /api/projects|areas/:id/archive-preview` → `{ unique, shared }` (active linked items no other
  active project or area links / that one does; folder links do not count);
  `POST /api/projects|areas/:id/archive` `{ baseVersion, linkedItems?: keep|archive|inbox }` (default
  keep: nothing moves) → `{ object, affected, shared }` (`archive_container`, one transaction; `affected`
  = items archived or moved to the Inbox); `POST /api/<kind>/:id/unarchive` (all six) → object (not
  archived itself: 404); an item whose folder chain is archived, trashed or gone returns to the Inbox
  with `movedToInbox: true`, a folder returns with its contents (a folder above it still archived: to
  the Resources root, appended, with `movedToRoot: true`), projects and areas with their links;
  `GET /api/spaces/:id/archive?section=inbox|projects|areas|resources|tasks|calendar&q=` (any member; no `section`: all;
  an item's section is its home: `resources` folders and documents, `tasks` tasks in Tasks, `calendar` events in the Calendar)
  → paginated `{ type, id, title, archivedAt, archivedBy }` (per kind also: projects `status`, projects
  and areas `linkCount` (linked items not in the trash, archived ones included), tasks `done`, events
  `startsAt`, `allDay`, `startDate`), newest first (archivedAt desc, id): rows
  whose own `archived_at` is set and that are not trashed (themselves or under a trashed folder). Visible
  (GET by id) includes archived rows; lists, Inbox, counts, Resources (an archived folder: 404), the
  folder tree, projects and areas exclude them (`activeInList`). Creating or moving into an archived
  folder: 409 `archived`.
- Inbox entry routes (`routes/content.ts`, shapes `InboxEntry`, `CreateInboxEntryBody`,
  `UpdateInboxEntryBody` in `@organizer/shared` `content.ts`): `POST /api/inbox-entries { spaceId, title?,
text?, linkTo? }` → 201 (`linkTo` projects and areas only, the entry stays in the Inbox, any invalid target
  fails the whole create; `home` / `folderId` 400); `GET|PATCH (baseVersion, title, text)|DELETE
/api/inbox-entries/:id`, restore, archive, unarchive, `…/links`, revisions and restore of a version like
  the other kinds; trash preview and delete forever `/api/trash/inbox-entries/:id`. Type `inbox` in the Inbox
  list, `counts.inbox`, search (`SearchItem.type`), resolve, Trash and Archive (section `inbox`),
  project and area link lists, `POST /api/links` (`to.type: inbox`, not from a folder), the Activity
  feed and live `inbox.*` (op as for the content kinds).
- Web Inbox (capture-classify PR 12, `apps/web/src/pages/InboxPage.tsx`, `src/components/inbox/`,
  `src/api/inbox.ts`; mockups `docs/mockups/inbox/`): "New → Capture" (first entry, `N`) opens a
  centred dialog (Title, optional Text) → `POST /api/inbox-entries`; the quick-add row saves a neutral
  entry on Enter (`/task`, `/event`, `/doc` still create typed, unsent items). Each row has "Type ▾"
  (88 px; `kind-batch` with the device's `today`, the item stays) and "Ready" (96 px; a task or an
  event at once through `send-batch`, toast with Undo = move back to the Inbox; a document "Ready ▾"
  with the place picker; an inbox entry disabled, "Choose a type first"). Rows (not documents, which
  open the editor) open `/s/:id/inbox/items/:itemId`: the type as tabs (a tab is the type change), the
  kind's fields (entry: Title, Text with a 10 000 counter, Linked to; task and event: their panels),
  footer Ready; the kind comes from the Inbox list, so `entity.kind_changed` switches it in place.
  Header "File all ready · N" (typed items; with documents the dialog "Same place for all" or one
  place each). Selection bar: Ready N, Type (mixed kinds), Link (`links/batch`), Delete, ✕; failures
  stay selected with their reason, one Undo for the rest. Dialogs are centred, not draggable.
- Search routes (`apps/api/src/routes/search.ts`, helpers `content/search.ts`, shapes in `@organizer/shared`
  `search.ts`; para-model i.6, i.7): `GET /api/search?q=&spaceId=&limit=&cursor=` (`q` 2–200 characters,
  code points, not trimmed, else 400; `spaceId` a uuid: that space's matches come first, no filter) →
  paginated `SearchItem` `{ type, id, spaceId, spaceName, title, home, folderId, homePath, archived, snippet? }`
  (tasks also `dueDate`, `done`)
  (`home`: `inbox` | `resources` | `tasks` | `calendar` for items, `resources` for folders, `project` | `area`; `folderId` the
  item's folder or the folder's parent, null otherwise; an archived row keeps its home with `archived: true`)
  (`homePath`: the folders above it, root first, `[]` for the Inbox, the Resources root, projects and
  areas); the page also has `textSearched` (2026-12-16: document text is searched only when `q` has a
  run of 3 letters or digits, `hasTextRun` in `@organizer/shared`; else titles only and `false`, so the
  client can ask for more; a text-pass cursor with such a `q` 400); ordered by title matches before
  text-only matches, inside each the boosted space first, then
  `updated_at desc, id` (cursor `[pass, rank, updatedAt, id, type | null, spaceId | null]`, another `spaceId` 400; a candidate RLS hides when
  the page is read is dropped, so a page can be short while `nextCursor` is set); `snippet` `{ text,
match }` (documents whose text matches) is up to 160 characters of `plain_text` around the first match
  (a partial word at a cut edge dropped), `match` the `[start, end]` of the match in UTF-16 units; it is
  absent when the match's position cannot be mapped (`lower()` changed the text's length before it).
  `[[` suggestions (DC-11) use it with `limit=10`.
  `POST /api/items/resolve { ids }` (1–100 uuids, duplicates allowed, else 400) → `{ items }` in the input
  order, one `{ id, status, type?, title?, spaceId? }` per id (`status` one of `ok`, `archived`,
  `trashed`, `no_access`, `purged`); `type`, `title`, `spaceId` only for `ok`, `archived`, `trashed`
  (effective state, `entity_state`); ids the user cannot see go through `resolve_items` (security
  definer, `organizer_app` only): a row exists → `no_access`, none → `purged`.
- Lists: `?limit` (1–100, default 100) and `?cursor` (opaque base64url JSON of the last sort key) →
  `{ items, nextCursor | null }`; a bad cursor is 400 `invalid_request`.
- Trash (E1): DELETE sets `deleted_at` (`deleted_by` is set by the database), restore clears it. Trashed
  objects are 404 and missing from lists; everything under a trashed folder or space is hidden with it
  (`folder_state`, `item_is_active`, not marked) and returns on restore. Restoring an item whose folder
  chain or space is trashed: 409 `{ error: "parent_trashed", folderId?, folderTitle? }` (the topmost trashed
  folder of the chain, absent when only the space is trashed; also for a folder whose parent chain is
  trashed) (`{ toInbox: true }` restores it into the Inbox instead;
  an archived item stays archived); an archived folder chain is no obstacle (restored, hidden in it).
  Restoring an object not in the trash: 404. Editors trash and
  restore content; only an owner trashes or restores a space; trashed spaces are hidden from `GET /api/spaces`
  and their invites cannot be accepted (410 `space_deleted`). A trashed space answers 404 on every space route
  except restore (so members cannot leave it while it is in the trash); `GET /api/spaces/trash` →
  `{ spaces: [{ id, name, deletedAt, deletedBy, purgeAt }] }` lists the trashed spaces I own, newest first
  (`purgeAt` = `deletedAt` + 30 days). Restoring a project, area or folder brings its links back (links are
  kept while an end is trashed); links to items still in the trash come back with those items.
- Trash routes (`apps/api/src/routes/trash.ts`, shapes in `@organizer/shared` `trash.ts`; ADR-024,
  para-model d, i.4): `GET /api/spaces/:id/trash?section=inbox|projects|areas|resources|tasks|calendar&q=` (an item's section is its
  home, as in the Archive; no `section`: all; any member,
  viewers read only; `list_trash`; paginated `{ type, id, title, deletedAt, deletedBy, purgeAt,
itemsInside? }`, newest first (deletedAt desc, id); only rows whose own `deleted_at` is set, rows hidden
  by a trashed folder count in its `itemsInside`; `q`: case-insensitive literal title search);
  `GET /api/trash/<kind>/:id` (any member; only an entry itself in the trash, else 404) → the object plus
  `deletedAt`, `deletedBy`, `purgeAt`; documents also `content` (the stored block tree, no collab), projects
  `links: { areas, items }` and areas `links: { projects, items }` (ends not in the trash, `archived` flag);
  owner only (D30): `DELETE /api/trash/<kind>/:id` → 204 (`delete_forever`; 404 not a member, 403, 409
  `not_in_trash` if not (or no longer) in the trash), `POST /api/spaces/:id/trash/empty` → `{ deleted,
skipped: [{ type, id, title }] }` (`empty_trash`; `skipped`: restored meanwhile),
  `POST /api/spaces/:id/delete-forever` `{ confirmName }` → 204 (`delete_space_forever`; reaches a trashed
  space; 404, 403, 409 `not_in_trash`, 422 `personal_space`, 422 `name_mismatch`: exact compare, no trim or
  case folding; sends `space.deleted`). Deleting a folder forever deletes the items hidden with it, moves
  items trashed separately to the Inbox and detaches subfolders trashed separately to the Resources root
  (both stay in the trash). `purge_trash(interval)` (cron, not the API) runs the same removal
  (`trash_remove_entry`) for every entry older than the interval, spaces included; it never deletes archived
  rows that are not trashed.
- PATCH (E2) carries `baseVersion`; row locked (`for no key update`, so concurrent foreign-key checks are not blocked). Fields changed since then that the request
  does not touch merge; an overlap is 409 `{ error: "conflict", current, conflictingFields }` (API field
  names) and changes nothing; `baseVersion` above the current version is 422 `invalid_request`.
- Position (E3): fractional-index keys (`fractional-indexing`, base-62, collate "C"; a CHECK with
  `is_valid_position` in the schema enforces the format); `position` is the order in the item's home;
  create without `position` appends after the last sibling in the same home; a malformed key is 400
  `invalid_position`. In Resources (root or a folder) subfolders and items share one order, so appending
  counts all of them; projects (Active list) and areas have their own list order. Folders: same space only
  (composite FKs), no cycle (422 `cycle`), at most 20 levels (422 `folder_too_deep`), both checked under a
  per-space advisory lock (trigger `t4_0lock`).
- Roles (enforced by the database only): owner renames/deletes the space, changes roles, removes members,
  manages invites; editor edits content only (not the space name); viewer reads. Any member may leave; a space
  keeps ≥ 1 owner. A personal space can be renamed, not deleted or shared. Not visible under RLS → 404; visible
  but not allowed → 403.
- Live updates (`apps/api/src/routes/stream.ts`, `apps/api/src/live/`, ADR-017): `GET /api/stream` is a
  Server-Sent Events stream (`Content-Type: text/event-stream`, `Cache-Control: no-cache`,
  `Connection: keep-alive`, `X-Accel-Buffering: no`); the token only in the `Authorization` header (never
  in the URL).
  Each message is one `data: <json>` line (no `event:` field; `StreamMessage` in `@organizer/shared`
  `live.ts`): first `{type:"ready"}`; changes `{ type: "<kind>.<op>", id, spaceId, version }` (kind project,
  area, folder, document, task, event, link, space, member, invite; op created, updated, deleted, restored,
  and for the six content kinds archived, unarchived (`archived_at` set / cleared);
  `link.*` only created, updated (a position), deleted, `id` = the link id; no entity data,
  `version` null for link/member/invite; a type change sends only `{ type: "entity.kind_changed", id,
spaceId, kind, version }`, `kind` the new kind) for the live spaces the user is a member of (`invite.*` only to
  owners: `invite.created`, and `invite.updated` on revoke, on accept, which also sends `member.created`, and when the acceptor's account is
  deleted (its email is cleared)); `{ type: "document.content", id, spaceId, contentUpdatedAt }` when collab stored a document's text
  (every member; refetch at most every ~5 s, only if visible); `{type:"resync"}` after the
  server's LISTEN connection reconnected; `{type:"access_revoked", spaceId}` when the user is removed or the
  space is trashed; `{type:"token_expired"}` at the token's `exp` (no `exp`: after 1 h, `maxStreamMs`), then the stream ends. Heartbeat comment
  `: ping` every 25 s. No replay (`Last-Event-ID` ignored). At most 5 streams per user (6th: 429
  `too_many_streams`). One `LISTEN organizer_changes` connection per process (`pg.Client`, application_name
  `organizer-listen`, from `DATABASE_URL`; reconnect 100 ms doubling to 10 s, then every stream's space set
  is re-loaded before `resync`); `app.close()` ends all
  streams first (`preClose`).
- Web outside the Inbox (capture-classify PR 13, `docs/mockups/outside-inbox/`): an "In Inbox" pill
  (`components/item/InInboxMarker.tsx`) on configured unsent items (home `inbox`, kind task, event or
  document) in Tasks, Agenda, Calendar and the project and area pages opens the item's Inbox panel
  (`/s/:spaceId/inbox/items/:id`); the ⋯ menu of a filed task, event or document (and the document page
  in the Inbox) has "Change type ›" ("It will move back to the Inbox"; hidden for viewers, archived and
  trashed items; sends `today`; also in the list rows' ⋯ of Tasks, project and area pages and
  Resources; its Undo only changes the kind back, the item stays in the Inbox) and every item's ⋯ menu
  "Create project / area from this…" (`EscalateDialog`, `POST /api/items/:id/escalate`, then the new
  page opens); an open panel or document page switches to the new kind in place on a type change
  (`itemKindKey`, `KindSwitch`), same URL (the document page first waits up to 10 s for collab to save
  the last edits, `waitForSaved`; a change made there is not sent unless they are saved); every
  toast that reports a move has Undo and Open (`showToast({ open })`; batch Ready only when all went to
  one place); history (`components/item/ItemHistory.tsx`, `GET /api/items/:id/revisions`) lists every
  kind with one numbering and offers "Restore as <kind>" (confirmed; into the Inbox), in the task,
  event and Inbox entry panels and the document page; the project page filters All / Inbox / Tasks / Documents / Events, the area page shows
  an "Inbox · N" strip when N > 0; every multi-select picker of projects or areas is
  `components/ui/multi-picker.tsx` (also the project dialog's Areas); `/s/:spaceId/items/:id` opens any kind and an old kind URL
  redirects when the kind differs; the Inbox counts "File all ready" from `counts.inboxReady`.
- Live update client rules: refetch the visible screens after every (re)connect (`ready`) and on `resync`;
  on `entity.kind_changed` refetch every item list, the counts and the link lists of the space and drop
  the old kinds' cached objects (`apps/web/src/live/live.ts`);
  on `access_revoked` refetch `/api/spaces` and leave that space; on `member.created` for yourself refetch
  `/api/spaces`; while the stream is down, poll the visible screens every 30 s; on `token_expired` (or a 401)
  reconnect with a fresh token (a refresh that does not settle within 15 s counts as failed: backoff and
  retry, `refreshTimeoutMs` of `createLiveClient`). Polling is client side only; there is no polling endpoint.
- Errors `{"error": code}` (`apps/api/src/errors.ts`, keyed on SQLSTATE + constraint name; every error body,
  Fastify's own too, never Fastify's `message`): 400 `invalid_request`
  (body/params/query/cursor) / `invalid_position` / `invalid_json` (unparsable or empty JSON body) / `bad_request` (any
  other Fastify 4xx, also a URL with a bad escape), 403 `forbidden`, 404 `not_found` (also a path parameter longer than
  `MAX_PARAM_LENGTH`), 409 `already_member`
  (invites: plus `spaceId`, `spaceName`) /
  `already_linked` / `already_unlinked` / `invite_used` / `invite_revoked` (revoke, SQLSTATE 55000) /
  `conflict` (PATCH: plus `current`, `conflictingFields`; a write that waited on a type change of its
  item: `current: null`, `conflictingFields: ["kind"]`; also SQLSTATE 40001/40P01, a serialization
  failure or deadlock, as a retry backstop) / `parent_trashed` (restore: plus `folderId`, `folderTitle`) /
  `archived` (SQLSTATE 55000, an archived object or link end is read only) / `not_in_trash` (SQLSTATE
  55000: delete forever of an entry not in the trash), 410 `invite_revoked` / `invite_used` /
  `invite_expired` / `space_deleted` (SQLSTATE 22023), invite routes also 403 `invite_email_mismatch` /
  `email_not_verified` (42501) and 404 `invite_not_found` (P0002), auth 403 `missing_email` / `no_access` (token without the client role `user`) /
  `account_deleted` (also 42501 `account_deleted`: `t8_owner` refuses a space whose creator's account was
  deleted meanwhile, `delete_account` without a live current user), 400 `email_mismatch` (`DELETE /api/me`), 409 `sole_owner` (SQLSTATE 55000, plus `spaces`; `DELETE /api/me`), 413 `payload_too_large`, 415 `unsupported_media_type` (Fastify's own), 422 `personal_space` / `last_owner` /
  `cycle` / `folder_too_deep` /
  `not_a_member` (SQLSTATE 23514: a task's new assignee is not a member) /
  `use_complete` (SQLSTATE 23514: PATCH or create of a repeating task as done, or a version restore of a
  snapshot that is done with a rule over a task that is not done; use `…/complete`) /
  `cross_space` / `invalid_request` (`baseVersion` too high; moving a completed project; a folder link to
  an item outside Resources or in that folder) / `name_mismatch` (SQLSTATE 22023: delete a space forever
  with another name) / `range_too_large` (calendar: more than 366 days, more than 1000 occurrences of
  a series or 5000 in a request), 429 `too_many_streams` / `rate_limited` (client errors), 500 `internal_error` (anything unrecognised, logged in full), 503 `auth_unavailable` (auth:
  signing keys unavailable, `Retry-After: 10`). URLs the router rejects before any hook (bad escape, too long
  parameter) go through `frameworkErrors` in `buildApp`: auth first (401 / 503), then 400 / 404. Events: an unknown zone (SQLSTATE 22023
  `unknown_timezone`), missing derived instants (`event_fields`) and the CHECKs `events_shape_check`,
  `events_rrule_check`, `events_rrule_until_check` (UNTIL form per `all_day`), `events_exceptions_check`,
  `events_description_check`, `tasks_rrule_until_check` (a task's UNTIL is a date) are 400
  `invalid_request`.
- Env vars (see `.env.example`): `OIDC_ISSUER` (required, http(s), the exact `iss`, no trailing slash), `WEB_BASE_URL` (required, http(s), no trailing slash; invite links), `OIDC_AUDIENCE` (default `organizer`),
  `OIDC_CLIENT_ID` (default `organizer`), `JWT_CLOCK_TOLERANCE_SEC` (default 30), `PORT`, `HOST`, `MIN_CLIENT_VERSION_IOS`,
  `MIN_CLIENT_VERSION_ANDROID`, `LATEST_CLIENT_VERSION_IOS`, `LATEST_CLIENT_VERSION_ANDROID` (each `x.y.z`,
  default `0.0.0`, `LATEST_*` not below `MIN_*`; checked at startup), `APP_VERSION` (default `dev`, ≤ 64; the image
  sets the git SHA), `SHUTDOWN_TIMEOUT_MS` (default 20000: after a signal, if `app.close()` has not finished,
  log an error and exit 1; collab has the same two; compose `stop_grace_period` is 30 s). The JWKS URL
  comes from OIDC discovery at startup; startup fails if discovery fails.
- Keycloak: client `organizer` needs an Audience mapper adding `organizer` to the access token's `aud`; without it
  every request gets 401. `azp` must be `organizer`; RS256 only; `typ`, if present, must be `Bearer`; client role
  `user` required (403 `no_access`). The whole client checklist (public client, PKCE S256, redirect URIs, rotation):
  `docs/deploy/keycloak-organizer-client.md`.
- Offline sessions (ADR-027): the web requests `openid profile email offline_access` (`OIDC_SCOPE`,
  `@organizer/shared` `oidc.ts`, also for the future mobile app), so its refresh token is an offline
  token (lifetime: realm Offline Session Idle / Max, not the SSO session); refresh only through the
  token endpoint; `invalid_grant` still shows "Session expired". Without `offline_access` granted the
  normal refresh token is used (one console warning). Sign out revokes the refresh token
  (`revokeRefreshToken`, `token_type_hint=refresh_token`; a failure only leaves a note) before
  end-session; switch account and account deletion revoke too; "Sign out everywhere" (Settings →
  Account) revokes this device and opens the account console's Applications page (no admin-free API
  for the other devices). Access tokens are unchanged (API: same `aud`, `azp`, roles). Checklist:
  `docs/deploy/keycloak-organizer-client.md` "Offline sessions".
- Token verification (`createAccessTokenVerifier`, `discoverJwksUri`, `toAuthUser`) lives in `@organizer/auth`
  (no Fastify, reusable by `apps/collab`); the Fastify plugin is `apps/api/src/plugins/auth.ts`.
- Tests mint tokens locally (`apps/api/src/auth.test.ts`): RSA keys from jose `generateKeyPair`, a local JWKS
  passed to `buildApp({ keySet })`, tokens signed with `SignJWT` (with `resource_access: { organizer: {
roles: ['user'] } }`); no network.

## Run the API locally

- Env: `OIDC_ISSUER`, `WEB_BASE_URL` and `DATABASE_URL` (`postgres://` or `postgresql://`; the API connects as a login
  granted `organizer_app` and `organizer_auth`, ADR-009) are required; the others have defaults (see Auth).
  `dev` and `start` read the root `.env` if it exists (Node `--env-file-if-exists`; variables already set win), else only the process environment.
- Commands (plain `pnpm` elsewhere; on this host `npx -y pnpm@12.28.0`): `dev:api` (tsx watch), `build:api`
  (esbuild bundle `apps/api/dist/server.js`: `@organizer/*` bundled, third-party deps external and required in
  apps/api `dependencies`, else the build fails), `start:api` (runs the bundle).
- Expected: `GET /health` 200 (liveness, no database); `GET /health/ready` runs `select 1`: 200 `{"status":"ok"}`,
  503 `{"status":"unavailable"}` if the database is down or slow (the process keeps running); `GET /api/me` without a token 401 with `WWW-Authenticate: Bearer error="invalid_token"`;
  invalid issuer or config: exit 1; the last stderr line is `Startup failed: ...` (Node may first print that `../../.env` was not found). Needs Node >= 22.9 (`--env-file-if-exists`).
- Shutdown: SIGINT/SIGTERM close the server (`app.close()`) and exit 0; exit 1 if close fails; a second signal while closing is ignored. Closing the app also closes the database pool (`onClose`).

### Local database and sign-in (development only)

**Development only: weak passwords, never on a server.** From the repository root; `psql` runs inside the
container, so the host needs only Docker. The container keeps its data until it is removed.

```sh
docker run -d --name organizer-dev-db -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5433:5432 postgres:16
until docker exec organizer-dev-db pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec organizer-dev-db psql -U postgres -v ON_ERROR_STOP=1 -c 'create database organizer'
docker exec -i organizer-dev-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 < db/schema.sql
docker exec -i organizer-dev-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 <<'SQL'
create role organizer_api login password 'dev';
grant organizer_app, organizer_auth to organizer_api with inherit false;
create role organizer_collab_login login password 'dev';
grant organizer_collab to organizer_collab_login;
SQL
```

Root `.env` (never committed):

```sh
OIDC_ISSUER=https://auth.zettelkast.com/realms/myapps
OIDC_AUDIENCE=organizer
OIDC_CLIENT_ID=organizer
DATABASE_URL=postgres://organizer_api:dev@localhost:5433/organizer
WEB_BASE_URL=http://localhost:5173
```

Then `pnpm dev:api` and, in a second terminal, `pnpm --filter @organizer/web dev` (http://localhost:5173).
Collab reads the root `.env.collab` instead, with the login `organizer_collab_login` (see Collab).

## Collab

- `apps/collab` (ADR-018 in `docs/database/decisions.md`): Hocuspocus 4.10.0, single instance; documents are
  `document:<uuid>` (`parseDocumentName` in `@organizer/shared`); the Yjs fragment name comes only from
  `BLOCKNOTE_FRAGMENT` in `@organizer/editor`.
- Database: connects as a login granted `organizer_collab` (no table privileges), only through the
  `collab_*` security definer functions; never `withUserTx`, never `app.user_id`.
- Token checked at connect only (`@organizer/auth`); collab remembers its `exp` per connection and closes
  the connection when it passes (close code 4401, reason `token_expired`; a token without `exp` stays
  open until disconnect; a token whose `exp` has already passed at connect, accepted only through the clock
  tolerance, is rejected at connect with `token_expired`); clients refresh the token and reconnect shortly before `exp` (about 60 s) to
  avoid the close, and reconnect with a fresh token after a `token_expired` close; when the signing keys
  cannot be fetched (Keycloak down, `createKeySet`: a cached key still verifies) the connect is rejected
  with `auth_unavailable` (logged; retry later), not `invalid_token`; viewers are read-only; access loss (member removed or
  downgraded, document, a folder above it or the space trashed, or the document or a folder above it moved
  under a trashed folder) closes the connection (LISTEN `organizer_changes`; `document.updated` rechecks
  that document's connections; `folder.deleted`, `folder.updated` and `space.deleted` recheck every
  connection). An archived document (itself or a folder above it) is read only for everyone:
  `collab_check_access` gives at most viewer, `collab_store_document` refuses it unless its `p_edited_at`
  (the time of the last pending edit, collab's clock) is not later than the archive time (the earliest
  `archived_at` of the document and the folders above it, chain locked `for key share`): that final store is
  written (content only, no revision, no new version), so no edit made before an archive is lost. Clock
  assumption: `p_edited_at` (collab's clock) is compared with `archived_at` (the database's `now()`), so the
  collab and database hosts must be clock-synced (NTP); skew shifts the cut-off by as much.
  `collab_create_checkpoint` silently drops null and non-member contributors (once, before the archived
  branch; none left: the checkpoint is still written with empty `contributor_ids`) and refuses only a
  non-member initiator (`created_by`, 22023, `NotMemberError`) (2026-12-17); collab also filters the
  contributors first (`checkAccess`).
  `collab_create_checkpoint` writes nothing for an archived document (same version, the flag stays set, so
  the checkpoint happens after the unarchive; its contributors are kept in `unversioned_contributor_ids` and
  merged into that checkpoint's authors) and refuses a content restore of one. On `document.archived`
  (that document) and `folder.archived` (the loaded documents of that space; `collab_load_document` returns
  the space) collab stores the pending edits first; then on `document.archived` / `document.unarchived`
  (that document) and `folder.archived` / `folder.unarchived` (every connection) open connections become
  read-only (not closed) or writable again.
- Type change (capture-classify.md 9, 0010): `collab_check_access` gives no access to a dormant document
  and `collab_load_document` refuses it (P0002). On `entity.kind_changed` for a loaded document collab
  stores the pending edits first, then rechecks its connections, which close (4403 `access_revoked`).
  `collab_store_document` writes a dormant document only when `p_edited_at` is not later than the time
  it went dormant (the `created_at` of the first revision of another kind after its last document
  revision, so a later type change does not move the cut-off; the archive cut-off pattern, same clock
  assumption; no notification);
  `collab_create_checkpoint` writes nothing for it and keeps the contributors in
  `unversioned_contributor_ids`; `collab_lock_document_version` answers its version. Seed: a document
  never stored by collab (`ydoc` null, e.g. created by a type change) is loaded with its `content`
  (`collab_load_document` returns it only then); collab builds the Yjs state from the blocks
  (`blocksToYXmlFragment`, fragment `BLOCKNOTE_FRAGMENT`) and writes it with `collab_seed_document`
  (security definer, `organizer_collab` only: `ydoc` only, while still null under a row lock; content,
  `plain_text` and `has_unversioned_changes` untouched (`is_seeding`, honoured only for the table
  owner); no version, revision or notification; archived documents too), so opening a converted
  document (a viewer too) makes no version and a later load never seeds again.
- Store (debounced) writes `ydoc`, `content`, `plain_text` (`blocksToPlainText`; the searched text),
  `has_unversioned_changes`, `content_updated_at` only and
  notifies `document.content` (forwarded by `GET /api/stream`); revisions come only from checkpoints (last
  client leaves, interval, stateless `{type:"checkpoint"}`, shutdown) and restores (stateless
  `{type:"restore", version}`: the content as of that version; `not_found` for a version < 1, above the
  current one or before any content; refused with `others_connected` while another user is connected). The API's
  document revision restore is metadata only. A `{type:"checkpoint"}` answers `{ type: "checkpoint_done",
version, created }` (`created` false: no changes, no revision); collab reads the version first with
  `collab_lock_document_version` (security definer, `organizer_collab` only, row locked `for no key update`,
  P0002 for a missing or trashed document) in the checkpoint's transaction.
- Env (`dev:collab` and `start:collab` read the root `.env.collab` if it exists): `DATABASE_URL`,
  `KEYCLOAK_ISSUER` (required), `KEYCLOAK_AUDIENCE`, `KEYCLOAK_CLIENT_ID` (default `organizer`),
  `JWT_CLOCK_TOLERANCE_SEC` (30), `COLLAB_PORT` (1234), `STORE_DEBOUNCE_MS` (2000), `STORE_MAX_DEBOUNCE_MS`
  (10000), `CHECKPOINT_INTERVAL_MS` (600000). `GET /health`, `GET /health/ready` like the API.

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
