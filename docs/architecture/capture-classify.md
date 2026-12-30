# Capture first, classify later

Status: Accepted design, 2026-12-28 (decisions 1–12 below, accepted by Sergey on 2026-12-27/28). Not
implemented. The decisions are ADR-029 to ADR-034 (Accepted) in [`decisions.md`](decisions.md); the
details are ADR-035 to ADR-039 (Accepted by Sergey on 2026-12-28, with the choices made while designing:
numbering from ADR-029 and decision 57, undated unsent tasks only in the Inbox, undo of a type change keeps
the item in the Inbox, migration changes credited to "system", trashed or archived state copied from the
folder, typed Inbox items staying unsent after the migration). A separate UI decision of the same day (user-stories
decision 63): linked inbox entries show on project and area pages in a group "Inbox"; decision 64 sets the
layout (section 11). User stories: decisions 57–64 and the epic
"Capture & classify" (CC-01 to CC-08) in [`../user-stories.md`](../user-stories.md). It amends the PARA
model ([`para-model.md`](para-model.md), ADR-019, ADR-020): where they disagree, this document wins and the
older text is marked superseded there.

Every SQL block here is a **sketch, not applied**. `db/schema.sql` stays the source of truth once the
migrations of section 14 land.

## 1. The model in one page

- The user captures anything into the Inbox **without choosing a type**: a new kind `inbox` (title and
  plain text only, no attachments). "Share to Organizer" creates one (the page title as the title, the link
  in the text).
- The user **classifies** it later in the Inbox in two steps: (1) set the kind (document, task, event) and
  fill its fields; the item stays in the Inbox ("configured, not sent"); (2) an explicit **Send** moves it to
  its home: a task to Tasks, an event to the Calendar, a document to the Resources root or a chosen folder.
- The **type can change at any time** between `inbox`, `document`, `task` and `event`. The id never
  changes. The row of the old kind is kept **dormant**; switching back wakes it with its values. Changing
  the type of an item that was already sent moves it back to the Inbox.
- Any item can be **escalated** into a new project or area: the project or area is created and linked to
  the item, which keeps its kind, id, home and content.
- **Homes**: `inbox`, `resources` (folders and documents only), `tasks`, `calendar`. Tasks and events no
  longer live in Resources and have no folder.
- Folders link **documents only**. A document that must show "tasks next to notes" will embed a live list
  of tasks and events (widgets epic, later; recorded requirement, section 13).

| Decision | Summary | ADR |
| --- | --- | --- |
| 1 | Registry `entities (id, space_id, kind)`; per-kind tables share the id | ADR-029 |
| 2 | Type change with dormant rows; every read path excludes them | ADR-029 |
| 3 | New kind `inbox` (title + plain text); share to Organizer | ADR-030 |
| 4 | Homes `inbox`, `resources` (documents), `tasks`, `calendar` | ADR-030 |
| 5 | Two-step classification: configure in the Inbox, then Send | ADR-030 |
| 6 | Configured unsent dated items appear in Tasks, Agenda, Calendar, counts ("in Inbox") | ADR-030 |
| 7 | A type change of a sent item moves it back to the Inbox *(exception: sidebar drop / "Send to…" onto Tasks, Calendar or Resources, user-stories decision 74)* | ADR-030 |
| 8 | Field carry-over on the first change to a kind | ADR-031 |
| 9 | Escalation to a new project or area | ADR-032 |
| 10 | History records the kind; restoring another kind's revision changes the kind | ADR-033 |
| 11 | Folders link only documents; widgets requirement | ADR-034 |
| 12 | Production migration | ADR-034 |

## 2. Registry and dormant rows (decisions 1, 2)

### 2.1 The registry

```sql
-- sketch, not applied
create type entity_kind as enum ('inbox', 'document', 'task', 'event', 'project', 'area', 'folder');

create table entities (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  kind            entity_kind not null,
  -- shared version counter of the id across its kinds (ADR-035)
  version         int not null default 1,
  kind_changed_at timestamptz,           -- last type change (collab store cut-off, section 9)
  created_at      timestamptz not null default now(),
  unique (space_id, id)
);
```

- Spaces are not in the registry (a space is the scope, not an entity in a space). Users, links, revisions,
  `link_log` and completions are not entities.
- Every row of `projects`, `areas`, `folders`, `documents`, `tasks`, `events` and the new `inbox_entries`
  references its registry row: `foreign key (space_id, id) references entities (space_id, id) on delete
cascade`. The per-kind tables keep their own `id` primary key; for the switchable kinds the same id may
  exist in up to four tables (one live, the others dormant).
- `organizer_app` has `SELECT` on `entities` only (RLS: member of `space_id`, any role). Rows are written
  only by security definer triggers and functions:
  - `t0_entity` (before insert on each per-kind table, security definer): a new id inserts
    `entities (id, space_id, kind)`; an insert with an id that already exists is refused (42501) unless it
    comes from `change_item_kind` (section 5; marked like `restore_marks`). So a client can never attach a
    second kind to an existing id by a plain INSERT.
  - `entities.kind` of `project`, `area`, `folder` is immutable (trigger `t1_entity_kind`, 55000); a
    switchable kind can only become another switchable kind.
- Versions (Sergey, 2026-12-28; migration 0006): `entities.version` is the counter (ADR-035); the
  per-kind `version` columns stay as a copy. `bump_version` locks the registry row
  (`entity_bump_version`, security definer, refused outside a trigger), sets `entities.version + 1` and
  writes the same number to the kind row (an insert: 1 in both), so existing queries, `baseVersion`
  checks and `restore_revision` keep reading the kind row; `organizer_app` still cannot write `version`.
- A hard delete of a kind row takes its registry row along when it was the id's last kind row (trigger
  `t9_entity_gone`, security definer), so no registry row is left without a kind row (0006).
- Delete forever deletes the `entities` row; the cascade removes every kind row of that id (live and
  dormant). `revisions`, `link_log` and `item_links` of the id are removed as today (D31), now keyed only on
  the id.

