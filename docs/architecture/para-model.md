# PARA model and the backend changes for the v1 user stories

Status: Accepted, 2026-12-12. Implemented (all steps of section l done, 2026-12-17). Design for the backend changes that
[`../user-stories.md`](../user-stories.md) needs (decisions 1–40, "Backend changes required by these
stories", "Open questions"). The decisions behind it are ADR-019 to ADR-025 in [`decisions.md`](decisions.md).

Note 2026-12-17: the design is implemented; `db/schema.sql` is the source of truth and every SQL block below
is a historical sketch (the applied SQL may differ).

Every SQL block in this document is a **sketch, not applied** (see the note above: historical sketches; implemented, `db/schema.sql` is the source of truth). `db/schema.sql` stays the source of truth;
the sketches show intent (columns, constraints, policies) and are written out in full only in the
implementation steps of section l. The choices that the user stories left open were decided on
2026-12-12; they are marked "decided 2026-12-12" where they appear.

Story ids (PA-01, TK-10, …) and decision numbers (D21, …) refer to `docs/user-stories.md`.

Note 2026-12-28: the "capture first, classify later" design ([`capture-classify.md`](capture-classify.md),
ADR-029 to ADR-039) supersedes parts of this document: items have a registry id whose kind can change
(dormant rows), a new kind `inbox`, the homes `inbox`, `resources` (folders and documents only), `tasks`
and `calendar`, a Send step, and folders that link only documents. The superseded passages below are
marked "Superseded 2026-12-28" and kept as the record.

## a. Current state

What is implemented on 2026-12-12 (see also `CLAUDE.md` and `docs/database/README.md`).

- **Spaces and areas.** One table `areas` holds both: a space is an area without a parent (`space_id = id`),
  nested areas form a tree (`parent_id`, trigger `t4_cycles` / `forbid_cycles`). Triggers `area_set_space`,
  `area_add_owner` (the creator becomes owner), `area_protect_personal`. Personal spaces are created by
  `user_create_personal_space` on sign-up; `member_protect_personal` and `invite_protect_personal` keep them
  single-user.
- **Documents, tasks, events** each have `space_id` and `area_id` (composite FK to `areas (space_id, id)`, so
  cross-space references are impossible), a fractional `position` (`is_valid_position`, collate "C"), a
  `links jsonb` and `labels text[]` that no route uses. Tasks have `due_at timestamptz`, status
  `todo|in_progress|done|cancelled`, `description jsonb`, and an assignee FK to `space_members` with
  `on delete set null (assignee_id)`. Events have `start_at`/`end_at timestamptz`, `all_day`, `timezone`
  (default `UTC`) and an unused `recurrence text`.
- **Versions and revisions.** Triggers `t1_guard` (`guard_immutable`), `t2_trash` (`trash_set_deleted_by`),
  `t3_bump` (`bump_version`, also L4 `created_by`), `t9_revision` (`write_revision`) on the four tables write
  a full snapshot into `revisions` on every metadata change. `changed_fields_since` drives the field-level
  409 of PATCH (`apps/api/src/content/conflict.ts`, `apps/api/src/content/store.ts` `patchRow`).
  `restore_revision` adds a new version from an old snapshot (`apps/api/src/content/history.ts`).
- **Trash.** `deleted_at` / `deleted_by`; only the trashed row is marked, everything under a trashed area is
  hidden by `area_is_live` (`liveExpr` in `apps/api/src/content/store.ts`). `list_trash` (owner and editor),
  `purge_trash(interval)` (cron, deletes rows and their revisions). `GET /api/spaces/trash` lists trashed
  spaces I own.
- **RLS.** `has_role(space_id, min)` on every table: select viewer, insert/update editor, hard delete owner;
  a space (area without parent) needs owner to update. Column grants stop `organizer_app` from writing
  `created_by`, `updated_by`, `deleted_by` (L2).
- **Invites.** `create_invite`, `list_invites` (pending only), `revoke_invite` (deletes the row),
  `accept_invite` (one `invite_invalid` for unknown, used, wrong email and trashed space; email verification
  checked first).
- **Live updates.** `notify_change` / `notify_member_change` (trigger `t9_notify`) send
  `{ type: "<kind>.<op>", id, spaceId, version }` on `organizer_changes`; the API forwards them over SSE
  (`apps/api/src/routes/stream.ts`, `apps/api/src/live/`).
- **Collab.** `apps/collab` reaches the database only through `collab_resolve_user`, `collab_check_access`
  (uses `area_is_live`), `collab_load_document`, `collab_store_document`, `collab_create_checkpoint`,
  `collab_load_content_at`. `apps/collab/src/collab.ts` closes or rechecks connections on `document.deleted`,
  `space.deleted`, `area.deleted`, `member.*`.
- **Users.** `users.display_name` (1–80) is overwritten from the token on every sign-in
  (`apps/api/src/users.ts` `resolveUser`); `users.settings jsonb` exists but is unused. Account deletion is
  a hard `delete from users` that deletes every space the user solely owns (`delete_user_spaces`).
- **Routes.** `apps/api/src/routes/me.ts`, `spaces.ts`, `content.ts`, `stream.ts`; shapes in
  `packages/shared/src/api.ts`, `content.ts`, `live.ts`. A token without `email` gets 403 `forbidden`
  (`UserForbiddenError` in `apps/api/src/plugins/auth.ts`).

What the stories change: the generic nested areas go (D21), spaces become their own concept, items get one
home and many-to-many links, archive, routines, recurrence, delete forever, account deletion with
anonymisation, and a set of new routes.

## b. Target model (D21, D23, D25, D26)

### b.1 Concepts

| Concept | Table | Lives in | Notes |
| --- | --- | --- | --- |
| Space | `spaces` | top level | personal or shared; members and invites |
| Inbox | none (virtual) | one per space | the set of items with `home = 'inbox'` |
| Project | `projects` | space | title, description, deadline, status; holds only links |
| Area | `areas` (new meaning) | space | title, description; holds only links |
| Folder | `folders` | Resources | nested (`parent_id`, null = Resources root) |
| Item | `documents`, `tasks`, `events` | exactly one home | Inbox, Resources root or a folder |
| Link | `project_areas`, `item_links` | space | many-to-many, with positions |

Superseded 2026-12-28 by ADR-029 and ADR-030 (rows Inbox and Item): items are `inbox_entries`,
`documents`, `tasks`, `events`, registered in `entities` (one id, kind can change); the Inbox holds every
item with `home = 'inbox'` (unsorted captures and configured, unsent items); a document lives in the Inbox,
the Resources root or a folder; a task in the Inbox or Tasks (`home = 'tasks'`); an event in the Inbox or
the Calendar (`home = 'calendar'`). See [`capture-classify.md`](capture-classify.md) sections 2–4.

**Spaces get their own table, and `areas` becomes the PARA area (decided 2026-12-12).** Today a space is a row of
`areas` without a parent. With D21 an area is a flat container of links with no parent, no items and no
members, so the old shape no longer fits either meaning. Keeping both in one table would need
`parent_id is null` tests in every policy and trigger and two meanings of "area". Splitting is simpler:
`spaces` carries membership, the personal flag and the space trash; `areas` is a plain content table like
`projects`. The nested-area triggers (`area_set_space`, `forbid_cycles` on areas, the `parent_id` branches of
`area_protect_personal` and of the `areas_*` policies, `area_is_live`) disappear. The `space` live-update
kind and the space routes stay as they are.

**Inbox is virtual (decided 2026-12-12).** It has no row: it cannot be renamed or deleted by construction (D23), and a
count is `select count(*) … where home = 'inbox'`. Its archive and trash tabs are the archived or trashed
items whose home is Inbox.

### b.2 Common columns

Every content table (`projects`, `areas`, `folders`, `documents`, `tasks`, `events`) has the columns the four
tables have today, so the triggers `t1_guard`, `t2_trash`, `t3_bump`, `t9_revision`, `t9_notify` attach
unchanged: `id, space_id, version, created_by, updated_by, created_at, updated_at, deleted_at, deleted_by`,
plus `archived_at, archived_by` (section c) and `unique (space_id, id)` for composite FKs.

Titles (D14): trimmed, 1–200 code points, except a document title (0–200). The database now rejects
whitespace-only titles too (backend note in the stories):

```sql
-- sketch, not applied
title text not null check (title = btrim(title) and char_length(title) between 1 and 200)
-- documents:
title text not null check (title = btrim(title) and char_length(title) <= 200)
```

The API keeps counting with Zod (UTF-16 units) and the database with `char_length` (code points); the API
limit is the stricter one, so the database never refuses what the API accepted. Descriptions of projects,
areas, tasks and events: plain text, at most 10 000 code points (decided 2026-12-12, open question TK-06).

### b.3 Tables (sketch)

```sql
-- sketch, not applied
create type entity_type as enum ('space', 'project', 'area', 'folder', 'document', 'task', 'event');
create type item_home as enum ('inbox', 'resources');
create type project_status as enum ('active', 'completed');
create type task_status as enum ('todo', 'in_progress', 'done');       -- D4: 'cancelled' dropped

create table spaces (
  id          uuid primary key default gen_random_uuid(),
  -- = id; lets guard_immutable, write_revision and notify_change read new.space_id unchanged, so
  -- revisions.space_id and the notification's spaceId are set (routing in apps/api/src/live/registry.ts)
  space_id    uuid generated always as (id) stored,
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  is_personal boolean not null default false,
  version     int not null default 1,
  created_by  uuid references users (id) on delete set null,
  updated_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid references users (id) on delete set null
);
-- space_members, space_invites, space_former_members reference spaces (id) on delete cascade.

create table projects (
  id           uuid primary key default gen_random_uuid(),
  space_id     uuid not null references spaces (id) on delete cascade,
  title        text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  description  text not null default '' check (char_length(description) <= 10000),
  deadline     date,                                   -- date only, independent of linked items
  status       project_status not null default 'active',
  completed_at timestamptz,
  position     text not null collate "C" check (is_valid_position(position)),  -- Projects list
  archived_at  timestamptz,
  archived_by  uuid references users (id) on delete set null,
  -- version, created_by, updated_by, created_at, updated_at, deleted_at, deleted_by as above
  unique (space_id, id),
  check ((status = 'completed') = (completed_at is not null))
);
create index projects_list_idx on projects (space_id, status, position)
  where deleted_at is null and archived_at is null;
create index projects_deadline_idx on projects (space_id, deadline)
  where deadline is not null and deleted_at is null and archived_at is null;

create table areas (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references spaces (id) on delete cascade,
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  description text not null default '' check (char_length(description) <= 10000),
  position    text not null collate "C" check (is_valid_position(position)),   -- Areas list
  archived_at timestamptz,
  archived_by uuid references users (id) on delete set null,
  -- common columns
  unique (space_id, id)
);
create index areas_list_idx on areas (space_id, position) where deleted_at is null and archived_at is null;

create table folders (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references spaces (id) on delete cascade,
  parent_id   uuid,                                     -- null: the Resources root
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  position    text not null collate "C" check (is_valid_position(position)),
  archived_at timestamptz,
  archived_by uuid references users (id) on delete set null,
  -- common columns
  unique (space_id, id),
  foreign key (space_id, parent_id) references folders (space_id, id) on delete cascade
);
create index folders_tree_idx on folders (space_id, parent_id, position) where deleted_at is null;
-- trigger t4_cycles: forbid_cycles('parent_id') (existing function); trigger t4_depth: depth <= 20.
```

Items keep their three tables. Each gets the home columns and loses `area_id`, `links`,
`parent_document_id` / `parent_task_id` (a second tree contradicts "exactly one home"; decided 2026-12-12):

```sql
-- sketch, not applied: added to documents, tasks and events
home            item_home not null default 'inbox',
folder_id       uuid,                                  -- only with home = 'resources'; null = root
position        text not null collate "C" check (is_valid_position(position)),  -- order in its home
home_changed_at timestamptz not null default now(),    -- "arrival" in Inbox; set by trigger on home change
archived_at     timestamptz,
archived_by     uuid references users (id) on delete set null,
check (home = 'resources' or folder_id is null),
foreign key (space_id, folder_id) references folders (space_id, id)   -- no action: d.3 handles items first

create index tasks_home_idx on tasks (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null;
create index tasks_inbox_idx on tasks (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null;
-- same two indexes on documents and events
```

Task and event fields that change are in sections e and f.

Superseded 2026-12-28 by ADR-030: `item_home` also has `tasks` and `calendar`; tasks and events never
have `home = 'resources'` or a `folder_id` (CHECK per table); every item table references `entities`
and has `dormant` (ADR-029). See [`capture-classify.md`](capture-classify.md) section 3.

### b.4 Links

Two link tables. A link is not an entity (decided 2026-12-12, see g): it has no version and no snapshot; its changes are logged in
`link_log` (section g).

**Project ↔ area: one row, two positions (D26).** The link "project P belongs to area A" is stored once.
It is seen from the project (its "Areas" chips, ordered by `project_position`) and from the area (its
"Projects" list, ordered by `area_position`). Reordering on one side changes only that side's column.

```sql
-- sketch, not applied
create table project_areas (
  id               uuid primary key default gen_random_uuid(),
  space_id         uuid not null,
  project_id       uuid not null,
  area_id          uuid not null,
  project_position text not null collate "C" check (is_valid_position(project_position)),
  area_position    text not null collate "C" check (is_valid_position(area_position)),
  created_by       uuid references users (id) on delete set null,
  created_at       timestamptz not null default now(),
  unique (project_id, area_id),
  foreign key (space_id, project_id) references projects (space_id, id) on delete cascade,
  foreign key (space_id, area_id)    references areas    (space_id, id) on delete cascade
);
create index project_areas_area_idx on project_areas (area_id, area_position);
create index project_areas_project_idx on project_areas (project_id, project_position);
```

**Container → item: one table for project, area and folder links.** Exactly one owner column and exactly one
target column are set. Real FKs (not a polymorphic id) give cascade on delete and the same-space guarantee
through `space_id`.

```sql
-- sketch, not applied
create table item_links (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null,
  project_id  uuid,
  area_id     uuid,
  folder_id   uuid,                     -- "a folder holds … links to other items in Resources" (PA-08 c6)
  document_id uuid,                     -- superseded by 0007: one item_id (entities) replaces
  task_id     uuid,                     --   document_id, task_id and event_id
  event_id    uuid,
  position    text not null collate "C" check (is_valid_position(position)),  -- order in the owner
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  check (num_nonnulls(project_id, area_id, folder_id) = 1),
  check (num_nonnulls(document_id, task_id, event_id) = 1),
  foreign key (space_id, project_id)  references projects  (space_id, id) on delete cascade,
  foreign key (space_id, area_id)     references areas     (space_id, id) on delete cascade,
  foreign key (space_id, folder_id)   references folders   (space_id, id) on delete cascade,
  foreign key (space_id, document_id) references documents (space_id, id) on delete cascade,
  foreign key (space_id, task_id)     references tasks     (space_id, id) on delete cascade,
  foreign key (space_id, event_id)    references events    (space_id, id) on delete cascade
);
-- uuids are unique across tables, so coalesce() is a safe pair key
create unique index item_links_pair_idx on item_links
  (coalesce(project_id, area_id, folder_id), coalesce(document_id, task_id, event_id));
create index item_links_owner_idx on item_links (coalesce(project_id, area_id, folder_id), position);
create index item_links_target_idx on item_links (coalesce(document_id, task_id, event_id));
-- superseded by 0007 (capture-classify.md 11): the three target columns, the pair index on them and
-- item_links_target_idx are gone; item_links.item_id references entities, indexed by item_links_item_idx
```

Rules (trigger `t5_link_check`, before insert):

- Both ends live (not trashed, not archived, folder chain active): otherwise 404 `not_found` (trashed or
  invisible) or 409 `archived` (PA-07 c4). Existing links are never checked again: they are kept when an end
  is archived or trashed and hidden by the list queries (D27, c, d).
- A folder link targets only an item whose home is Resources and which does not live in that same folder
  (that would duplicate the item there). If the target later moves to Inbox, the link stays and is hidden
  while the item is not in Resources (decided 2026-12-12).
- Linking an item to the project or area it is already linked to: 409 `already_linked`.
- Projects ↔ items, areas ↔ items, projects ↔ areas only; area ↔ area, project ↔ project and folder ↔ folder
  links do not exist (D21).

Superseded 2026-12-28 by ADR-029, ADR-034 and ADR-036: the comment "uuids are unique across
tables, so coalesce() is a safe pair key" no longer holds as the basis; the target is one column `item_id`
referencing `entities` and the pair key is `(owner, item_id)`. A folder links only a live document in
Resources not directly in it; folder links to tasks and events are removed by the migration (logged in
`link_log`). See [`capture-classify.md`](capture-classify.md) section 11.

Removing a link deletes the row; the item never moves (D21). Concurrent adds and removes of different links
never conflict (PA-07 c5); they carry no `baseVersion`.

### b.5 Positions and order (D26)

- Fractional keys everywhere, same format and check as today (`is_valid_position`, collate "C", npm
  `fractional-indexing` in the API, 400 `invalid_position`).
- Columns: `projects.position` (Projects list), `areas.position` (Areas list), `folders.position` and
  `<item>.position` (order inside their home folder or the Resources root; folders and items share one order
  in a folder, PA-01 c4), `item_links.position` (order inside the owning project, area or folder; folder
  links share the folder's order with its own items and subfolders), and the two columns of `project_areas`.
- Inbox is not ordered manually: newest arrival first, by `home_changed_at desc, id`. `home_changed_at` is
  set by a trigger whenever `home` changes (also on insert), so an item moved back to Inbox comes first.
- Projects list: Active projects by `position`; Completed group by `completed_at desc` (decided 2026-12-12).
  Reopening a project appends it at the end of the Active list (PA-10 c2: the API sets a new position).
- Reordering (`POST …/move`, i) does not use `baseVersion`: two people reordering both apply, the last write
  wins for the same row (PA-08 c5). An item move still writes a revision.
- Create without a position, or move to a new home without one: append after the last sibling, as today
  (`appendPosition` in `apps/api/src/content/store.ts`).

### b.6 Creating items (D23, D25)

`POST /api/tasks|documents|events` takes `spaceId`, optional `folderId` / `home`, optional
`linkTo: [{ type: "project" | "area", id }]`. Home rules:

- No place and no `linkTo`: Inbox (D23, NV-06, TK-01, MB-07 share sheet).
- `linkTo` without a place: Resources root, then the links are added in the same transaction (D25).
- `folderId` given: that folder (409 `parent_trashed` / `archived` if it is not active).

`POST /api/projects` takes `areaIds` (PA-03); `POST /api/areas`; `POST /api/folders { spaceId, parentId? }`.

Superseded 2026-12-28 by ADR-030 and ADR-037: Capture creates an `inbox` entry in the Inbox
(`POST /api/inbox-entries`); direct creation in Tasks, the Calendar or a folder sets the home `tasks`,
`calendar` or `resources` at once; `linkTo` without a place creates a document in the Resources root, a
task in Tasks and an event in the Calendar; the default home of a typed create without a place is
ADR-037. Classification and Send: [`capture-classify.md`](capture-classify.md) section 5.

### b.7 Row Level Security

Permissions are only at space level (ADR-002); the API never replaces RLS; invisible → 404, visible but
not allowed → 403 (`apps/api/src/errors.ts`).

| Table | select | insert | update | delete (hard) |
| --- | --- | --- | --- | --- |
| `spaces` | viewer (no creation branch: insert with an own id, then select) | own, not personal | owner | none: the `areas_delete` owner policy is not carried over; spaces are removed only by `purge_trash`, `delete_space_forever` and `delete_account` (security definer) |
| `space_former_members` | viewer | none: written only by a security definer trigger on `space_members` | none | none |
| `projects`, `areas`, `folders`, `documents`, `tasks`, `events` | viewer | editor | editor | none: only `delete_forever` / `empty_trash` (security definer, owner) |
| `project_areas`, `item_links` | viewer | editor | editor (positions only, column grant) | editor (unlink) |
| `link_log` | viewer | none (trigger, security definer) | none | none |
| `task_completions` | viewer | none (`complete_task`) | none | none (`undo_task_completion`) |
| `revisions` | viewer | none | none | none |
| `deleted_accounts` | none (RLS on, no policies, no grants to `organizer_app`; read only through `account_deleted()`, `organizer_auth`) | none (only `delete_account`) | none | none |

```sql
-- sketch, not applied
create policy projects_select on projects for select to organizer_app using (has_role(space_id, 'viewer'));
create policy projects_insert on projects for insert to organizer_app with check (has_role(space_id, 'editor'));
create policy projects_update on projects for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
-- no delete policy for organizer_app on content tables: hard delete only through delete_forever
create policy item_links_select on item_links for select to organizer_app using (has_role(space_id, 'viewer'));
create policy item_links_insert on item_links for insert to organizer_app with check (has_role(space_id, 'editor'));
create policy item_links_update on item_links for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
create policy item_links_delete on item_links for delete to organizer_app using (has_role(space_id, 'editor'));
-- project_areas: the same four policies
```

Cross-space links are impossible: every FK above is composite with `space_id`, and `t1_guard` keeps
`space_id` immutable. Column grants (L2) extend to the new tables: `organizer_app` cannot update
`created_by`, `updated_by`, `deleted_by`, `archived_by`. The hard-delete policy for owners on content tables
goes away (decided 2026-12-12): permanent deletion must also remove revisions and links, which only a security
definer function can do.

Personal-space rules (CLAUDE.md, Domain rules) move unchanged from `areas` to `spaces`:
`space_protect_personal` (was `area_protect_personal`, without the parent branches), `member_protect_personal`,
`invite_protect_personal`, `user_create_personal_space`. One new exception: account deletion trashes the
personal space (D37, section i.8); the guard allows `deleted_at` on a personal space only when the
setting `app.account_deletion` is set by `delete_account` and the caller is the table owner (same pattern as
`is_checkpoint`).

### b.8 Live state helpers

`area_is_live` is replaced by two functions (not security definer, RLS applies):

```sql
-- sketch, not applied
-- folder chain up to the Resources root: 'live' | 'archived' | 'trashed' (trashed wins)
create function folder_state(p_folder uuid) returns text ...;
-- an item is shown in working views when: deleted_at is null and archived_at is null and
-- (folder_id is null or folder_state(folder_id) = 'live')
create function item_is_active(p_type entity_type, p_id uuid) returns boolean ...;
```

`liveExpr` in `apps/api/src/content/store.ts` becomes an "active" and a "visible" expression: visible
(GET by id, 200) excludes trash; active (lists, Tasks, Calendar, project and area pages) also excludes
archive.

## c. Archive (D22)

### c.1 Columns and visibility

`archived_at`, `archived_by` on projects, areas, folders, documents, tasks, events (not on spaces; the column
`areas.archived_at` of spaces goes). `archived_by` is set by a trigger `t2_archive`
(`archive_set_archived_by`, like `trash_set_deleted_by`). Archive has no expiry; `purge_trash` never touches
archived rows that are not trashed.

Archiving a folder marks only the folder; its subfolders and items are archived with it through
`folder_state` (same pattern as trash today) and come back when it is unarchived (PA-11 c1). Archived rows
are hidden from Inbox, Resources, project and area pages, Tasks, Calendar; they stay readable by id (200 with
`archivedAt`), are listed in the Archive section, and in search with `archived: true` (PA-12, NV-05).

### c.2 Read only while archived

Enforced in the database by a trigger `t1_archived` (before update) on the six content tables:

- If the row is effectively archived (`archived_at` set, or its folder chain archived) and the update changes
  any metadata field other than `archived_at` and `deleted_at`, raise SQLSTATE 55000 with constraint
  `archived` (API: 409 `archived`).
- Exemptions: `home`, `folder_id`, `position` and, for folders, `parent_id` may change in the same update that clears `archived_at`
  (unarchive to Inbox, c.4) or clears `deleted_at` (restore `{ toInbox: true }` of an archived-then-trashed
  item, d.2), and inside `delete_forever`, `empty_trash` and `purge_trash` (moving separately trashed items of
  a deleted folder to Inbox and detaching separately trashed subfolders, d.3). The functions set
  `app.system_move`, honoured only when `current_user` is the table owner (the `is_checkpoint` pattern), so
  no client can forge it. The trigger function of `t1_archived` runs with invoker rights (not security
  definer), so `current_user` is the real caller. `delete_forever`, `empty_trash` and `purge_trash` set
  `app.system_move` immediately before their moves and clear it right after; every other security definer
  function that writes content tables clears it on entry (as `collab_store_document` clears
  `app.checkpoint`).
- Trashing an archived row is allowed (PA-12 c5, "Delete" in Archive).
- Links: `t5_link_check` refuses new links to or from an archived end (409 `archived`); removing a link is
  allowed (decided 2026-12-12: unlinking is housekeeping, not an edit of the archived object).
- Documents: `collab_check_access` returns at most `viewer` while the document is effectively archived, and
  `collab_store_document` refuses (P0002) an archived document. `apps/collab/src/collab.ts` rechecks open
  connections on `document.archived` and `folder.archived` (h) and makes them read-only (PA-11 c6).

### c.3 The archive dialog for a project or area (PA-11 c2–c3)

"Unique" linked items are the active items linked to the project or area that no other active project or
area links to. Active means not archived and not trashed (a Completed project is active). Items linked
elsewhere are counted separately.

```sql
-- sketch, not applied: p_owner is the project or area id
with linked as (
  select l.id as link_id, coalesce(l.document_id, l.task_id, l.event_id) as item_id
    from item_links l
   where coalesce(l.project_id, l.area_id) = p_owner
     and item_is_active(item_type_of(l), coalesce(l.document_id, l.task_id, l.event_id))
),
shared as (
  select distinct k.item_id
    from linked k
    join item_links o on coalesce(o.document_id, o.task_id, o.event_id) = k.item_id
                     and coalesce(o.project_id, o.area_id) is not null
                     and coalesce(o.project_id, o.area_id) <> p_owner
    left join projects p on p.id = o.project_id
    left join areas a    on a.id = o.area_id
   where coalesce(p.deleted_at, a.deleted_at) is null
     and coalesce(p.archived_at, a.archived_at) is null
)
select count(*) filter (where item_id not in (select item_id from shared)) as unique_count,
       count(*) filter (where item_id in (select item_id from shared))     as shared_count
  from linked;
```

`archive_preview(p_type, p_id)` returns these two counts (open question PA-11: yes, one call). Folder links
do not count as a "use" (decided 2026-12-12: a folder link is a shortcut, not a project or area).

`archive_container(p_type, p_id, p_base_version, p_action)` does everything in one transaction, with the
project or area row locked (`for update`):

1. `baseVersion` check like PATCH (409 `conflict` if `archivedAt` or anything else changed since; 422 if
   too high).
2. Lock the candidate items (every active item linked to the project or area) `for update` in id order,
   then compute the unique items from the locked set. A concurrent link added to another project or area
   takes the item lock too (`t5_link_check` locks its target `for key share`), so the set cannot change
   between the computation and step 3. The counts may differ from the preview; the result returns them.
3. Apply `p_action` to the unique items:
   - `keep` (default): items whose home is Resources stay; items whose home is Inbox stay in Inbox
     (decided 2026-12-12: "Keep them in Resources" never moves an item).
   - `archive`: set `archived_at` on each unique item (one revision each).
   - `inbox`: set `home = 'inbox'`, `folder_id = null` on each unique item (one revision each).
4. Set `archived_at` on the project or area; its links are kept.

Returns `{ object, affected: n, shared: m }`.

### c.4 Unarchive (PA-11 c5)

`POST /api/<kind>/:id/unarchive` (editor, owner) clears `archived_at`:

- Projects and areas return with all their links (they were kept).
- A folder returns with its contents.
- An item returns to its home. If its folder chain is archived or trashed, or its folder no longer exists,
  the item moves to Inbox in the same update and the response says `movedToInbox: true` (decided 2026-12-12 for
  the trashed case; the story names "gone or archived").
- Unarchiving a row that is not archived: 404 `not_found` (same rule as restoring a row not in the trash;
  decided 2026-12-12).

## d. Trash with links (D27, D30, D31)

### d.1 Links while an end is trashed

Trashing never deletes links. Trashing a project or area hides it and its links; linked items stay where they
live (PA-13 c1). Trashing an item hides it from every project, area and folder that links to it; restoring
it brings the links back (D27). Trashing a folder hides its subtree and every item whose home is in it, and
their links (PA-13 c2). The list queries join only active ends.

### d.2 Restore (TR-03)

- Restoring a project, area or folder: its links come back. Links to items still in trash come back when
  those items are restored (TR-03 c5).
- Restoring an item whose home folder chain is trashed: 409 `parent_trashed` with
  `{ error, folderId, folderTitle }` (the topmost trashed folder) so the client can ask "Restore folder too /
  Restore to Inbox" (TR-03 c2). The request body `{ toInbox: true }` restores it into Inbox instead
  (`home = 'inbox'`, one revision). Restoring the folder first and then the item is the "Restore folder too"
  path.
- Home folder archived: the item is restored and stays hidden in the archived folder (it is listed in
  Archive with it) (decided 2026-12-12).
- Home folder no longer exists: cannot happen through the normal paths (d.3 moves such items to Inbox before
  the folder is removed); the item is in Inbox (TR-03 c3).
- Restoring a folder brings back only what was hidden with it; items trashed separately before stay in the
  trash (TR-03 c4): they have their own `deleted_at`.
- Already restored: 404 `not_found` (unchanged rule); purged: 404 too. The client shows TR-03 c6 from the
  refetch.
- Spaces: unchanged (`POST /api/spaces/:id/restore`, owner).

Trash listing: `list_trash(p_space)` becomes readable by viewers (NV-01 resolved question: viewers see the
trash read only) and gains `section` (inbox, projects, areas, resources), `purge_at` (= `deleted_at` + 30
days), `items_inside` for folders, title search, cursor paging. Only rows whose own `deleted_at` is set are
listed (as today); rows hidden by a trashed folder are listed under it (TR-01 c2).

A trashed entry can be previewed read-only (TR-02): `GET /api/trash/<kind>/:id` (any member; path decided 2026-12-12) returns the
object, `deletedAt`, `deletedBy`, `purgeAt`; for documents also `content` (the stored block tree; no collab
session); for projects and areas their links to existing items.

### d.3 Delete forever and empty trash (TR-06)

Owner only (D30; the user of a personal space is its owner). Two security definer functions:

```sql
-- sketch, not applied
create function delete_forever(p_type entity_type, p_id uuid) returns void;  -- one trashed entry
create function empty_trash(p_space uuid) returns int;                       -- all trashed entries
```

Each one:

1. Checks `has_role(space_id, 'owner')` (42501 → 403; a non-member gets 404 first).
2. Locks the row(s) `for update` and re-reads `deleted_at`: an entry restored meanwhile is skipped and, for
   `delete_forever`, raises 409 `not_in_trash` (TR-06 c5). `empty_trash` returns the count it removed and
   the skipped entries (`type`, `id`, `title`) so the client can say "<title> was restored by someone else".
3. For a folder: items whose home is in its subtree and which were hidden with it (their own `deleted_at`
   null) are removed with it; items trashed separately (own `deleted_at` set) are moved to Inbox first
   (`home = 'inbox'`, `folder_id = null`, so TR-03 c3 holds), then the subtree is deleted (TR-06 c4). A
   subfolder trashed separately before is handled like such an item: it is detached to the Resources root
   (`parent_id = null`) and stays in the trash with its own contents (TR-03 c4). The FK `items.folder_id` has
   no action (no cascade, no set null): the function deals with every item first, so a missed item makes the
   delete fail instead of losing data. The space cascade (purge of a space) deletes everything regardless.
4. Deletes the rows; FKs cascade to `item_links`, `project_areas`, `task_completions`.
5. Deletes their `revisions` and `link_log` rows (D31; revisions have no FK, so explicitly by
   `entity_id`).
6. Sends `<kind>.deleted` (hard delete, existing `t9_notify` path).

Spaces (decided 2026-12-12, decision 39 in the user stories; TR-04): an owner can delete a trashed space
forever from Deleted spaces, confirmed by typing its name. One security definer function:

```sql
-- sketch, not applied
create function delete_space_forever(p_space uuid, p_confirm_name text) returns void;
```

1. Not a member: 404 `not_found`. Not an owner: 42501 → 403 `forbidden`.
2. Locks the space row `for update`; not in the trash (restored meanwhile): 409 `not_in_trash`.
3. A personal space: 422 `personal_space` (it is removed only by account deletion and the purge, i.8).
4. `p_confirm_name` must equal the space title exactly (no trimming or case folding; the client compares the
   same way): otherwise 422 `name_mismatch`.
5. Deletes the space row. The FKs (`on delete cascade` from `spaces`) remove its content tables, links,
   `task_completions`, `link_log`, invites, memberships and former members. `revisions` has no FK, so the
   function first deletes `revisions where space_id = p_space` explicitly (and `link_log where space_id =
   p_space`, so nothing depends on cascade order). The purge (d.4) removes a trashed space the same way.
6. Sends `space.deleted`; the API sends `access_revoked` to every member's open streams (as on trash), and
   collab closes the space's connections.

The 30-day purge of trashed spaces stays.

### d.4 Automatic purge and deleted spaces

`purge_trash(interval '30 days')` stays the daily cron and calls the same removal as d.3 for every entry older
than 30 days (spaces included, personal spaces of deleted accounts included, d.3 step 3 for folders). The
deleted spaces list for owners exists (`GET /api/spaces/trash`, TR-04); it gains `purgeAt`, and each entry can
be deleted forever at once (`delete_space_forever`, d.3).

## e. Routines (D21; TK-09, TK-10, TK-11)

### e.1 Columns on tasks

```sql
-- sketch, not applied
due_date         date,                                  -- D20: date only (was due_at timestamptz)
description      text not null default '' check (char_length(description) <= 10000),
assignee_id      uuid references users (id) on delete set null,   -- see i.9 (D5)
repeat_rule      text check (repeat_rule is null or is_valid_rrule(repeat_rule)),  -- same subset as events
repeat_start     date,                                  -- DTSTART of the rule (first due date)
repeat_mode      repeat_mode not null default 'by_schedule',  -- by_schedule | from_completion | ask
repeat_count     int not null default 0,                -- completions logged, for COUNT
check (repeat_rule is null or repeat_start is not null)   -- due_date may be null ("No date", e.3)
```

The rule format is the event subset (f.1) without times (the rule works on dates). Weekly with weekdays,
monthly on day N or on the Nth weekday, yearly, `INTERVAL`, `UNTIL` (date) or `COUNT`. If no first due date
is set, the API sets the first date by the rule from today (TK-09 c3). "Stop repeating" sets
`repeat_rule = null` and keeps `due_date` (TK-09 c4). Resources › Routines = `tasks?repeating=true`.

### e.2 Completion log

```sql
-- sketch, not applied
create table task_completions (
  id             uuid primary key default gen_random_uuid(),
  space_id       uuid not null,
  task_id        uuid not null,
  completed_at   timestamptz not null default now(),
  completed_by   uuid references users (id) on delete set null,
  due_date       date,                -- the due date that was completed
  next_due_date  date,                -- the due date it moved to (null: the routine ended)
  before_state   jsonb not null,      -- status, due_date, repeat_rule, repeat_count before (for undo)
  task_version   int not null,        -- the task version this completion produced
  foreign key (space_id, task_id) references tasks (space_id, id) on delete cascade
);
create index task_completions_task_idx on task_completions (task_id, completed_at desc, id);
```

Implemented 2026-12-15: `before_state` also holds `completed_at` and `repeat_start` (status, due_date,
completed_at, repeat_rule, repeat_start, repeat_count), and the index is
`task_completions_task_idx (task_id, completed_at desc, id desc)` (the list order). The rule CHECK on tasks
is named `routine_needs_start`.

### e.3 Complete (atomic)

`POST /api/tasks/:id/complete { baseVersion, completedOn, nextDueDate? }` (editor, owner) runs
`complete_task(p_task, p_base_version, p_completed_on, p_next_due)` in one transaction, task row locked:

- Not a routine: same as PATCH `status: done` (no completion row; decided 2026-12-12: the log is for routines,
  TK-11).
- Routine: the API computes the next due date in TypeScript with the same rule code as events (f.4):
  - `by_schedule`: the next date of the rule (anchored on `repeat_start`) after the current `due_date` (so a
    hand-edited due date is followed by the rule again, TK-10 c5); if `due_date` is null, the first date of
    the rule after `completedOn`;
  - `from_completion`: `completedOn` + the rule's step (e.g. every 7 days → +7; for weekly with weekdays,
    the next matching weekday after `completedOn`);
  - `ask`: `nextDueDate` from the body (the client's date picker; closing it sends no value and the
    scheduled date is used); `nextDueDate: null` means "No date" (the task then has no due date and stays a
    routine; the next completion then computes from `completedOn` as above; decided 2026-12-12).
  - If the rule ends (UNTIL passed or `repeat_count + 1 = COUNT`): status `done`, `repeat_rule = null`
    (TK-10 c4). This final completion is logged too, with `next_due_date = null`, so it shows in the
    history and can be undone.
  - Otherwise: insert the completion row, set `due_date = next`, `status = 'todo'`, `completed_at = null`,
    `repeat_count + 1`. One task revision (changed fields `dueDate`, `repeatCount`).
- `completedOn` is the client's local date (overdue and "today" are in the viewer's zone, D20); the server
  accepts it only within one day of its own UTC date (400 otherwise; decided 2026-12-12).
