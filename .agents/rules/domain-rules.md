---
trigger: model_decision
description: Core domain rules for spaces, entities, roles, revisions, trash, and collaboration.
---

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