This replaces the assumption "uuids are unique across tables, so `coalesce()` is a safe pair key"
(para-model b.4, `item_links_pair_idx`): an id is now unique in `entities`, not across the per-kind tables.

### 2.2 Dormant rows

Each switchable table (`inbox_entries`, `documents`, `tasks`, `events`) gets:

```sql
-- sketch, not applied
dormant boolean not null default false,
check (not dormant or (home = 'inbox' and folder_id is null and archived_at is null
                       and deleted_at is null))
```

- **Exactly one live row per entity**, and it is the row of `entities.kind`: a deferred constraint trigger
  `t9_one_live` (`deferrable initially deferred`, on each switchable table and on `entities`) checks at
  commit that the table of `entities.kind` has a row with `dormant = false` and every other table's row of
  that id has `dormant = true`. A second partial unique index is not possible across tables; the
  constraint trigger is the guarantee, the registry the truth.
- `dormant` is **maintained only by triggers** (decision 2): `change_item_kind` updates `entities.kind`;
  trigger `t2_entity_kind` on `entities` sets `dormant = true` on the old kind's row and `dormant = false`
  on the new one (inserting it if missing). `organizer_app` has no INSERT or UPDATE grant on `dormant`.
- A dormant row keeps its kind fields as they were (title, text, due date, rule, exceptions, assignee, …).
  On going dormant its place state is cleared (home `inbox`, `folder_id` null; it cannot be archived or
  trashed, since a type change of an archived or trashed item is refused, section 12). Waking it puts it
  in the Inbox (decisions 7, 10) with its kind fields back.
- A dormant row makes no revision of its own and sends no notification. Mechanism: the triggers
  `t3_bump` (`bump_version`), `t9_revision` (`write_revision`) and `t9_notify` (`notify_change`) of the
  switchable tables get `WHEN (not new.dormant)` on UPDATE, so the update that puts a row to
  sleep fires none of them; `t1_archived` needs no exception (an archived item cannot change kind).
- **The kind-change marker.** The normal triggers alone would get the new kind's write wrong: a switch back
  without `fields` changes no column of the woken row (it is already in the Inbox by CHECK), so
  `bump_version` would not bump (it bumps only when `meta_changed_fields` is non-empty) and
  `write_revision` would return early (version unchanged); `kind` is not a per-kind column, so it would
  never be in `changed_fields`; and the INSERT or UPDATE would send `<kind>.created` / `<kind>.updated`.
  So `change_item_kind` first writes a row in `kind_marks (txid, entity_id, from_kind)` (owner only, no
  grants; the `restore_marks` / `system_marks` pattern; one per id and transaction, deleted at the end of
  the function). While the id is marked, for the INSERT (first change) or the waking UPDATE of the new
  kind's row:
  - `bump_version` always bumps: the version becomes `entities.version + 1` (ADR-035) and `updated_by` = `app_user_id()`;
  - `write_revision` always writes one revision (`op` `update`, or `restore` when `restore_marks` also
    marks it, section 7), with `changed_fields` = the real changes plus `kind` (and `home` when the item
    left its home), `entity_type` = the new kind;
  - the per-kind `t9_notify` is suppressed; only the `entities` trigger (`t2_entity_kind`) sends
    `entity.kind_changed` (section 8).
  The whole type change is one statement sequence inside `change_item_kind`: mark, update `entities`
  (which puts the old row to sleep and wakes or inserts the new one with the fields), unmark.
- Version impact (ADR-035): the sleeping row keeps its last version; the woken row's version becomes
  `entities.version + 1` (the version line continues across kinds).
- Implementation note (PR 8+9, migration 0010): `kind_marks` also carries `from_home` and `vals` (the new
  kind's values, DB column names; only `kind_change_columns` are written), so `t2_entity_kind` does the
  switch from the mark alone. The inserted row's revision lists the written columns plus `kind` (and
  `home`); a woken row's the real changes plus `kind` (and `home`); `dormant` is never a changed field.
  A row that wakes or sleeps gets a new `home_changed_at` (it arrives at the top of the Inbox). The
  inserted row keeps the item's creator (the old row's `created_by`). The API reads dormant values through
  `item_dormant_values` (security definer, editors), because RLS hides them and an event's derived
  instants must be computed from the merged values.

### 2.3 The guard: every read path excludes dormant rows

The rule: **no query or function that serves a user ever returns, counts, links to or edits a dormant
row**, except `change_item_kind` (security definer, the only function that wakes one; a cross-kind
restore goes through it, section 7).

Three layers, so a missed `where` cannot leak:

1. **RLS** (the main guard). The `select`, `update` and `delete`-free policies of the four switchable tables
   get `and not dormant`. `organizer_app` never sees a dormant row, so every API query (lists, Agenda,
   Calendar, counts, `include=openTasks`, link lists, archive and trash lists, activity, history reads by
   id, the Tasks view) excludes them without code changes. `not dormant` is a plain column test
   (leakproof), so the planner applies it before other quals and uses the partial indexes below.
2. **Partial indexes.** Every list index of the four tables gets `and not dormant` (for example
   `tasks_inbox_idx … where home = 'inbox' and not dormant and deleted_at is null and archived_at is
null`); the trigram indexes of titles and `documents.plain_text` too. A query that forgets the filter
   cannot use them, which the plan tests (`apps/api/src/*-index.db.test.ts`) catch.