- PATCH `status: done` on a routine: 422 `use_complete` (decided 2026-12-12), so a routine is never left Done by
  accident.

Returns `{ task, completion }`. Live: `task.updated` (the client refetches the history, TK-11 c3).

Implemented 2026-12-15: the signature is `complete_task(p_task, p_base_version, p_next_due date, p_ended
boolean)`, with no `p_completed_on`. The API locks the task, checks `baseVersion` and `completedOn`, computes the
next date and whether the routine ends (`@organizer/rules`), and passes `next_due` and `ended`. The function
re-checks access and the version and writes the task and the completion row. A task that does not repeat is
completed by the API itself, like PATCH.

### e.4 Undo a completion (TK-10 c6)

`POST /api/tasks/:id/completions/:completionId/undo { baseVersion }` runs `undo_task_completion`: allowed only
for the latest completion of the task and only while the task version is still `task_version` (else 409
`conflict` with the current task). It restores `before_state` as a new task version (history is not
rewritten) and deletes the completion row (the story says the log entry is removed).

### e.5 History and baseVersion

Completions change the task through the normal triggers, so each one leaves a revision and bumps the version;
a concurrent PATCH of another field merges, a PATCH of `dueDate` or `status` gets 409. `restore_revision` of a
task restores the rule fields and `due_date`, never completion rows. `GET /api/tasks/:id/completions`
(any member) is a cursor-paginated list, newest first (TK-11).

