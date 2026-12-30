---
trigger: glob
globs: "db/**"
description: Rules for additive database migrations, RLS policies, triggers, and schema checks.
---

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