3. **Functions** (checked against `db/schema.sql` on 2026-12-28):
   - **Security definer, RLS bypassed: must filter explicitly**: `search_candidates`, `resolve_items`,
     `complete_task`, `undo_task_completion`, `task_require_editable`, `link_write_log`,
     `delete_forever`, `empty_trash`, `purge_trash`, `delete_space_forever`, `delete_account`,
     `collab_check_access`, `collab_load_document`, `collab_load_content_at`, `collab_store_document`,
     `collab_create_checkpoint`, `collab_lock_document_version`, `write_revision`.
   - **Invoker, RLS applies when the API calls them, but unfiltered when called inside a definer
     function** (for example `trash_remove_entry` from `purge_trash`): `restore_revision`, `entity_state`,
     `item_is_active`, `list_trash`, `archive_container`, `archive_candidates`, `trash_remove_entry`,
     `link_check`, `notify_link_change`. They filter explicitly too, so they are right in both contexts.
   Each reads the item through the registry (`join entities e on e.id = x.id and e.kind = '<kind>'`) or
   `not dormant`.
   Done in 0006 (PR 3): every function of both lists that reads an item row filters it (`not dormant`, or
   the registry join in `delete_forever`, `empty_trash`, `purge_trash`; `trash_remove_entry` deletes the
   `entities` row, so the cascade removes every kind row; `restore_revision` returns `entities.version`).
   `item_is_active` and `archive_candidates` read items only through `item_state` (filtered);
   `delete_space_forever` and `notify_link_change` read no item row. `delete_account` clears
   `unversioned_contributor_ids` on every document row, dormant ones included, on purpose.

Tests that prove it (section 16, PRs 3 and 8):

- `db/tests.sql`, per switchable table, with an entity whose task row is dormant and document row live:
  as `organizer_app` the dormant row is invisible (`select` 0 rows), an `update` changes 0 rows, an
  `insert` with that id is refused; the live row is visible.
- `db/tests.sql`: each security definer function above is called with that entity and must act on the
  live kind only (`search_candidates` finds the title of the live kind only, `resolve_items` answers the
  live type, `list_trash` lists one entry, `complete_task` on the id refuses (P0002), `collab_check_access`
  answers no access for a document that is dormant, `purge_trash` removes every kind row with the entity).
- `db/tests.sql`, a structural check: every function in `pg_proc` with `prosecdef` whose source mentions
  `documents`, `tasks`, `events` or `inbox_entries` also mentions `dormant` or `entities` (a lint that
  fails when a new definer function forgets the guard; an allow-list for the few that do not read items).
- `apps/api`: one table-driven database test (`dormant.db.test.ts`): build an entity that was a task with a
  due date today, a project link and an assignee, then became a document; assert it is absent as a task
  from every route that lists tasks or events (`/tasks`, `/agenda`, `/calendar`, `/counts`, `/inbox`,
  `/projects?include=openTasks`, `/areas?include=openTasks`, project and area link lists, `/search`,
  `/archive`, `/trash`, `/activity` target state, `/api/items/resolve`) and present once as a document
  where documents are listed. The same test after switching back (task live, document dormant).
- `db/tests.sql`, the kind-change marker: change a task to a document, then back to a task with no
  `fields`: each change adds exactly one revision (`changed_fields` contains `kind`, version + 1, the
  second one's `entity_type` = task) and exactly one notification (`entity.kind_changed`; no
  `task.updated`, `document.created`; checked with `LISTEN` in the test session or a capture of
  `pg_notify` calls); `kind_marks` is empty after commit. A cross-kind restore adds exactly one revision
  with `op = restore`, `restored_from` set and `kind` in `changed_fields`.
- `apps/collab`: a document turned into a task closes its connections; a store after the cut-off is
  refused.

## 3. Homes (decision 4)

`item_home` gets the values `tasks` and `calendar`:

| Kind | Allowed homes | `folder_id` |
| --- | --- | --- |
| `inbox` | `inbox` only | always null |
| `document` | `inbox`, `resources` | only with `resources` (null = the Resources root) |
| `task` | `inbox`, `tasks` | always null |
| `event` | `inbox`, `calendar` | always null |

- CHECKs per table (`<t>_home_check`), for example tasks `home in ('inbox', 'tasks') and folder_id is
null`. The `folder_id` column and its FK stay on tasks and events only until the migration has moved
  them (section 14); a later migration drops them.
- `home_changed_at` and the Inbox order (newest arrival first) are unchanged.
- Tasks and Calendar have no manual order (decision 20); `position` stays on tasks and events (written
  by append as today) but is not shown. Resources order (folders and documents) is unchanged.
- **Configured, not sent** = a task, event or document whose home is `inbox`. It is not a new state: it is
  the live kind plus `home = 'inbox'`.
- **Visible "in Inbox"** (decision 6, dated items only): an unsent task **with a due date** and every
  unsent event (an event always has a date) appear in the Tasks view, Agenda, Calendar and the task
  counts; the shapes already carry `home`, and the client shows an "In Inbox" marker that opens the Inbox
  at that item. An unsent task **without a due date** stays only in the Inbox: the Tasks view and
  `counts.tasks` exclude `home = 'inbox' and due_date is null` (Agenda, Calendar, `tasksOverdue` and
  `tasksToday` need a date anyway). `counts.inbox` counts every live item with `home = 'inbox'` (all four
  kinds).
- **Direct creation** (decision 5): creating in Tasks, the Calendar or a folder sets the home at once
  (`tasks`, `calendar`, `resources`): no Inbox step. The default home of a typed create without a place
  is its kind's home (ADR-037): task → `tasks`, event → `calendar`, document → the Resources root; only
  Capture (kind `inbox`) goes to the Inbox.

## 4. The `inbox` kind (decision 3)

```sql
-- sketch, not applied
create table inbox_entries (
  id          uuid primary key,          -- = entities.id
  space_id    uuid not null,
  title       text not null check (title = btrim(title) and char_length(title) <= 200),
  text        text not null default '' check (char_length(text) <= 10000),   -- ADR-038
  home        item_home not null default 'inbox' check (home = 'inbox'),
  folder_id   uuid check (folder_id is null),
  position    text not null collate "C" check (is_valid_position(position)),
  dormant     boolean not null default false,
  -- common columns (version, created_*, updated_*, deleted_*, archived_*, home_changed_at)
  foreign key (space_id, id) references entities (space_id, id) on delete cascade
);
```

- The title may be empty (like a document; shown as the first line of the text, else "Untitled"). Text is
  plain text (no blocks, no attachments, no co-editing; edited with `baseVersion` like a task).