## f. Recurring events and time zones (D6, D7; EV-04 to EV-07)

### f.1 Rule

RRULE subset (RFC 5545 syntax, one line without `RRULE:`), validated by the API (Zod plus a parser) and by a
`is_valid_rrule(text)` CHECK in the database (grammar only):

- `FREQ` = `DAILY | WEEKLY | MONTHLY | YEARLY`, `INTERVAL` = 1–999 (bound decided 2026-12-12);
- `BYDAY` for WEEKLY (list of `MO`–`SU`); for MONTHLY either `BYMONTHDAY` = 1–31 or `BYDAY` with one ordinal
  (`1MO`…`4MO`, `-1MO`) for "the Nth weekday" (EV-05 c1);
- at most one of `UNTIL` (a local date-time for timed events, a date for all-day and tasks) and `COUNT`
  (1–1000, bound decided 2026-12-12);
- nothing else (`BYSETPOS`, `BYHOUR`, `WKST`, … are rejected).

Monthly on day 31 skips shorter months (RFC behaviour, EV-05 c3). COUNT < 1 or UNTIL before the start: 400
`invalid_request` (EV-05 c4).

### f.2 Columns on events

```sql
-- sketch, not applied
all_day          boolean not null default false,
start_local      timestamp,            -- timed: wall-clock start in `timezone`
end_local        timestamp,
start_date       date,                 -- all-day: plain dates, end inclusive (D7)
end_date         date,
timezone         text not null,        -- IANA name; default: the creator's device zone (sent by the client)
rrule            text check (rrule is null or is_valid_rrule(rrule)),
exceptions       jsonb not null default '{}',   -- f.3
start_at         timestamptz not null, -- first occurrence instant, maintained by trigger (index, filters)
end_at           timestamptz not null,
recurrence_end_at timestamptz,         -- end of the last occurrence; null = never ends (set by the API)
check ((all_day and start_date is not null and end_date is not null and end_date >= start_date
              and start_local is null and end_local is null)
    or (not all_day and start_local is not null and end_local is not null and end_local >= start_local
              and start_date is null and end_date is null))
create index events_range_idx on events (space_id, start_at, recurrence_end_at)
  where deleted_at is null and archived_at is null;
```

