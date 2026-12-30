# PARA, Links, History, Archive, Inbox, Search, Lists, and Trash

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