- Routes: `POST /api/inbox-entries { spaceId, title?, text? }` → 201 (home always `inbox`; `home`,
  `folderId`, `linkTo` 400), `GET|PATCH|DELETE /api/inbox-entries/:id`, restore, archive, unarchive and
  history like the other kinds. Live updates `inbox.created|updated|deleted|restored|archived|unarchived`.
- Share to Organizer (MB-07, CC-02): the share sheet posts an inbox entry with the shared page title as
  `title` and the shared text with the URL in `text` (URL on its own line). No type choice in the sheet.

## 5. Flows and API shapes

All new routes: editors and owners (viewer 403, not visible 404, trashed 404, archived 409 `archived`),
one transaction, `withUserTx`. `:id` is any switchable item; the route reads the kind from `entities`.

### 5.1 Capture

- `POST /api/inbox-entries` (section 4). "New → Capture" (web), the mobile Add tab's first entry and the
  Inbox quick-add row create one. A quick-add row in the Inbox still accepts the typed shortcuts
  (`/doc`, `/event`, plain Enter for a capture; see CC-01).

### 5.2 Classify (step 1): set the kind

`POST /api/items/:id/kind { kind, baseVersion, today?, fields? }` → 200 `{ item, previousKind, carried,
warnings }`.

- `kind`: `inbox` | `document` | `task` | `event` (another value, or a project, area or folder id: 400).
  The same kind as now: 200, nothing changes.
- `baseVersion`: the entity version (ADR-035). Above the current one 422; below: 409 `conflict` with
  `current` and `conflictingFields: ["kind"]` when the kind changed since, else the fields changed since
  (a type change replaces the whole object, so any change since `baseVersion` conflicts; no merge).
- `fields`: optional values of the new kind to set in the same step (for example `dueDate`, `startDate`);
  they override everything (carry-over and dormant values). Validation as on POST of that kind.
- `today`: the client's date (as on task POST); used when the new kind needs a date (ADR-038).
- Effect (`change_item_kind`, security definer, called by the API with the computed values): the old kind's
  row goes dormant, the new kind's row is created (first time: carry-over into empty fields, section 6,
  overridden by `fields`) or woken (later: its dormant values, overridden by `fields`); home becomes
  `inbox` (decision 7: also when the item was sent); `entities.kind`, `entities.version + 1` (ADR-035), `kind_changed_at = now()`; one
  revision of the new kind (section 10); links are untouched.
- `warnings`: `["description_truncated"]` when text longer than 10 000 was cut (decision 8); the client
  shows it.
- Live: `entity.kind_changed { id, spaceId, kind, version }` (section 8).
- Errors: 404, 403, 409 `archived`, 409 `conflict`, 422 `invalid_request` (`baseVersion` too high), 400 (bad body), 422 `not_a_member` (an assignee in `fields`).
- Implementation note (PR 8): `fields` per kind (strict): inbox `title`, `text`; document `title`; task
  `title`, `description`, `status`, `dueDate`, `assigneeId`, `priority`; event `title`, `description`,
  `timezone`, `allDay`, `startLocal`, `endLocal`, `startDate`, `endDate`, `location` (the PATCH time
  rules). Repeat rules, an event's rule and exceptions are set afterwards with the kind's PATCH.
  A request that waited on a concurrent type change of the same item (its row went dormant while it
  waited for the lock; also PATCH, complete, archive, move and Send) answers 409 `conflict` with
  `conflictingFields: ["kind"]`. The API does not share-lock `entities` before the item row: PATCH
  locks the row and then the registry (`bump_version`), so the opposite order would deadlock; the
  locked select re-reads `entities.kind` when the row it saw is gone.

Editing the fields of a configured item uses the existing `PATCH /api/<kind>/:id`.

### 5.3 Send (step 2)

`POST /api/items/:id/send { baseVersion, folderId?, position? }` → 200 the item.

- Only from `home = 'inbox'`, else 409 `not_in_inbox`. Kind `inbox`: 422 `not_classified`.
- task → `tasks`, event → `calendar`, document → `resources` (`folderId` absent or null: the Resources
  root; a folder: 404 not visible, 422 `cross_space`, 409 `parent_trashed` / `archived`). `folderId` for a
  task or event 400.
- `baseVersion` stale: 409 `conflict` only if the kind changed since (`conflictingFields: ["kind"]`); other
  field changes do not block a Send (a move, like `…/move`).
- A revision (`changedFields: ["home", "folderId"]`), `<kind>.updated`.
- Batch: `POST /api/items/send-batch { items: [{ id, baseVersion, folderId? }] }` (≤ 100), per-entry
  results in savepoints like `links/batch` (Inbox multi-select, CC-04).

`POST /api/<kind>/:id/move` stays for moves inside a home and back to the Inbox (`home: "inbox"`);
`home: "resources"` for a task or event 400; `home: "tasks"` / `"calendar"` only for its own kind.

### 5.4 Change the type of a sent item (decision 7)

The same `POST /api/items/:id/kind`. The item lands in the Inbox as configured-but-unsent; the client
shows "Moved to Inbox" with "Undo". Undo changes the type back (lossless: the old row is dormant, not
deleted); the item stays in the Inbox and is sent again with Send. Returning it to its previous home is
not designed (the folder may be gone or archived meanwhile). A document leaving Resources keeps its folder links hidden (ADR-036).

**Exception (2026-12-29, user-stories decision 74, epic Send to in `docs/user-stories.md`):** dragging an
item onto Tasks, Calendar or Resources in the web sidebar, or choosing them in "Send to…", is an explicit
exception to decision 7 — it changes the type and files the item straight to that target (Resources: the
root), and Undo restores both the kind and the place. Changing the type anywhere else still returns the
item to the Inbox.

### 5.5 Escalate (decision 9)

`POST /api/items/:id/escalate { to: "project" | "area", title, description?, deadline?, areaIds?,
baseVersion }` → 201 `{ project | area, link, item }`.