The API computes `start_at`/`end_at` with the same zone code as the expansion (f.5), so one DST rule applies
everywhere (PostgreSQL's `at time zone` resolves gaps and overlaps by its own rule, which is not pinned
here); for all-day events they are the dates at 00:00 UTC, and queries widen all-day ranges by one day. A
trigger only checks that the time zone is known (a conversion error → 400 `invalid_request`) and that the
columns are present. API names: `startsAt`/`endsAt` stay the instants (read only);
the client writes `startLocal`, `endLocal`, `timezone` or `startDate`, `endDate`.

Changing the zone keeps the wall-clock time and moves the instant (EV-04 c3): the stored fields are the local
ones. `recurrence_end_at` is computed by the API on save (for `COUNT` by expansion), so range queries can
select candidate series without expanding everything.

### f.3 Exceptions ("Only this event", EV-06 c2, c6)

Stored in `events.exceptions`, keyed by the occurrence's original local start (ISO, e.g.
`"2027-03-02T09:00"`, or the date for all-day):

```json
{ "2027-03-02T09:00": { "cancelled": true },
  "2027-03-09T09:00": { "fields": { "startLocal": "2027-03-09T10:00", "title": "Moved" } } }
```

**A column, not a table (decided 2026-12-12).** Exceptions then share the event's version, revisions, restore and
`baseVersion` check for free. Two people editing different occurrences touch the same field `exceptions`.
`changed_fields_since` only knows columns, so when it reports `exceptions` the API diffs the column per key
between the snapshot at `baseVersion` (from `revisions`) and the current value; only keys changed on both
sides conflict (`conflictingFields: ["exceptions.<key>"]`), other keys merge.
At most 500 keys per series (CHECK on `jsonb` key count, decided 2026-12-12).

"All events" edits the series fields and removes those same fields from every override, so other overridden
fields stay (EV-06 c4). Changing the rule clears overrides whose key is no longer an occurrence.

