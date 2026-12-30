# Content, Occurrences, Items, Calendar, Agenda, Activity, Tasks, and Routines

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