- An `inbox` entry first becomes a document (the type change of 5.2 with its carry-over, in the same
  transaction; `baseVersion` required then). Other kinds keep their kind; `baseVersion` is ignored.
- Creates the project (Active, appended) or area (appended) like `POST /api/projects|areas`, then the link
  `item_links (project_id | area_id, item_id)` appended (`link_log` row, `link.created`).
- The item keeps its id, kind, home and content. A project or area is never turned back into an item;
  deleting one is the normal delete (the item and its link stay; the link is hidden with the project).
- Defaults in the dialog: title = the item's title, description empty.
- Implementation note (PR 11): `apps/api/src/routes/items.ts`, shapes `EscalateBody`, `EscalateResult`
  in `@organizer/shared` `links.ts`. Strict body; `deadline` and `areaIds` only with `to: "project"` (else
  400); title and description rules of `POST /api/projects|areas`. In one `withUserTx`: the item is locked
  first (not visible or trashed 404, a viewer 403, archived itself or under an archived folder 409
  `archived`); an inbox entry then needs `baseVersion` (missing 400) and goes through `changeKind` with
  `kind: "document"` and no `fields` (too high 422, stale 409 `conflict` like 5.2); then
  `createProject` / `createArea` (the code of `POST /api/projects|areas`, `routes/para.ts`) and `addLink`
  (`content/links.ts`: appended, `link_log`, `link.created`). Any error rolls the whole transaction back
  (no type change, no project or area, no link). The answer's `item` is in its (new) kind's shape, `link`
  the `Link` of `POST /api/links`. No schema change.

## 6. Field carry-over (decision 8)

Applies only the **first** time an id becomes a kind (no row of that kind yet), and only into empty
fields. On later changes the dormant row's values are used instead. In both cases the request's `fields`
override them.

| From \ to | `inbox` | `document` | `task` | `event` |
| --- | --- | --- | --- | --- |
| title | title | title | title | title |
| `inbox.text` | — | blocks, one paragraph per line | `description` (cut at 10 000) | `description` (cut at 10 000) |
| `documents.plain_text` | `text` (cut at 10 000, ADR-038) | — | `description` (cut at 10 000) | `description` (cut at 10 000) |
| task / event `description` | `text` | blocks, one paragraph per line | `description` | `description` |
| task `due_date` | — | — | — | all-day event on that date |
| event start date | — | — | `due_date` = the start's local date (all-day: `start_date`) | — |

- Not carried: times, repeat rules (`repeat_*`, `rrule`), exceptions, assignee, status, location.
- An event created without a date source becomes an all-day event on the client's `today` (ADR-038 b); while unsent it shows in the Calendar and Agenda marked "in Inbox". A task without a date source stays undated (and, while unsent, only in the Inbox, section 3). An empty title becomes the first line of the text (≤ 200), else "Untitled" (ADR-038 a).
- Blocks: the API builds BlockNote paragraph blocks (`@organizer/editor`), stores `content` and
  `plain_text` and leaves `ydoc` null; collab seeds the Yjs document from `content` on the first load
  (PR 9 verifies this path exists; else it adds it).