Re-keying (decided 2026-12-15, step 8c; replaces "changing the start clears the overrides" when the rule
pattern is unchanged): when a series edit ("All events", or the new series of "This and following") moves
the start (`startLocal` / `startDate`) and the rule pattern is otherwise the same (FREQ, INTERVAL, BYDAY,
BYMONTHDAY, the Nth weekday, the end form none / UNTIL / COUNT), every exception key shifts by the same
difference (local wall-clock difference; all-day in days; for a rule with BYDAY, BYMONTHDAY or an Nth
weekday, whose dates do not come from the start, only the time-of-day difference: each key keeps its
date, and an all-day series is not re-keyed), and an override's own `startLocal`/`endLocal`
(`startDate`/`endDate`) shifts with it instead of being stripped. Then keys that are not occurrences of the
new series are dropped and override values equal to the series are dropped (the f.3 rule). A rule pattern
change does not re-key (non-occurrences dropped, as before); a time zone change keeps the keys. A re-keying
counts as a change of every affected key (old and new) for the per-key conflict check.

### f.4 "This and following" (EV-06 c3, c6, c8)

One API transaction (`withUserTx`), series row locked with `baseVersion`:

1. Old series: `UNTIL` = the occurrence's original local start minus one second (all-day: the day before);
   with `COUNT`, the API converts it to the equivalent `UNTIL`. Overrides from the cut onward are removed from
   it.
2. New series: a new event with the changed fields, `rrule` starting at the occurrence (remaining `COUNT` if
   the old one had one), the same home and folder, the moved overrides, and copies of the old series'
   `item_links` (same projects and areas, appended at the end).
3. On the first occurrence it is "All events" (EV-06 c8). Delete with "This and following" is step 1 only;
   delete "All events" trashes the series.

The new series is a separate event with its own history (decided 2026-12-12: no `series_parent_id`).
Implemented 2026-12-15 (step 8c): the moved overrides are stripped and re-keyed like an "All events" edit
(f.3) when the new series' start differs from the occurrence's original start; the link copies are normal
inserts (logged in `link_log`), and folder links are copied only when the folder still accepts the event
(b.4), else skipped, as are links whose owner is trashed or archived; a copy skipped for a trashed owner
is not recreated when that owner is restored. The new series is inserted with its exceptions in one
version (`organizer_app` may insert `exceptions`). Delete "All events" (and "This and following" on the
first occurrence) trashes an archived series too (c: trash is allowed while archived).

### f.5 Expansion

In the API, in TypeScript (libraries decided 2026-12-12: `rrule` 2.x for the rule arithmetic on floating local
times, `luxon` 3.x for zone conversion; both pinned in `apps/api` `dependencies`, which `build:api` requires).
Steps for `[from, to)`:

1. Select candidate series by `start_at < to` and (`recurrence_end_at is null` or `recurrence_end_at > from`).
2. Expand each rule in local wall-clock time from `start_local` (no zone), then drop cancelled keys and apply
   overrides.
3. Convert each local start to an instant in the event's zone; the duration is kept in local time
   (`end_local - start_local`).
4. Keep occurrences overlapping `[from, to)`; at most 1000 occurrences per series and 5000 per request
   (decided 2026-12-12; above that 422 `range_too_large`).

DST (EV-04 c4): the wall-clock time is kept in the event's zone, so a weekly 09:00 Amsterdam event stays at
09:00 local and its UTC instant moves. A local time that does not exist (spring-forward gap) moves forward by
the gap (02:30 → 03:30); an ambiguous local time (fall-back overlap) takes the earlier instant (the first
02:30). This is the "compatible" rule of Temporal; tests pin it whatever the library does.

Tasks use the same rule code on dates only (e.3); no zone is involved.

## g. Version history

- Versioned (snapshot in `revisions`, the existing triggers): `spaces`, `projects`, `areas`, `folders`,
  `documents`, `tasks`, `events`. `entity_type` grows to those seven kinds. New fields are in the
  snapshots automatically (`to_jsonb(new)`): `deadline`, `status`, `description`, `home`, `folder_id`,
  `archived_at`, `due_date`, `repeat_*`, `start_local`, `end_local`, `start_date`, `end_date`, `rrule`,
  `exceptions`. `archived_by` is excluded from `meta_changed_fields` like `deleted_by`; `home_changed_at`,
  `start_at`, `end_at`, `recurrence_end_at` are derived and excluded too.
- `changedFields` in API names; new kinds: `archivedAt` like `deletedAt`. History item `kind` gains
  `archive` (archived_at set or cleared) (decided 2026-12-12).
- `restore_revision` per kind restores: project title, description, deadline, status, completed_at,
  position; area title, description, position; folder title, parent_id, position (move rules); items their
  fields and `home`, `folder_id`, `position` (move rules: 409 `parent_trashed`, 409 `archived`). Never
  `deleted_at`, never `archived_at` (archive is a separate action, like trash), never links (D32), never task
  completions, never document text (ADR-018). For events, `recurrence_end_at`, `start_at` and `end_at` are
  derived: the API recomputes them from the snapshot and writes them just before `restore_revision`, in the
  same transaction, so the new revision carries them (they are excluded from `changed_fields`, so this adds
  no version; implemented 2026-12-15, step 8a).
- Restoring an archived object: 409 `archived` (unarchive first).

**Link changes (D32, VH-06).** Decided 2026-12-12: links are not versioned with the project or area; every add or
remove is a row in `link_log`, written by a security definer trigger on `item_links` and `project_areas` (insert and delete;
position changes are not logged):

```sql
-- sketch, not applied
create table link_log (
  id          bigint generated always as identity primary key,
  space_id    uuid not null references spaces (id) on delete cascade,
  op          text not null check (op in ('linked', 'unlinked')),
  owner_type  entity_type not null,   -- project | area | folder
  owner_id    uuid not null,
  target_type entity_type not null,   -- area (for project_areas) | document | task | event
  target_id   uuid not null,
  link_id     uuid not null,
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index link_log_owner_idx  on link_log (owner_id, created_at desc, id);
create index link_log_target_idx on link_log (target_id, created_at desc, id);
```

This is an exception to the rule "every change to every entity leaves a full snapshot in `revisions`"
(CLAUDE.md, Domain rules; ADR-003, amended 2026-12-12; ADR-020) and replaces the PA-07 note "versioned with
the project/area" (decision 40 in the user stories). Reasons for the log: link changes would otherwise bump
the version of the project, the area and the item on every tick in the picker, and undo per entry (VH-06)
needs one record per link change anyway. CLAUDE.md states the exception: links are versioned in `link_log`,
and version restore never touches links.

A project↔area change is shown in both histories (owner = project, target = area; the area's history
reads it through `link_log_target_idx`). `GET /api/projects/:id/revisions` and `…/areas/:id/revisions`
merge revisions and link log entries by time: link entries have `kind: "link"`, `op`, `target { type, id }`,
`authorIds`, `createdAt`, `logId`. Undo, one entry at a time (VH-06 c2–c3):
`POST /api/link-log/:logId/undo` (editor, owner): undoing `linked` removes the link if it still exists (else
409 `already_unlinked`); undoing `unlinked` adds it again at the end if both ends are active (else 409
`archived` or 404 `not_found`; 409 `already_linked` if it exists). The undo is itself logged; the log is
never rewritten.

Delete forever and the purge remove the revisions and link log rows of what they delete (D31). Revisions are
otherwise kept forever (ADR-016).

## h. Live updates

Same channel, same notification-only payload `{ type, id, spaceId, version }` (ADR-017), sent by
`notify_change` and `notify_member_change`:

| type | id | version | when |
| --- | --- | --- | --- |
| `project.*`, `area.*`, `folder.*` | the row | row version | created, updated, deleted, restored, archived, unarchived |
| `document.*`, `task.*`, `event.*` | the row | row version | as today, plus archived, unarchived |
| `space.*` | the space | row version | as today (now from the `spaces` table, not `parent_id is null`) |
| `link.created`, `link.deleted`, `link.updated` | the link id | null | `item_links` and `project_areas` insert, delete, position change |
| `member.*`, `invite.*` | as today | null | `invite.updated` also on revoke (no more delete) |
| `document.content` | as today | — | unchanged |

- New ops `archived` / `unarchived` (`archived_at` null → set, set → null) (decided 2026-12-12, so clients and
  collab can react without diffing).
- A routine completion is `task.updated` (no `task.completed`; the completion row is read with the task).
- Undo of a link log entry sends `link.created` or `link.deleted`.
- `link.*` carries only the link id (a deleted link cannot be looked up). Client rule: on any `link.*` of the
  space, refetch every visible view that shows links (project and area pages, item chips, the open folder,
  Inbox chips). The payload stays four keys (ADR-017).
- `apps/api/src/live/` routes by `spaceId`; no change for the new kinds besides the `StreamMessage` union in
  `packages/shared/src/live.ts`. `apps/collab/src/collab.ts` also rechecks on `document.archived`,
  `document.unarchived`, `folder.archived`, `folder.deleted`, and drops `area.deleted` (areas no longer hold
  documents).

## i. API surface

Conventions stay: Zod shapes in `@organizer/shared`, `{ error: code }` for every error (also Fastify's own:
400 `invalid_json`, 415 `unsupported_media_type`, 413 `payload_too_large`, 404 `not_found`, other 400
`bad_request`; unexpected 500 `internal_error`; 2026-12-20), PATCH with `baseVersion` and 409
`conflict` (`current`, `conflictingFields`; spaces too since 2026-12-20), 422 for `baseVersion` too high, lists `{ items, nextCursor }`
with `limit` 1–100 and an opaque cursor. Every object has `id, spaceId, version, createdAt, updatedAt,
createdBy, updatedBy`; content objects add `archivedAt, archivedBy`.

### i.1 Spaces, sections and items

Superseded 2026-12-28 in part by ADR-030 ([`capture-classify.md`](capture-classify.md) sections 3–5): the
Inbox also lists `inbox` entries and configured, unsent items; Resources lists folders and documents only
(item and link entries are documents); new routes `POST /api/inbox-entries`, `POST /api/items/:id/kind`,
`POST /api/items/:id/send`, `POST /api/items/:id/escalate`.

| Route | Body / query | Response | Errors |
| --- | --- | --- | --- |
| `GET /api/spaces/:id/counts` | | `{ inbox }` | 404 |
| `GET /api/spaces/:id/inbox` | `limit, cursor` | items (tasks, documents, events mixed, `type`, `links: [{ id, title, kind: project\|area }]`: direct links to active projects and areas, link position then owner id, one query per page; 2026-12-25), newest arrival first | 404 |
| `GET /api/spaces/:id/resources` | `folderId?` (root if absent) | entries `{ entry: "folder" \| "item" \| "link", … }` by position | 404 |
| `GET /api/spaces/:id/folders` | | flat folder tree `{ id, parentId, title, position }` (move dialog, breadcrumbs) | 404 |
| `GET /api/spaces/:id/projects` | `status=active\|completed`, `sort=manual\|deadline\|title\|updated\|created`, `order=asc\|desc`, `include=openTasks`, `tz` (IANA, required with `include`) | projects (active by `sort`, default position; completed always by `completed_at desc`); with `include` card data (below) | 400, 404 |
| `GET /api/spaces/:id/areas` | `sort=manual\|title\|updated\|created`, `order`, `include=openTasks`, `tz` (IANA, required with `include`) | areas by `sort` (default position; replaces the nested list) | 400, 404 |
| `POST /api/projects` | `{ spaceId, title, description?, deadline?, areaIds? }` | 201 Project (Active, appended) | 400, 403, 404 |
| `POST /api/areas` | `{ spaceId, title, description? }` | 201 Area | 400, 403, 404 |
| `POST /api/folders` | `{ spaceId, parentId?, title, position? }` | 201 Folder | 400, 403, 404, 409 `parent_trashed` / `archived`, 422 `folder_too_deep` |
| `POST /api/tasks\|documents\|events` | as today minus `areaId`, plus `home?`, `folderId?`, `linkTo?` (b.6) | 201 object | as today, 409 `archived` |
| `GET\|PATCH /api/<kind>/:id` | PATCH `{ baseVersion, …fields }` (not home, folder, position) | object | as today, 409 `archived` |
| `POST /api/<kind>/:id/move` | `{ home?, folderId?, parentId? (folders), position? }` | object | 409 `parent_trashed` / `archived`, 422 `cycle` / `folder_too_deep`, 400 `invalid_position` |
| `POST /api/projects/:id/complete`, `…/reopen` | `{ baseVersion }` | Project | 409 `conflict` |
| `GET /api/projects/:id/links` | `type?` | `{ areas: [...], items: [...], hiddenArchivedCount }` in the project's order | 404 |
| `GET /api/areas/:id/links` | | `{ projects: [...], items: [...], hiddenArchivedCount }` in the area's order | 404 |
| `GET /api/<itemkind>/:id/links` | | `{ home: { type, folderPath }, projects: [...], areas: [...] }` (chips with status, archived) | 404 |

`<kind>` is `projects`, `areas`, `folders`, `documents`, `tasks`, `events`. Deleting, restoring, revisions
and restore of a version follow today's routes for every kind. The old `/api/areas` meaning (nested areas)
and the `areaId` filters are removed.

### i.2 Links

| Route | Body | Response | Errors |
| --- | --- | --- | --- |
| `POST /api/links` | `{ from: { type: project\|area\|folder, id }, to: { type: area\|document\|task\|event, id }, position? }` | 201 Link `{ id, spaceId, from, to, position, toPosition? }` | 403, 404, 409 `archived` / `already_linked`, 422 `cross_space` |
| `POST /api/links/batch` | `{ add: [{ from, to }], remove: [linkId] }` (≤ 100) | `{ results: [{ ok } \| { error }] }` per entry; never all-or-nothing (PA-07 c4) | 400, 403 |
| `PATCH /api/links/:id` | `{ position }` or, for project↔area, `{ side: project\|area, position }` | Link | 404, 400 `invalid_position` |
| `DELETE /api/links/:id` | | 204 | 403, 404 |
| `POST /api/link-log/:logId/undo` | | 200 `{ link \| null }` | 404, 409 (g) |

### i.3 Archive

| Route | Body / query | Response | Errors |
| --- | --- | --- | --- |
| `POST /api/<kind>/:id/archive` | `{ baseVersion }` (items, folders) | object | 409 `conflict` / `archived`, 403 |
| `GET /api/projects\|areas/:id/archive-preview` | | `{ unique, shared }` | 404 |
| `POST /api/projects\|areas/:id/archive` | `{ baseVersion, linkedItems: keep\|archive\|inbox }` | `{ object, affected, shared }` | 409, 422, 403 |
| `POST /api/<kind>/:id/unarchive` | | object, plus `movedToInbox` for items | 404, 403 |
| `GET /api/spaces/:id/archive` | `section, q?, limit, cursor` | `{ type, id, title, archivedAt, archivedBy }`, newest first | 404 |

### i.4 Trash

| Route | Body / query | Response | Errors |
| --- | --- | --- | --- |
| `GET /api/spaces/:id/trash` | `section, q?, limit, cursor` (any member) | `{ type, id, title, deletedAt, deletedBy, purgeAt, itemsInside? }` | 404 |
| `GET /api/trash/<kind>/:id` | | object + trash info (+ `content` for documents, links for projects and areas) | 404 |
| `POST /api/<kind>/:id/restore` | `{ toInbox? }` (items) | object | 404, 409 `parent_trashed` (+ `folderId`, `folderTitle`) |
| `DELETE /api/trash/<kind>/:id` | | 204 | 403, 404, 409 `not_in_trash` |
| `POST /api/spaces/:id/trash/empty` | | `{ deleted: n, skipped: [{ type, id, title }] }` | 403, 404 |
| `GET /api/spaces/trash` | | as today plus `purgeAt` | |
| `POST /api/spaces/:id/delete-forever` | `{ confirmName }` (owner) | 204 | 403, 404, 409 `not_in_trash`, 422 `name_mismatch` / `personal_space` |

`DELETE /api/spaces/:id` stays the soft delete (to the trash), so deleting a space forever has its own route.

### i.5 Tasks, routines, calendar

`GET /api/spaces/:id/tasks` (TK-07, open question TK-07):

- `status` (comma list), `assignee` (comma list of user ids, `me`, `none`, `former` = not a current member),
  `dueBefore`, `dueAfter` (dates, inclusive), `noDue=true`, `projectId` | `areaId` (linked tasks) |
  `folderId` with `subfolders=true`, `repeating=true`, `includeDone` (default false; D4 "Hide done").
- Status is always the first key (To do, In progress, Done, whatever `order`; decision 51), then
  `sort=due|updated|created|title` (`order=asc|desc`); `due` sorts tasks without a date last in their status
  group; ties by id. The cursor holds the sort, order, status and sort key.
- Overdue / Today quick filters are `dueBefore` / `dueAfter` with the viewer's local date (the client knows
  it; D20). Only active tasks (not archived, not trashed).

| Route | Body | Response | Errors |
| --- | --- | --- | --- |
| `POST /api/tasks/:id/complete` | `{ baseVersion, completedOn, nextDueDate? }` | `{ task, completion \| null }` | 409, 422, 400 |
| `GET /api/tasks/:id/completions` | `limit, cursor` | `{ id, completedAt, completedBy, dueDate, nextDueDate }` newest first | 404 |
| `POST /api/tasks/:id/completions/:cid/undo` | `{ baseVersion }` | Task | 404, 409 |
| `GET /api/spaces/:id/calendar` | `from`, `to` (dates), `tz` (IANA), `types=events,tasks,projects` | `{ events: [Occurrence], tasks: [Task], projects: [ProjectDeadline] }` | 400, 404, 422 `range_too_large` |
| `GET /api/spaces/:id/agenda` | `tz` (IANA, required), `types=tasks,events,deadlines`, `assignees=me,<userId>,unassigned`, `links=<projectOrAreaId>,…`, `notLinked`, `showDone`, `showPast`, `showTomorrow` | `{ now, overdue, overdueTotal, today, tomorrow, truncated }` (NV-13, NV-14) | 400, 404 |
| `PATCH /api/events/:id/occurrences/:key` | `{ baseVersion, scope: this\|following\|all, …fields }` | `{ event, newSeries? }` | 409, 422 |
| `DELETE /api/events/:id/occurrences/:key` | `?scope=this\|following\|all&baseVersion=` | `{ event \| null }` | 409 |

Calendar (D28, EV-07, open question EV-07/TK-07): `to - from` ≤ 366 days; the range in instants is `[from
00:00, to 00:00)` in `tz`. `Occurrence = { eventId, key, title, startsAt, endsAt, allDay, startDate?,
endDate?, timezone, recurring, modified, location }`; tasks with `due_date` in the range (incl. Done; the client hides
them); projects with `deadline` in the range (both statuses, `status` included). No pagination
(decided 2026-12-12; bounded by f.5 limits).

Agenda (NV-13, NV-14, decisions 43, 50): one response for the path space, day boundaries at local
midnight in `tz`: `now` (timed single-day occurrences in progress), `overdue` (open tasks due before
today, a routine once, and deadlines before today of active projects; oldest first, ≤ 50, `overdueTotal`),
`today` (occurrences, deadlines, tasks due or completed today, routine completions of today; all-day
and multi-day occurrences and deadlines first, then timed occurrences, done tasks and completions in one
chronological sequence, then open tasks by due date and title; ≤ 200, `truncated.today`), `tomorrow` (the same without completions). Multi-day occurrences carry `dayIndex` /
`dayCount` on each covered day. Items carry their direct project/area links. Filters apply before the caps.

### i.6 Search (D9, NV-05)

`GET /api/search?q=&spaceId?&limit&cursor` (`q` 2–200 characters): every space the user is a member of (RLS
decides; no role filter, NV-05 resolved question). Matches titles of projects, areas, folders, documents,
tasks, events and document `plain_text`; excludes trashed rows, rows hidden by a trashed folder and
everything in a trashed space; includes archived ones with `archived: true`, where archived is the effective
state (own `archived_at` or inside an archived folder). `q` is matched literally: the API escapes `\`, `%`
and `_` and the query uses `ILIKE … ESCAPE '\'`.

Item: `{ type, id, spaceId, spaceName, title, home, folderId, homePath: [{ id, title }], archived, snippet? }`
(`home` 2026-12-25: an item's `inbox` | `resources`, a folder `resources`, a project `project`, an area
`area`; archived rows keep their real home; `folderId` an item's folder or a folder's parent, else null). Order: title
matches before text matches, then `updated_at desc, id`. `snippet` is up to 160 characters of `plain_text`
around the first match, with the match offsets (`[start, end]`) so the client highlights it.

Decided 2026-12-12: `pg_trgm` GIN indexes on `title` (all six tables) and on `documents.plain_text`, queried with
`ILIKE '%q%'` (substring, any language, works from 2 characters). The `search tsvector` column (fixed to
`'russian'`) is dropped; collab keeps writing `plain_text`. Suggestions for `[[` (DC-11 c1) use the same
route with `limit=10` and the current space first (`spaceId` boosts, not filters).