- Truncation is at 10 000 code points on a line boundary when possible; the answer's `warnings` lists it.
- Implementation note (PR 8): carry-over lives in `apps/api/src/content/carry-over.ts`; the blocks come from
  `textToBlocks` in `@organizer/shared` (dependency-free; the API bundle cannot take the editor runtime),
  read back by `@organizer/editor` in the collab seed test. A document's empty title takes the first line
  of the text or stays empty (documents allow it); the "Untitled" default is for tasks and events. An
  all-day event made by the carry-over is stored with the zone `UTC`; a timed event needs a real zone
  (its dormant event row's or `fields.timezone`, else 400). `carried` lists the new kind's API
  fields that got a value (`title`, `text` / `content` / `description`, `dueDate`, `startDate` +
  `endDate`), without those the request's `fields` set.

## 7. History and restore (decision 10)

- `revisions.entity_type` already records the kind of every snapshot; `inbox` is added to `entity_type`.
- One version line per id across kinds (`entities.version`, ADR-035): `unique (entity_id, version)` stays
  valid. `GET /api/<kind>/:id/revisions` (and the new alias `GET /api/items/:id/revisions`) lists every
  revision of the id, each with `entityKind`; the type change's revision has `changedFields: ["kind",
…]`.
- `POST …/revisions/:version/restore` of a snapshot of another kind is a type change. `restore_revision`
  is invoker, and `organizer_app` cannot see or wake a dormant row, so the API calls
  `change_item_kind(id, kind, base_version, p_restore_version)` (security definer, editor or owner
  checked inside). With a restore version it writes `kind_marks` and also `restore_marks` for that id
  (through `mark_restore`, whose call-stack check is extended in PR 10 to accept `change_item_kind` called
  as a top-level statement, as it accepts `restore_revision` today), then wakes the snapshot's kind with the
  snapshot's fields in one UPDATE, puts the current kind to sleep and moves the item to the Inbox. Result:
  **one** revision, `op = restore`, `restored_from` = the version, `changed_fields` = the restored fields
  plus `kind` and `home`; one `entity.kind_changed`; the answer adds `movedToInbox: true`. `restore_revision`
  itself is not called for a cross-kind restore (nothing would be left for it to do). A snapshot of the same kind
  restores as today. A document's text is restored through collab as today (ADR-018).
- `GET …/revisions/:version` returns the snapshot in its kind's API shape plus `entityKind`.
- Implementation note (PR 8): `change_item_kind(…, p_restore_version)` takes the values from the snapshot of
  that version itself and writes the `restore_marks` row directly (security definer), so a caller cannot
  restore other values; `mark_restore` is unchanged. The route is the current kind's
  `POST /api/<kind>/:id/revisions/:version/restore`; the answer is the snapshot's kind's shape with
  `movedToInbox: true`.
- Implementation note (PR 10): `GET /api/documents|tasks|events|inbox-entries/:id/revisions` (the path kind
  must be the item's live kind, else 404) and the alias `GET /api/items/:id/revisions` (kind from
  `entities`; a project, area or folder id 400) list every revision of the id, newest first, with
  `entityKind` (the revision's `entity_type`) and `changedFields` in that kind's API names; project, area
  and folder revisions carry their own kind. `GET …/revisions/:version` (and
  `GET /api/items/:id/revisions/:version`) maps the snapshot with its own kind's mapper (Zod
  `ItemRevision`, a union keyed by `entityKind`), also for a kind the item no longer has. The
  `revisions_select` policy (members) already shows the revisions of a dormant kind: no migration. The
  "`mark_restore` extended" of section 16 item 10 was not needed: `change_item_kind` writes the
  `restore_marks` row itself (PR 8).

## 8. Live updates

- New message `{ type: "entity.kind_changed", id, spaceId, kind, version }` (`StreamMessage` in
  `@organizer/shared` `live.ts`), sent from the `entities` trigger `t2_entity_kind`; the per-kind
  `t9_notify` is suppressed by the kind-change marker (section 2.2). No other message for the type change (no `<old>.deleted` / `<new>.created`, which would make clients drop links and URLs).
- New kind prefix `inbox` for inbox entries (`inbox.created`, …).
- Client: on `entity.kind_changed`, refetch the visible lists; an open panel or page of that id re-resolves
  its kind and switches view in place (same URL, section 11).
- Collab listens to `entity.kind_changed` (section 9).

## 9. Collab

- A document that becomes another kind is an access loss for its connections: on `entity.kind_changed`
  for a loaded document collab first stores pending edits, then closes its connections (the access-loss
  close; the client shows the item in its new kind).
- `collab_store_document` refuses a dormant document unless `p_edited_at <= entities.kind_changed_at`
  (the archive cut-off pattern, same clock assumption): no edit made before the change is lost.
  `collab_create_checkpoint` writes nothing for a dormant document; its contributors are kept in
  `unversioned_contributor_ids` for the next checkpoint after it wakes.
- `collab_check_access` and `collab_load_document` answer no access / P0002 for a dormant document.
- Implementation note (PR 9): `collab_lock_document_version` answers a dormant document's version (its
  checkpoint then writes nothing); the dormant store sends no `document.content`. The cut-off is the
  time the document went dormant (the first revision of another kind after its last document
  revision), not the latest `kind_changed_at`, so document → task → event keeps the first cut-off.
  `collab_load_document` returns `content` only while `ydoc` is null; collab seeds the Yjs state from it
  and writes it with `collab_seed_document` (`ydoc` only while still null; no version, revision,
  notification or unversioned flag; archived documents too), so opening a converted document (a viewer
  too) creates no version and a later load never seeds again with other Yjs client ids.

## 10. Revisions, versions, activity

- A type change writes **one** revision through the kind-change marker (section 2.2), also when no
  field changed: `entity_type` = the new kind, `snapshot` = the new kind's row, `changed_fields` = the real
  changes plus `kind` and `home` (if it moved), version + 1. A cross-kind restore is the same revision
  with `op = restore` (section 7). The old kind's last snapshot is its previous
  revision, so history shows both kinds.
- Activity feed (ADR-039, built after `feat/activity`, ADR-028, merges): a type change is an entry of kind
  `kind_changed` with `details: { from, to, restoredFrom? }` (from the type change's revision: `kind` in
  `changed_fields`, `entity_type` = `to`, the previous revision's = `from`), not an `edited` entry.
  `undo: { kind: "kind_change", itemId, toKind, baseVersion }` (editors and owners, live item), carried out
  by `POST /api/items/:id/kind { kind: toKind, baseVersion }`: it only changes the kind back (no `fields`,
  dormant values win) and the item stays in the Inbox. Undo is offered only for the item's **latest** type
  change and only while the item's current version is the version that change produced; an older type
  change has `undo: null`, `undoBlockedByLater: true`; one followed by any other change `undo: null`. The
  route re-checks the version: stale `baseVersion` 409 `conflict`. The same rule as routine completions.
- Implementation note (PR 8): until PR 14 a type change is an `edited` entry (`changedFields` with `kind`).
  Entry targets of items are named by the item's live kind (a task entry of an id that is now a document
  reads as the document), and an untitled inbox entry's target has `firstLine`.

## 11. Ids, links, URLs, search

- **Links**: `item_links` gets one target column `item_id` (composite FK to `entities (space_id, id)`,
  on delete cascade) instead of `document_id`, `task_id`, `event_id`; the pair index becomes
  `unique (coalesce(project_id, area_id, folder_id), item_id)`, the target index `item_links_item_idx
(item_id)` (plain column, usable under RLS). Links survive a type change unchanged (decision 1).
  `link_log.target_type` records the kind at the time of the change. `t5_link_check`: a folder owner
  needs a live `document` with `home = 'resources'` not directly in that folder (`link_folder_target`);
  project and area owners accept any switchable kind (ADR-036). List queries join the target's
  live kind through RLS (dormant rows invisible), so a link to an id whose live kind is not shown by that
  list is hidden, never wrong.
- **Linked inbox entries on project and area pages** (a UI decision of its own, user-stories decision 63,
  2026-12-28; not part of ADR-036): they are shown in their own group "Inbox", each row marked "In Inbox"
  like unsent tasks and events (decision 6), and the marker opens the Inbox at the item. Layout (decision
  64): on a project page the type filter is All / Inbox / Tasks / Documents / Events, "Inbox" showing only
  neutral inbox entries; on an area page a compact "Inbox · N" strip above the columns (web) / tabs
  (mobile), shown only when N > 0 and expandable into a list. Configured but unsent tasks, documents and
  events show under their own type, marked "In Inbox".
- **URLs**: `/s/:spaceId/items/:id` resolves the kind (`POST /api/items/resolve`) and renders it; existing
  kind URLs (`/tasks/:id`, `/documents/:id`, …) keep working and redirect when the kind differs. In-document
  links (`[[…]]`) store the id only, so they survive.
- **Search**: `search_candidates` gains `inbox_entries.title` (title pass) and `inbox_entries.text` (text
  pass, after documents), with trigram indexes `where not dormant and deleted_at is null`; every pass
  filters `not dormant`. `SearchItem.type` adds `inbox`, `home` adds `tasks` and `calendar`.
- **Resolve**: `POST /api/items/resolve` returns the live kind as `type`.

## 12. Archive and trash

- Archive, unarchive, trash, restore and delete forever act on the **live row** (the item as the user
  sees it). Dormant rows have no state of their own (CHECK, section 2.2).
- A type change, Send or escalation of an archived item: 409 `archived`; of a trashed item: 404. So a
  dormant row is never archived or trashed, and the live row's state cannot be "lost" by a switch.
- Delete forever, empty trash, the 30-day purge and space deletion remove the `entities` row; the cascade
  deletes every kind row, `item_links`; `revisions` and `link_log` are deleted by id as today.
- Archive and trash lists show the live kind only (RLS). "Archive them too" / "Move them to Inbox" of a
  project or area archive (ADR-021) act on live rows; "Keep" no longer reads "Keep them in Resources" but
  "Keep them where they are".
- A folder delete forever no longer meets tasks or events in the folder (none after the migration);
  documents keep today's rules.

## 13. Permissions

- Owners and editors capture, classify, send, change the type and escalate; viewers read (403 on every
  route of section 5; the web hides the actions). Enforced by RLS and the role checks inside
  `change_item_kind` (the `editor` / `owner` test of the space, as the existing definer functions do).
- `entities`: SELECT for members (RLS by `space_id`), no INSERT, UPDATE or DELETE for `organizer_app`.
- Widgets requirement (decision 11, for the future widgets epic): a document must be able to embed a live
  list of tasks and events (filtered by project, area, assignee or date); this replaces folder links to
  tasks and events as the way to keep "tasks next to notes".

## 14. Migration (decision 12)

Data is small; every schema step is plain SQL with tests. Constraint (ADR-034): a new enum value is added
in an earlier migration file than its first use, because each migration runs in its own transaction and
PostgreSQL cannot use an enum value in the transaction that added it. The migrations follow the PRs of
section 16 (each file takes the next free number when its PR is written):

- **PR 2**: `alter type item_home add value 'tasks'`, `… 'calendar'`; `alter type entity_type add value
'inbox'`; `alter type revision_source` is unchanged (`system` exists); create `entity_kind`.
- **PR 3**: create `entities`; insert one row per row of the six content tables (kind from the table);
  composite FKs; `dormant` (all false); policies, partial indexes, triggers `t0_entity`, `t1_entity_kind`,
  `t2_entity_kind`, `t9_one_live`; the `WHEN` clauses of section 2.2; `entities.version` = the row's version and `bump_version` moves to the registry counter.
- **PR 4**: `item_links.item_id`. First rewrite every function that derives the target from
  `document_id` / `task_id` / `event_id`: `link_write_log` (the `link_log` target), `link_check`,
  `notify_link_change`, `archive_candidates` (and the API link helpers). Then add `item_id`, fill it with
  `coalesce(document_id, task_id, event_id)`, create `item_links_item_idx` and the new pair index, drop the
  three target columns and `item_links_document_idx`, `…_task_idx`, `…_event_idx`. The folder-link
  deletes of PR 5 run after this, so `t9_log` already writes the target from `item_id`.
- **PR 5** (data migration, ships with PR 6). The migration runner connects as `organizer_owner`, the
  owner of `documents`, so `is_system_move()` (which checks `current_user` against the owner of
  `documents`) honours `app.system_move` for the session (`trash_remove_entry` sets it the same way inside
  `delete_forever`); the migration sets it with `set_config('app.system_move', 'on', true)`.
  1. **A trusted system-revision path.** New table `system_marks (txid, entity_type, entity_id)` (owner
     only, no grants; the `restore_marks` pattern) and a function `mark_system_change` that only the table
     owner can run. For a marked row: `bump_version` bumps the version but keeps `updated_by` as it was
     (`updated_by := old.updated_by`, not `app_user_id()`);
     `write_revision` writes `source = 'system'`, `author_ids = '{}'`, `contributor_ids = '{}'`,
     `created_by = null`; `trash_set_deleted_by` and `archive_set_archived_by` keep a supplied
     `deleted_by` / `archived_by` instead of setting `app_user_id()` (null here). So the move is never
     blamed on the last editor.
  2. Delete every `item_links` row whose owner is a folder and whose target is a task or event: `t9_log`
     writes one `link_log` row `unlinked` each with `created_by` null (the column is nullable,
     `references users on delete set null`). Undo of those entries is refused by the link check (a folder
     links documents only: 422 `invalid_request`).
  3. Tasks in Resources, **one UPDATE per row** (so one revision each): `home = 'tasks'`, `folder_id =
     null`, and for a task hidden by a trashed folder chain also `deleted_at` / `deleted_by` copied from
     the topmost trashed folder (the item stays in the trash with the same purge date and the same
     deleter); for one hidden by an archived chain `archived_at` / `archived_by` from the topmost archived
     folder. Chosen over "accept null" so Trash and Archive keep showing who removed it. Events the same
     with `home = 'calendar'`. Each row is marked with `mark_system_change` before its UPDATE.
  4. Typed items in the Inbox stay (configured but unsent). Documents are unchanged.
  5. CHECKs per table (section 3) and the `t5_link_check` folder rule (documents only).
- **PR 7**: `inbox_entries` (uses `entity_type` `inbox` and `entity_kind` from PR 2).
- **PR 8**: `change_item_kind`; **PR 9**: the collab functions; later a migration drops `folder_id` from
  tasks and events.
- Tests: `db/tests.sql` runs on the fully migrated schema, so it cannot see the old shape; PR 5 adds
  `packages/db` migration tests (`DB_TEST_ADMIN_URL`) that apply the migrations up to the previous one,
  insert fixtures (tasks and events in the root, in a folder, under a trashed folder, under an archived
  folder, in the Inbox; folder links and project links to them; each fixture last edited by user A), apply
  PR 5's file and assert: homes, `folder_id` null; trash and archive state kept with `deleted_by` /
  `archived_by` = the folder's; project and area links kept; folder links gone with one `link_log` row
  each (`op` `unlinked`, `created_by` null); exactly one new revision per moved row with `source =
  'system'`, `author_ids = '{}'`, `created_by` null, `changed_fields` containing `home`; `updated_by`
  still user A; `system_marks` empty after commit; `entities` complete; the constraint trigger satisfied.
  Then `pnpm db:test` and `pnpm db:check-snapshot`.

## 15. Risks

- **A read path forgets the guard** and shows a dormant row (a ghost task in Agenda). Mitigation: RLS as
  the main guard, partial indexes, the definer-function lint and the table-driven API test (section 2.3).
- **Size of the change to `item_links`** (every link query and the 0003 plan tests). Mitigation: its own
  PR with the plan tests rewritten first.
- **Collab edits racing a type change**. Mitigation: the cut-off store (section 9), as for archive.
- **Version semantics** across kinds (ADR-035): a client holding a task at version 4 must get a conflict
  after the id became a document at version 5. Covered by the shared counter; `bump_version` must read and
  lock the registry row, a test covers concurrent writes.
- **Undo of a type change in Activity** (ADR-039) offered on a stale entry: the latest-only and
  unchanged-since rules plus the route's version check.
- **Trash and archive state of hidden tasks** during the migration (section 14, PR 5 step 3): a missed case would show
  trashed tasks in Tasks. Covered by the migration tests.
- **Enum value in the same transaction** (PostgreSQL): handled by adding the values in PR 2, before their first use.
- **Client complexity**: one URL showing four kinds; a panel must switch in place. Covered by web tests
  per kind switch.
- **Users expect tasks in folders** (the old model). Mitigation: the widgets requirement (section 13);
  until then project and area links remain the way to group tasks with documents.

## 16. Implementation plan (ordered small PRs)

Each PR: `pnpm lint`, `pnpm typecheck`, `pnpm test`, and for SQL `pnpm db:test`, `pnpm db:check-snapshot`,
`pnpm db:codegen` committed. Migration numbers: the next free numbers at the time.

1. **Docs** (this PR): this document, ADR-029–039, stories. Done when: reviewed and committed.
2. **Enum values** (migration). Scope: new enum values only. Risk: none (unused values). Done when:
   `db:test`, `db:check-snapshot` green; codegen updated.
3. **Registry and dormant guard** (migration: `entities`, FKs, `dormant`, policies, indexes,
   triggers, the shared version (ADR-035); no kind change yet, every row live). Scope: schema, `tests.sql` guard tests,
   the definer-function lint. Risk: RLS plan regressions; the plan tests must stay green. Done when: all
   existing tests pass unchanged and the new guard tests pass.
4. **`item_links.item_id`** (migration). Scope: schema; first `link_write_log`, `link_check`,
   `notify_link_change`, `archive_candidates` rewritten to read `item_id`; link helpers in `apps/api/src/content/links.ts`,
   `link-index.db.test.ts` rewritten. Risk: every link list. Done when: link and list tests green, plans
   use `item_links_item_idx`.
5. **Homes and production data migration** (migration; ships together with PR 6). Scope: tasks/events out
   of Resources, folder links removed, the system-revision path (`system_marks`), CHECKs, `t5_link_check`
   folder rule, migration tests in `packages/db`. Risk: hidden trash/archive state and attribution
   (section 14, PR 5 steps 1 and 3). Done when: migration tests and `db:test` green.
6. **API homes**. Scope: create/move/list rules (tasks → `tasks`, events → `calendar`, `linkTo` creates in
   the kind's home), Resources lists documents only, Inbox and counts, shapes `home` values, search `home`.
   Risk: web screens reading `home: "resources"` for tasks. Done when: api tests green, web typecheck green.
7. **Inbox entries**. Scope: table (migration), routes, Inbox list, search passes, resolve, trash, archive,
   history. Done when: api tests per route green.
8. **Type change and Send**. Scope: `change_item_kind`, `POST /api/items/:id/kind`, `…/send`,
   `send-batch`, `kind_marks` and the trigger changes of section 2.2 (with the `db/tests.sql` case of 2.3), carry-over (`@organizer/shared` or `apps/api/src/content/carry-over.ts`, unit tests per
   table row), `entity.kind_changed`, `dormant.db.test.ts`. Risk: guard leaks. Done when: the dormant
   table-driven test and conflict tests pass.
9. **Collab**. Scope: dormant access, cut-off store, close on `entity.kind_changed`, seeding `ydoc` from
   `content`. Done when: collab tests for the race and the seed pass.
10. **History across kinds**. Scope: revision lists with `entityKind`, restore of another kind through `change_item_kind` with `mark_restore` extended (one revision, `op = restore`). Done when:
    restore tests (same kind, other kind, document metadata) pass.
11. **Escalate**. Scope: `POST /api/items/:id/escalate`. Done when: tests for each kind and the inbox →
    document path pass.
12. **Web: capture and Inbox classify/Send** (CC-01, CC-03, CC-04). Done when: component tests and
    Storybook stories for the Inbox states.
13. **Web: type change, "In Inbox" markers, escalate, history kinds** (CC-05–CC-08). Done when: tests per
    kind switch, markers in Tasks, Agenda, Calendar.
14. **Activity: type changes** (after `feat/activity`, ADR-028, merges; ADR-039). Scope: the `kind_changed`
    source in the feed query, `details`, the undo shape and `undoBlockedByLater` in `@organizer/shared`
    `activity.ts`, the web entry "Type changed" with Undo. Risk: an undo offered for a stale entry. Done
    when: tests for latest-only, unchanged-since, the 409 on a stale `baseVersion`, and undo keeping the
    item in the Inbox pass.
15. **Mobile (later)**: capture, Share to Organizer as an inbox entry (CC-02, MB-07), classify, Send.