Note 2026-12-16 (ADR-026): under RLS the planner never used the trigram indexes (`ILIKE` is not
leakproof), so a search took about 1.1 s. The ids of a page now come from the security definer
`search_candidates` (the caller's spaces from `app.user_id` only, ids only, early stop after the page);
the page rows are still read under RLS. Order: title matches, then text matches; inside each pass the
`spaceId` space first, then `updated_at desc, id`. `snippet` can be absent for a text match when the
match's position cannot be mapped.

Note 2026-12-16 (ADR-026, decided): document text is searched only when `q` has a run of 3
or more consecutive letters or digits (Unicode; the characters pg_trgm makes trigrams of); otherwise
titles only (no trigram, so the text pass read every document: 0.5–0.8 s). The page says
`textSearched` so the client can show "Type one more character to search in document text". `[[`
suggestions and Cmd/Ctrl+K, where short queries are typed, look for titles.

Client rule (2026-12-20): a page can hold fewer than `limit` items (even none) while `nextCursor` is not
null: a candidate that Row Level Security hides when the page is read is dropped, not replaced. A short
page is not the end; the client keeps paging until `nextCursor` is null.

### i.7 Batch resolve (DC-11, open question 3)

`POST /api/items/resolve { ids: uuid[] }` (1–100 ids) →
`{ items: [{ id, status: "ok" | "trashed" | "archived" | "no_access" | "purged", type?, title?, spaceId? }] }`.
`type`, `title`, `spaceId` only for `ok`, `archived` and `trashed` (the reader is a member). Telling
`no_access` from `purged` needs to see rows RLS hides: a security definer function `resolve_items(uuid[])`
returns, for ids not visible to the caller, only whether a row exists anywhere (no data). This leaks the
existence of a uuid, which is acceptable: ids come from documents the reader can open (decided 2026-12-12).

### i.8 Me, preferences, account (D10, D29, D37; ST-02 to ST-06)

Users: `display_name` becomes the name set in Organizer (nullable, 1–100 trimmed code points, decided
2026-12-12, open question ST-02); a new `idp_name` holds the token name (refreshed on sign-in as today, 1–80). The shown
name is `coalesce(display_name, idp_name)` (ST-02 c4). `email` and `avatar_url` stay from the token.

| Route | Body | Response | Errors |
| --- | --- | --- | --- |
| `GET /api/me` | | as today plus `displayName` (shown), `customName`, `avatarUrl`, `preferences { theme, weekStart }` | |
| `PATCH /api/me` | `{ displayName?: string \| null, preferences?: { theme?, weekStart? } }` | Me | 400 |
| `GET /api/me/deletion-check` | | `{ blockedBy: [{ id, name }] }` (shared live spaces where I am the only owner) | |
| `DELETE /api/me` | `{ confirmEmail }` | 204 | 400 (email mismatch), 409 `sole_owner` (+ `spaces`) |

- Preferences live in the existing `users.settings jsonb` (open question ST-03: per account), validated by
  Zod: `theme` `system|light|dark` (default `system`), `weekStart` `monday|sunday|saturday` (default
  `monday`). PATCH of `/api/me` is last write wins, no `baseVersion` (decided 2026-12-12: one user, rare writes).
- Name changes notify nothing new; other members see them on their next refetch (decided 2026-12-12).
- `delete_account()` (security definer, called as `organizer_app` with `app.user_id`) in one transaction:
  1. Refuse with `sole_owner` if the user is the only owner of a shared live space (ST-06 c2).
  2. Shared spaces in the trash where the user is the only owner are deleted for good (nobody else can
     restore them) (decided 2026-12-12).
  3. Remove the user's memberships of shared spaces (they become former members, i.9).
  4. Trash the personal space (`app.account_deletion`, b.7); the purge deletes it after 30 days.
  5. Anonymise the row (a tombstone keeps every `created_by`, `updated_by`, `assignee_id`, revision author
     valid): `keycloak_sub = null`, `email = null`, `display_name = null`, `idp_name = null`,
     `avatar_url = null`, `settings = '{}'`, `deleted_at = now()`. `keycloak_sub` and `email` become
     nullable, with `check (deleted_at is not null or (keycloak_sub is not null and email is not null))`.
  Clients show "Deleted user" for a tombstone (ST-06 c4). While a `deleted_accounts` row exists for a
  sub, sign-in with it is refused (below). Once the Keycloak user is gone, signing up again creates a new
  Keycloak user with a new `sub`, so `resolveUser` creates a new user with a new personal space (ST-06 c5).
- The Keycloak user is deleted too (decided 2026-12-12, decision 38 in the user stories; ADR-025), by the
  user, through Keycloak's own "Delete Account" required action. The API holds no Keycloak admin secret.
  The realm `myapps` is shared with other apps (ADR-009), so this removes the user's sign-in for every app
  on it; ST-06 shows a warning. Design:
  - In the same transaction as steps 1–5, `delete_account` inserts the user's `keycloak_sub` into
    `deleted_accounts` (a tombstone: sub and date only, no email or name; only the date, so it cannot be
    matched to `users.deleted_at`) before nulling it on the users row:

    ```sql
    -- sketch, not applied
    create table deleted_accounts (
      keycloak_sub text primary key,
      deleted_on   date not null default current_date
    );
    alter table deleted_accounts enable row level security;  -- no policies
    -- no grants to anyone but the owner; written only by delete_account (security definer)
    create function account_deleted(p_sub text) returns boolean;  -- security definer
    -- execute granted to organizer_auth only (the API login uses it with `set local role`, ADR-009);
    -- never to organizer_app
    -- after insert on users: if deleted_accounts holds new.keycloak_sub, raise SQLSTATE 42501 with
    -- constraint 'account_deleted' (mapDbError → 403 account_deleted); the trigger function is
    -- security definer (owned by the table owner, search_path pinned): organizer_auth has no grants
    -- on deleted_accounts
    ```

  - `DELETE /api/me` answers 204 after commit. The client then drops only its own tokens (no RP-initiated
    logout: the Keycloak session must stay alive) and starts an auth request with `kc_action=delete_account`
    (Keycloak 26 application-initiated action; web: redirect; mobile: system browser auth session).
    Keycloak shows its own "Delete account" confirmation. Keycloak 26 may first ask the user to sign in
    again (maximum authentication age for application-initiated actions).
  - Success: Keycloak deletes the user and shows its own "account deleted" page, with no redirect back to
    Organizer (accepted; no custom theme, the realm is shared).
  - Cancel or error: Keycloak redirects to `redirect_uri` (the Organizer "kc_action return page") with
    `kc_action_status=cancelled` or `error`. The page shows "Your sign-in account was not deleted" with
    "Delete sign-in account" (cancelled) or "Try again" (error); it never claims success.
  - Mobile: a dismissed auth sheet gives no callback, so the outcome is unknown; the app goes to the sign-in
    screen (ON-02 c6 covers an account that still exists).
  - This is Keycloak 26's documented and source behaviour; confirm it on the real realm before release.
  - Account still present: the Organizer data is already gone. Sign-in with that `sub` gets 403
    `{ "error": "account_deleted" }`: `resolveUser` (as `organizer_auth`) selects by `sub` and, only when
    that misses, calls `account_deleted(sub)` and creates nothing. The sign-in screen explains it and offers
    "Delete sign-in account", which starts the `kc_action` again (the user signs in on the Keycloak page,
    then confirms).
  - Race: a sign-in that started before the deletion committed could pass the `account_deleted()` check
    and then insert a new user. The after-insert trigger on `users` closes this: it runs after the
    unique-index wait on `keycloak_sub`, with a fresh snapshot, and `delete_account` nulls `keycloak_sub` in
    the same transaction that inserts the tombstone, so the trigger always sees the tombstone.
  - Tombstones are kept forever: Keycloak never reuses a `sub` and the row is tiny. A still-valid access
    token of the deleted account is refused for good; the trigger means no new user can ever be created
    for that `sub`. Signing in later with the same provider account, after the Keycloak user is gone,
    creates a new Keycloak user with a new `sub` and so a normal new Organizer account (ST-06 c5). The
    privacy texts (written by the project owner) must say that the `sub` is kept forever.
  - Realm configuration (deploy item, l): in realm `myapps` enable the "Delete Account" required action and
    give users the `account` client role `delete-account` (through the default roles); add the kc_action
    return page to the `organizer` client's valid redirect URIs. Side effect, accepted: on the shared
    realm, users of every app on it can then delete their Keycloak account from the
    account console.
- `delete_user_spaces` (hard delete of solely owned spaces) is removed with the hard user delete.

### i.9 Members, former members, assignees (D5, D13)

- `tasks.assignee_id` references `users` instead of `space_members`, so leaving a space no longer clears
  it (D5). A trigger checks that a newly set assignee is a current member (422 `not_a_member`).
- `space_former_members (space_id, user_id, left_at)`: a row is added when a member leaves or is removed and
  dropped when the user joins again. `shares_space_with` also returns true for former members of my spaces,
  so their names stay readable ("(former member)"). Their emails stay visible too, through `users_select`
  (members already see each other's emails, D13; a former member's email stays visible to the space they
  left, decided 2026-12-12). RLS: select viewer; writes only by the security definer trigger (b.7). `GET /api/spaces/:id/members?former=true` lists them.
- The members list is already readable by editors and viewers (D13; `members_select`).

### i.10 Invites (D15, D16, D17; SP-10 to SP-12)

`space_invites` gains `revoked_at`, `accepted_by` (references users, on delete set null).
`revoke_invite` sets `revoked_at` (409 `invite_used` if accepted, `invite_revoked` if already revoked).
Status is derived: `revoked` (revoked_at) > `used` (accepted_at) > `expired` (expires_at ≤ now) > `pending`.

| Route | Body / query | Response | Errors |
| --- | --- | --- | --- |
| `GET /api/spaces/:id/invites` | `status=pending?`, `limit`, `cursor` | `{ items: [{ id, email, role, status, createdAt, createdBy, expiresAt, acceptedAt?, acceptedBy?, revokedAt? }], nextCursor }` newest first | 403, 404 |
| `DELETE /api/spaces/:id/invites/:inviteId` | | 200 Invite (now revoked; was 204, decided 2026-12-12) | 404, 409 `invite_used` / `invite_revoked` |
| `GET /api/invites/:token` | | `{ spaceId, spaceName, inviterName, role, expiresAt }` | see below |
| `POST /api/invites/accept` | `{ token }` | SpaceSummary | same codes |

`inspect_invite(p_token_hash)` (security definer) checks the invite first, then the user (D15). Order and
codes:

1. Malformed token (fails `InviteToken`) or no row: 404 `invite_not_found` (also invites of a purged space,
   deleted with it).
2. `revoked_at`: 410 `invite_revoked`.
3. `accepted_at`: 410 `invite_used`.
4. `expires_at ≤ now()`: 410 `invite_expired`.
5. Space trashed: 410 `space_deleted`.
6. Email differs: 403 `invite_email_mismatch` with `maskedEmail` (`s***@gmail.com`; never the full email,
   never the space name).
7. Email not verified: 403 `email_not_verified` (was 422 on accept; 403 for both routes, decided 2026-12-12).
8. Already a member: 409 `already_member` with `spaceId`, `spaceName`.

Codes 2–5 and 7 return no space name. `accept_invite` uses the same order and codes and replaces `invite_invalid`.

### i.11 Auth and client version (D16, D35)

- A token without `email`: 403 `{ "error": "missing_email" }` (D16); other `UserForbiddenError` reasons
  keep `forbidden`.
- `GET /api/client-config` (public, `config: { public: true }`, path decided 2026-12-12) →
  `{ minVersion: { ios, android }, latestVersion: { ios, android } }` from env `MIN_CLIENT_VERSION_IOS`,
  `MIN_CLIENT_VERSION_ANDROID`, `LATEST_CLIENT_VERSION_*` (CE-07). The web client detects new deployments by
  its own build hash (no API).

### i.12 New error codes

- 403 `missing_email`, `invite_email_mismatch`, `email_not_verified` (invite routes), `account_deleted`
  (sign-in or API call with the `sub` of a deleted account, a `deleted_accounts` row, i.8).
- 404 `invite_not_found`.
- 409 `archived`, `already_linked`, `already_unlinked`, `not_in_trash`, `sole_owner`; on revoke
  `invite_used`, `invite_revoked`.
- 410 `invite_revoked`, `invite_used`, `invite_expired` (existing), `space_deleted`.
- 422 `use_complete`, `folder_too_deep`, `range_too_large`, `not_a_member`, `name_mismatch` (delete a space
  forever; `personal_space` exists already).
- Removed: 410 `invite_invalid`, 422 `email_not_verified`.

All are keyed on SQLSTATE + constraint name in `apps/api/src/errors.ts` (`mapDbError`).

## j. Migration from the current schema

No production data yet, so `db/schema.sql` is rewritten in place (decided 2026-12-10; CLAUDE.md, Domain
rules); no migration file. Order inside `schema.sql`:

1. Types (`entity_type` with seven kinds, `item_home`, `project_status`, `repeat_mode`, `task_status`
   without `cancelled`), roles, `users` (tombstone columns, `idp_name`), helpers (`is_valid_position`,
   new `is_valid_rrule`).
2. `spaces`, `space_members`, `space_former_members`, `space_invites` (+ `revoked_at`, `accepted_by`).
3. `projects`, `areas`, `folders`, then `documents`, `tasks`, `events` (home columns; new task and event
   columns), `task_completions`, `project_areas`, `item_links`, `link_log`, `revisions`,
   `deleted_accounts`.
4. Versioning triggers on the seven tables; `t1_archived`, `t2_archive`, `t5_link_check`, `t4_depth`, home
   and event-time triggers.
5. Notifications (new kinds and ops, `link.*`).
6. Space and member triggers moved to `spaces`; `delete_user_spaces` removed; `delete_account`.
7. Application functions: invites, `changed_fields_since`, `restore_revision` (seven kinds),
   `archive_preview`, `archive_container`, `complete_task`, `undo_task_completion`, `folder_state`,
   `item_is_active`, `list_trash`, `delete_forever`, `empty_trash`, `delete_space_forever`, `purge_trash`,
   `resolve_items`,
   `inspect_invite`; `collab_*` with `folder_state` instead of `area_is_live` and the archived rules.
8. RLS, grants (column grants for the new tables), `pg_trgm` and its indexes.

Tests and code that must change:

- `db/tests.sql`: every section that creates nested areas or uses `area_id`; specifically "users and
  personal spaces", "creating entities as a normal user", "versions on update", "soft delete and restore",
  "personal space is single-user", "invites and roles", "integrity constraints", "invite acceptance (D3)",
  "live-update notifications" (kinds `space`, `area`, new ops), "trash, visibility, moves (E1, E3)" (folders
  instead of areas), the L2 checks (new tables, `archived_by`), "feed, maintenance" (`purge_trash`), and
  "co-editing server" (`collab_check_access` with folders and archive). New sections: links, archive dialog,
  read-only archive, routines, delete forever, account deletion, invite inspection, `spaces.space_id` in
  revisions and notifications. Read-only archive cases that must pass: unarchive of an item whose folder is
  archived moves it to Inbox; restore `{ toInbox: true }` of an archived-then-trashed item;
  `delete_forever`, `empty_trash` and `purge_trash` of a folder holding archived, separately trashed items,
  and of a folder holding an archived, separately trashed subfolder;
  a client setting `app.system_move` gains nothing.
- `packages/db/src/types.ts`: regenerated (`pnpm db:codegen`).
- `apps/api`: `src/routes/content.ts`, `src/content/store.ts` (`liveExpr`, `parentColumn`, `requireAreaIn`,
  `appendPosition`), `src/content/history.ts` (`COLUMN_FIELDS`, kinds), `src/routes/spaces.ts` (invites),
  `src/routes/me.ts`, `src/users.ts` (`idp_name`), `src/plugins/auth.ts` (`missing_email`),
  `src/errors.ts`. Tests: `content.db.test.ts`, `history.db.test.ts`, `spaces.db.test.ts`,
  `stream.db.test.ts`, `users.db.test.ts`, `users.test.ts`, `auth.test.ts`, `errors.test.ts`,
  `content/content.test.ts`, `content/history.test.ts`, `live/live.test.ts`.
- `apps/collab`: `src/collab.ts` (notification handling), `src/collab.db.test.ts` (documents need a home
  instead of an area; archived documents read-only).
- `packages/shared`: `content.ts`, `api.ts`, `live.ts`, `index.ts` (`entityKinds`) and their tests.
- Docs: `docs/database/README.md`, `CLAUDE.md` (Domain rules, Auth routes), ADR-019 onwards accepted.

## k. Answers to the open questions in the user stories

| # | Question | Answer |
| --- | --- | --- |
| 1 | PA-08: folder nesting limit? | Yes, 20 levels (trigger, 422 `folder_too_deep`); cycles refused (422 `cycle`) |
| 2 | PA-11: count of linked items used by no other active project/area? | Yes: `GET …/archive-preview` → `{ unique, shared }` (c.3) |
| 3 | DC-11: resolve many ids at once? | Yes: `POST /api/items/resolve`, up to 100 ids (i.7) |
| 4 | TK-05: due date stored as a date? | Today no (`due_at timestamptz`); becomes `due_date date` (e.1) |
| 5 | TK-06: maximum description length? | 10 000 characters, plain text (b.2) |
| 6 | TK-07: task filters and sorts? | Not today (only area, done, due range); added in i.5 |
| 7 | EV-07/TK-07: date-range queries with recurrence? | `GET /api/spaces/:id/calendar` (i.5, f.5) |
| 8 | ST-02: display name length? | 1–100, trimmed (i.8) |
| 9 | ST-03/ST-04: preferences per account? | Yes, in `users.settings` (i.8) |
| 10 | ST-06: delete the Keycloak user too? | Yes: the user deletes it on Keycloak's own "Delete account" page right after `DELETE /api/me`; no admin secret in the API (i.8) |
| 11 | ST-07: who writes the policy texts? | The project owner writes them; the app links to /privacy and /terms on organizer.zettelkast.com |
| 12 | MB-02: association files on the domain? | Deploy task; no API change (static files at the proxy) |

## l. Risks and implementation plan

Risks:

- **Size of the rewrite.** Almost every table, trigger and test changes at once. Mitigation: the steps below
  keep `pnpm db:test` and `pnpm test` green after each PR; the schema rewrite comes first and the API
  follows kind by kind.
- **Recurrence correctness.** DST, month ends and "this and following" are easy to get wrong. Mitigation:
  table-driven tests for f.5 with fixed zones (Europe/Amsterdam, America/New_York, Australia/Lord_Howe for a
  30-minute shift), pinned library versions.
- **Search speed.** Trigram `ILIKE` on `plain_text` of large documents may be slow; measure with a few
  thousand documents before release; fall back to `tsvector` with the `'simple'` configuration if needed.
  Note 2026-12-16: measured (6 000 documents, 82 MB): about 1.1 s under RLS; `tsvector` would not help
  (`@@` is not leakproof either). Resolved by `search_candidates` with early stop (ADR-026): 8–136 ms
  with 2 or 20 spaces; a 2-character query with few or no hits still reads every text (0.5–0.8 s).
- **Hidden-by-chain rules** (folder archived or trashed) must be applied in every query; a missed one shows
  hidden items. Mitigation: one `active` / `visible` expression in `apps/api/src/content/store.ts`, tests per
  list route.
- **Link fan-out.** A project with many links makes the archive dialog query heavier; indexes on both ends of
  `item_links` cover it.
- **Library choice** (`rrule`, `luxon`) adds third-party code to the API bundle; check size and maintenance.
- **Shared Keycloak realm.** Deleting an account deletes the Keycloak user of the realm `myapps`, which
  removes access to every app on it. Mitigations: the warning on the ST-06 screen
  and typing the email to confirm. Enabling self-service deletion in the realm also lets users of every app
  delete their Keycloak account from the account console (accepted).
- **Cancelled Keycloak deletion.** The user may cancel or close Keycloak's page after `DELETE /api/me`,
  leaving a Keycloak account with no Organizer data (accepted). Sign-in then answers 403 `account_deleted`,
  and the screen explains it and offers "Delete sign-in account".
- **Delete a space forever** is not undoable. Mitigations: only from Deleted spaces, owner only, the name
  typed to confirm.

Plan, one PR each, in dependency order (all done; step 12 on 2026-12-17):

1. **Schema: spaces, PARA tables, homes, links** (done) (b): `spaces` split, `projects`, `areas`, `folders`, item home
   columns, `project_areas`, `item_links`, positions, RLS, notifications for the new kinds; `db/tests.sql`
   rewritten for it; codegen. Also in this PR, to keep `pnpm test` green: `apps/api/src/routes/content.ts`
   and `apps/api/src/content/store.ts` (area routes and `areaId` removed, documents/tasks/events created in
   Inbox), their tests; the `collab_*` functions (`collab_check_access` uses `area_is_live` and
   `documents.area_id` today; it moves to `folder_state`), `apps/collab/src/collab.ts` (`area.deleted` →
   `folder.deleted`) and `apps/collab/src/collab.db.test.ts`.
2. **API: projects, areas, folders, homes, moves, Inbox, Resources** (done) (i.1), live kinds in `@organizer/shared`.
3. **API: links** (done) (i.2), `link_log`, link history and undo (g).
4. **Archive** (done) (c, i.3): columns, read-only trigger, preview and atomic archive, unarchive, collab read-only.
5. **Trash** (done) (d, i.4): sections for viewers, preview, restore to Inbox, delete forever, empty trash, purge,
   delete a space forever (`delete_space_forever`, `POST /api/spaces/:id/delete-forever`).
6. **Tasks** (done) (e, i.5 list part): `due_date`, statuses, description text, filters and sorts, assignee to users
   and former members (i.9).
7. **Routines** (done) (e): rule columns, `task_completions`, complete and undo.
8. **Events: time zones and recurrence** (done) (f): columns, rule validation, expansion, exceptions, scopes,
   calendar route.
9. **Search and batch resolve** (done) (i.6, i.7): `pg_trgm`, `resolve_items`.
10. **Invites** (done) (i.10): `revoked_at`, statuses, `GET /api/invites/:token`, distinct codes.
11. **Me and account** (done) (i.8, i.11): `idp_name`, display name, preferences, `missing_email`, client config,
    account deletion with tombstones, `deleted_accounts` and `account_deleted(sub)` (`organizer_auth`
    only), 403 `account_deleted` in `resolveUser`, the client flow with `kc_action=delete_account`.
    Deploy item: in realm `myapps` enable the "Delete Account" required action, give users the `account`
    client role `delete-account` (default roles), and add the kc_action return page redirect URI to the
    `organizer` client; the `users` after-insert trigger raising `account_deleted`.
12. **Docs** (done): `docs/database/README.md`, `CLAUDE.md`, ADR-019 to ADR-025 accepted.

Steps 6, 9, 10 and 11 depend only on step 1 and can be reordered.
