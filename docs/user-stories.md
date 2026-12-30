# Organizer — User Stories (v1)

Status: work in progress. Epics done: Onboarding & sign-in, Navigation & app shell, Spaces & sharing, PARA structure, Documents & co-editing, Tasks (incl. routines), Events, Trash, Version history, Live updates & conflicts, Connection & errors, Mobile specifics, Settings & account. All epics written.
Sections: decisions · epics and stories · v1 scope summary · backend changes · screen list · resolved and open questions.
**Note:** the PARA model (decision 21) replaces the generic "areas" model.
**Note (2026-12-28):** "Capture first, classify later" (decisions 57–62, epic "Capture & classify") changes the Inbox, the homes and folder links; superseded criteria are marked in place and kept.

## Decisions made while writing stories

1. Mobile has full feature parity with web in v1 (members/roles, invites, trash, version history included).
2. Navigation: one active space at a time with a space switcher; after sign-in open the last used space, else the personal space.
3. Inside a space: PARA sections (decision 21) plus two space-wide views, "Tasks" (all tasks with filters) and "Calendar" (all events; month/week/day) (+ Agenda, decision 43).
4. Task statuses: fixed set To do / In progress / Done; Done tasks are struck through and can be hidden by a filter.
5. Assignee removed from the space stays on the task, marked "(former member)"; cannot be assigned to new tasks; any editor can reassign.
6. **Backend change:** recurring events are Must in v1. Edit scopes "Only this event / This and following / All events". Rules: daily, weekly (chosen weekdays), monthly, yearly, interval "every N", end "never / on date / after N times".
7. **Backend change:** events have a `timezone` (default: device time zone); viewers see times in their own zone, with the original zone shown when different; all-day events are plain dates.
8. Notifications: in-app only in v1 (overdue/today highlighting, quick filters Overdue / Today / Assigned to me). Push is Could.
9. **Backend change:** global search across all the user's spaces (titles + document text), excludes trash, Cmd/Ctrl+K on web.
10. **Backend change:** Settings & account: read-only email/avatar from IdP, editable display name inside Organizer, theme (light/dark/system), sign out, delete account (blocked while the user is the last owner of any space).
11. Space switcher order: personal space first, then alphabetical.
12. Sign-in with email/password or other providers is Could; first-run tour is Won't.
13. Editors and viewers can see the member list (names, emails, roles), read only.
14. Title limits follow the backend: 200 characters (trimmed). Spaces, areas, tasks and events need a non-empty title; a document title may be empty and is shown as "Untitled".
15. **Backend change:** `GET /api/invites/:token` returns invite details (space name, inviter, role, expiry) for the invite screen, with distinct error codes: expired, used, revoked/not found, email mismatch, email not verified, already member, space deleted. Space name and invited email only for the matching user. The invite itself is checked before email verification.
16. **Backend change:** a token without email gets `403 missing_email` instead of generic `forbidden`.
17. **Backend change:** revoking an invite sets `revoked_at` instead of deleting the row; the owner's invites route returns all invites with status (Pending / Expired / Used / Revoked). Today it returns pending invites only and revoke deletes the row.
18. *(Superseded by 26.)* ~~Manual order of all content inside an area (types mixed); fractional `position` for areas, documents and events, like tasks.~~
19. Documents: no image/file upload in v1 (images by external URL only); links to other items inside documents are Must.
20. Task due date is a date only (no time); overdue from the next day in the viewer's time zone. The "Tasks" view has its own sorting; manual order exists only in folders, the Resources root, projects and areas (decision 26).

21. **PARA data model (decided 2026-12-12) — changes the implemented backend (generic nested areas are replaced):**
    - Space sections: **Inbox** (system), **Projects**, **Areas**, **Resources**, **Archive** (system), **Trash** (system). Archive and Trash mirror the sections (Inbox, Projects, Areas, Resources).
    - **Every item (task, document, event) has exactly one home:** Inbox, the Resources root, or a Folder in Resources.
      *Superseded 2026-12-28 (decision 58, ADR-030):* homes are now Inbox, Resources (folders and documents only), Tasks and Calendar; tasks and events never live in Resources.
    - **Folders** exist only in Resources and can nest; a folder holds items and links to other items in Resources.
      *Superseded 2026-12-28 (decision 61, ADR-034):* a folder holds documents and links to documents only.
    - **Projects** and **Areas** hold no items of their own, only **links**. A project links to areas and to items; an area links to projects and to items. Links are **many-to-many**; removing a link never deletes the item.
    - **Project fields:** title, description, optional deadline (date only, independent of linked tasks/events), status Active / Completed. Completing and archiving are separate actions; archiving is manual. An Active project past its deadline shows "Overdue"; a Completed one does not.
    - **Area fields:** title, description; no deadline.
    - **Routines** are tasks with a repeat rule (same rule options as recurring events). One current task; on Done the completion is logged and the task gets its next due date and returns to To do. Setting "Next due date": By schedule (default) / From completion date / Ask me (date picker on Done, suggestion = scheduled date, closing it = schedule). The next due date can always be edited manually. Completion history is shown on the task. (Recurring tasks move from Could to Must.)
22. **Backend change — Archive:** any project, area, folder, task, document or event can be archived (`archived_at`), with no expiry. Archived items are hidden from Projects, Areas, Resources, Tasks and Calendar, read only until "Unarchive", and found in search with an "Archived" label. Editors and owners archive/unarchive. Archiving a project or area keeps its links and asks what to do with linked items no other active project/area links to: "Keep them in Resources" / "Archive them too" / "Move them to Inbox"; items still linked elsewhere are left alone (the dialog shows how many).
    *Amended 2026-12-28 (decision 58):* the first option reads "Keep them where they are" (tasks and events no longer live in Resources).
23. **Backend change — Inbox:** each space has a system Inbox (can't be renamed or deleted, first in the sidebar, shows a count). Everything created without a chosen place goes to Inbox. The Inbox view offers per-item actions: Move to…, Link to project/area, Archive, Delete, and Done for tasks. Items stay in Inbox until processed.
    *Superseded 2026-12-28 (decisions 57–59, ADR-030):* the Inbox holds unsorted captures (kind Inbox entry) and configured but unsent items; processing is classify, then Send; "Move to…" a folder applies to documents only.
24. The "Areas" epic was replaced by "PARA structure" (PA-01–PA-13); NV-01, NV-03, NV-06, TK-01, ON-03 were updated for the PARA model.
25. Items created inside a project or area are stored in the Resources root and linked to it at once; the home can be changed to a folder when creating.
    *Superseded 2026-12-28 (decision 58, ADR-030, ADR-037):* a task created there goes to Tasks, an event to the Calendar, a document to the Resources root (or a chosen folder), each linked at once.
26. Ordering (replaces decision 18): manual drag-and-drop order in each folder and the Resources root (items and subfolders), in each project and area (order of its links, per project/area — **backend: position on the link**), and for the Projects and Areas lists. Inbox is sorted by arrival, newest first.
27. Trash with links (assumption, not asked): deleting a project or area never deletes linked items; deleting an item hides it from every project/area that links to it, and restoring it brings the links back.
28. Calendar shows events, tasks with a due date (checkbox, can be completed in place) and project deadlines (flag); each type can be hidden by a filter. No backend change beyond date-range queries.
29. Settings get a "First day of week" option (stories in Settings & account).
30. **Backend change:** manual "Delete forever" and "Empty trash", owner only (and the user of a personal space); automatic purge after 30 days stays.
31. Deleting an item forever also deletes its version history.
32. Restoring an old version of a project or area restores its fields only; links are not changed. Link changes are listed in history and can be undone one by one.
33. When a field I am editing is changed by someone else, I am warned at once under the field ("<name> just changed this field"); the conflict dialog appears if I still save.
34. Offline field edits (tasks, events, projects, areas, folders) stay on screen as "Not saved yet" and are sent on reconnect with the normal conflict check; nothing is stored on the device; create/delete are not queued.
35. **Backend change (small):** the API reports the minimum supported client version (CE-07).
36. "Share to Organizer" (share sheet → Inbox) is Should for mobile v1 (MB-07).
    *Amended 2026-12-28 (decision 57):* the share creates an Inbox entry (no type choice).
37. **Backend change:** deleting an account keeps content in shared spaces; author/assignee shows "Deleted user"; name, email and avatar are removed; the personal space goes to trash.
38. **Backend change (decided 2026-12-12):** deleting an account also deletes the Keycloak user (realm `myapps`, shared with other apps): right after the Organizer data is deleted, the user confirms on Keycloak's own "Delete account" page; the delete screen warns about it (ST-06).
39. **Backend change (decided 2026-12-12):** owners can delete a space forever from Deleted spaces, confirmed by typing its name (TR-04); the 30-day purge stays.
40. Link history (decided 2026-12-12): link changes are recorded in `link_log`, not in the project/area version; an exception to ADR-003 (decision 32 unchanged).
41. (decided 2026-12-22) Mobile navigation (replaces the bottom tabs Spaces / Tasks / Calendar / Search / Settings of NV-08): a floating pill tab bar above the content, icons only with accessible labels: Home, Calendar, Add (+), Search, Profile (avatar); the active tab has a tinted pill. Home has a horizontally scrolling chip menu Inbox, Agenda, Projects, Areas, Resources, Tasks, with the space switcher at the top. Add opens the quick create menu (NV-06); Profile opens Profile & settings. No floating "+" buttons on screens. Task details, the repeat editor and the document editor hide the tab bar.
42. (decided 2026-12-22) Web navigation: sidebar order Space switcher, Search (Cmd/Ctrl+K), New; section "Space": Inbox, Agenda, Projects, Areas, Resources, Tasks; "Views": Calendar; "Storage": Archive, Trash; the user at the bottom opens Profile & settings. The sidebar collapses to a 64 px icon rail (tooltips) by a button or Cmd/Ctrl+\, remembered per device; below about 1024 px it is a rail automatically, below about 768 px a drawer opened by a ☰ button. The wordmark is lowercase "organizer".
43. (decided 2026-12-22) Agenda: a third space-wide view (extends decision 3), a new screen on both platforms (Must, NV-13, NV-14) with the groups Overdue, Today (chronological) and Tomorrow, a Now block for running events, a NOW line, past events dimmed and done tasks struck through with who and when; filters (types, assignee, projects and areas, done tasks, past events, tomorrow) saved per device.
44. (decided 2026-12-22) No progress indicators anywhere (no bars, no "3 of 7 done"); plain task counts are fine. PA-15 (project progress) moves to Won't.
45. (decided 2026-12-22) Projects list (PA-17) and Areas list (PA-18): sorts Manual (default; the order is shared with everyone in the space), Deadline (projects only), Title, Recently updated, Date created, with a direction toggle hidden for Manual; drag handles only in Manual; views Compact and Detailed. Sort, direction and view are remembered per device per list.
46. (decided 2026-12-22) Area page: "Area · ongoing" badge, description, a Projects block (+ Link project), then Tasks / Docs / Events (mobile tabs, web columns); items created there go to the Resources root and are linked (decision 25).
    *Superseded in part 2026-12-28 (decision 58):* items created there go to their kind's home (task → Tasks, event → Calendar, document → the Resources root) and are linked.
47. (decided 2026-12-22) Tasks view: the same five sorts (Deadline is "Due date") applied inside each status group, with a direction toggle; views Compact and With descriptions (up to 2 lines). (Manual: not in this view, answered open question 22 / decision 51.)
48. (decided 2026-12-22) Task details: repeat editor (mobile pushed screen, web popover) with Frequency None / Daily / Weekly (weekdays) / Monthly (day of month only) / Yearly (date) / Custom (every N days/weeks/months/years), Ends Never / On date / After N times, "After you mark it Done, next due date" By schedule / From completion / Ask me, and a summary line; no backend change; "Nth weekday of the month" for routines is Won't (Nth weekday: reversed by decision 54). "Linked to" shows all links (projects ▸, areas ◆); "+ Link" opens a picker with search, a Linked section on top, then Projects and Areas; ticking links or unlinks at once.
49. (decided 2026-12-22) Profile & settings (replaces "Settings"): Profile, Appearance (Theme Light / Dark / System and the new Style Calm (default) / Vivid, two independent axes), Calendar (first day of week), Account (sign out, delete account), About. Style is stored per account in `users.settings`, like Theme (backend change, item 17).
50. (decided 2026-12-22) Agenda content (open questions 14–17, 26, 31): Agenda shows the active space only. Today holds tasks due today plus every task completed today whatever its due date ("Done HH:MM by <name>"; a task done today leaves Overdue), and a routine completed today stays in Today as a done row (from the completion log) besides moving to its next due date. An overdue routine is shown once, with its current due date. "Show tomorrow" off hides only the Tomorrow group (footer "That's everything for today"). A multi-day event appears on each of its days with "Day N of M", its time only on the first and last day ("from 18:00", "until 12:00"), never in Overdue or the Now block.
51. (decided 2026-12-22) Tasks view (open questions 13, 22): the server groups by status: status is the first sort key (To do → In progress → Done), the chosen sort the second, the cursor covers both. No Manual sort (decision 20 stands); sorts Due date (default), Title, Recently updated, Date created.
52. (decided 2026-12-22) Projects and Areas lists (open questions 18, 19, 23, 29, 30): the up to 10 open tasks of a Detailed card are ordered by due date (overdue first, then upcoming, no due date last); an area's card shows only tasks linked to the area directly; link changes count for "Recently updated" (`activity_at`); on Projects one setting per screen: sort and direction apply to Active, the view to both groups, stored per device; Completed projects are always sorted by completion date, newest first, with no sort control.
53. (decided 2026-12-22) Navigation entries (open questions 20, 21, 24, 27): Space settings open from the space switcher on both platforms (web menu, mobile sheet), with no sidebar or Home chip entry; on mobile Archive and Trash also open from the switcher sheet (after Space settings, before Deleted spaces). Web sidebar entries only open their screen; the folder tree with drag-and-drop lives on the Resources screen.
54. (decided 2026-12-22) One repeat editor for events and routines (open question 25): Monthly offers "On day N" and "On the Nth <weekday>" (1st–4th or last). `@organizer/rules` (`grammar.ts`, `byNthDay`) and `is_valid_rrule` are shared by `tasks.repeat_rule` and `events.rrule`, so routines offer it too; this reverses the "Nth weekday" Won't of decision 48.
55. (decided 2026-12-22) Viewers (open question 28): the mobile Add tab stays visible but disabled; a tap shows "You can view this space but not add to it". Web "New" is the same (disabled, with that text as tooltip).
56. (decided 2026-12-27) Activity (ADR-028, epic Activity, AC-01 to AC-05): a feed of what happened, newest first, grouped by local day (the device's zone). Web: sidebar section Views, under Calendar (`/s/:spaceId/activity`). Mobile (not built yet): Activity is the last chip of the Home menu (Inbox, Agenda, Projects, Areas, Resources, Tasks, Activity; extends decision 41), mockup `MActivity.dc.html`. One feed where everything is a filter: Space (the current space, default / all my spaces), Who (me, default / everyone / chosen members, former members included), What (completions, default; created, edits, links, trash and restore, archive and unarchive; several at once), Period (any time, default / today / last 7 days / last 30 days / custom range). Filters are kept per device; "Reset to default" appears when they differ. Infinite scroll (pages of 100). Undo only for completions, decided by the server: a routine's latest completion while the task is still at the version it produced; a one-off completion while the task is still at the version that completion produced and still done (back to the status before). Out of scope: per-day completion quotas, undo of edits, links or trash from the feed, push notifications.
57. (decided 2026-12-28) **Capture first, classify later.** A new item kind **Inbox entry** (title and plain text only, no attachments) is created without choosing a type ("Capture"); Share to Organizer creates one (the page title as the title, the link in the text). Every item has one id forever, registered in `entities`; its type can change between Inbox entry, document, task and event at any time, and switching back restores the earlier values without loss (dormant rows). Projects, areas and folders never change type. **Backend change** (ADR-029, ADR-030; design `docs/architecture/capture-classify.md`).
58. (decided 2026-12-28) **Homes:** Inbox, Resources (folders and documents only), Tasks, Calendar. Tasks and events no longer live in Resources or folders. Direct creation in Tasks, the Calendar or a folder needs no Inbox step (replaces the home rules of decisions 21, 23, 25 for tasks and events).
59. (decided 2026-12-28) **Two-step classification in the Inbox:** (1) set the type and fill its fields, the item stays in the Inbox; (2) "Send" moves it to its home (task → Tasks, event → Calendar, document → the Resources root or a chosen folder). Configured but unsent dated items appear in Tasks, Agenda, Calendar and the counts with an "In Inbox" marker that opens the Inbox. Changing the type of an item that was already sent moves it back to the Inbox.
60. (decided 2026-12-28) **Carry-over on the first change to a type** (into empty fields only; later the earlier values win): title always; text ↔ text (Inbox entry text or document text → task/event description, cut at 10 000 characters with a warning; a description → document paragraphs, one per line); date ↔ date (task due date → all-day event that day; event start date → task due date). Times, repeat rules and event exceptions are not carried over (ADR-031).
61. (decided 2026-12-28) **Escalation and folders:** from any item I can create a new project or area linked to it; the item keeps its type, home and content (an Inbox entry first becomes a document); nothing turns back into a note (ADR-032). Folders link only documents; existing folder links to tasks and events are removed by the migration (logged in the link history). The future widgets epic must let a document embed a live list of tasks and events (ADR-034).
62. (decided 2026-12-28) **History across types:** a version records the item's type; restoring a version of another type changes the type back and moves the item to the Inbox (ADR-033).
63. (decided 2026-12-28) **Linked Inbox entries on project and area pages:** shown in their own group "Inbox", each row marked "In Inbox" (as unsent tasks and events, decision 59/ADR-030), opening the Inbox at the item. (layout: decision 64)
64. (decided 2026-12-28) **Layout of linked Inbox entries:** on a project page the type filter is All / Inbox / Tasks / Documents / Events; "Inbox" shows only neutral Inbox entries linked to the project; configured but unsent tasks, documents and events show under their own type, marked "In Inbox" (decision 59). On an area page (web and mobile) linked neutral Inbox entries appear in a compact "Inbox · N" strip above the three columns (web) / tabs (mobile), shown only when N > 0 and expandable into a list; configured but unsent typed items show in their own column or tab, marked "In Inbox".
65. (decided 2026-12-29) **Delete from the Resources list:** every document and folder row in Resources (the root and any folder) has "Delete" in its ⋯ menu, without opening the item. It moves the item to the Trash (a folder with its contents, as before); the toast reads "Moved “<name>” to Trash" with Undo (restore). Multi-select in Resources, if it is added, gets Delete too. Editors and owners only; viewers see no Delete (PA-19).
66. (decided 2026-12-29) **Delete from the Archive:** every Archive entry (project, area, folder, document, task, event, Inbox entry) has "Delete" next to "Unarchive". It moves the entry to the Trash (archived objects may be trashed, ADR-021); it stays archived, so restoring it from the Trash brings it back to the Archive. Toast "Moved “<name>” to Trash" with Undo. A folder, project or area uses the same confirmation the app uses for deleting it elsewhere. Editors and owners only (PA-20).
67. (decided 2026-12-29) **Sidebar counts:** the sidebar shows counts only for entries that call for action (Inbox, active Projects and Areas, open Tasks); Resources has no count, as a library is not a queue.
68. (decided 2026-12-29, amends 64) **Limit of the Inbox strip and group:** the area page's "Inbox · N" strip and the project page's Inbox group list at most 5 entries, newest linked first, without the "In Inbox" marker (the context says it), each row opening the entry's Inbox panel; with N > 5 a link "Show all N in Inbox" opens the Inbox filtered to that area or project (`?linked=<id>`, a removable "Linked to <title> ✕" chip; "File all ready" then counts and files only the filtered items). Open by default only when N ≤ 5, else one line "Inbox · N not sorted yet · Show"; Hide / Show is remembered per area or project on the device and survives a reload.
69. (decided 2026-12-29) **Sidebar order:** "Space": Inbox, Tasks, Projects, Areas, Resources; "Views": Agenda, Calendar, Activity; the same in the rail and the drawer.
70. (decided 2026-12-29, amends 26 and 45) **Two card columns on Projects and Areas:** the Active projects and the areas show their cards in two independent columns (Compact and Detailed), each stacked without gaps; where two columns do not fit (below ~600 px of list width) one column: the whole left column, a thin divider line, the whole right column. With Manual a card belongs to a column (left or right) with a position in it; the manual order is (column, position), stored on the server and shared with every member (migration 0011: `column` on `projects` and `areas`, backfilled so card i of the old order is in column i % 2). Dragging moves a card within its column or into the other one at any position (an empty column still accepts drops; in one column the divider separates the groups and stays a drop target); keyboard drag: left/right change the column (one column: up/down past the divider). A new card and a reopened project go to the end of the column with fewer cards (ties: left). Other sorts ignore the columns and fill them automatically (each next card into the shorter column), without dragging; the Completed group stays one column. Drag feedback in every sortable list: the dragged item follows the pointer, the others slide aside live and a semi-transparent placeholder shows where it will land (no target frame); Esc or a drop outside restores the order; with reduced motion there is no slide animation. A column move alone makes no new version; other members see it live.
71. (decided 2026-12-30) **One app date picker:** no native date input anywhere (task due date, repeat end date, event start and end dates, project and escalation deadlines, the Activity range, the "Ask me" sheet). A text field shows the date in the device locale's numeric format; typing is allowed and parsed on blur or Enter (the locale order or `YYYY-MM-DD`); invalid or out-of-range text keeps the old value with an inline error. Its calendar opens inline under the field inside a sheet (the sheet grows) and elsewhere as a popover anchored to the field that flips above it, shifts sideways and never leaves the viewport (a window shorter than the calendar scrolls inside it). The week starts on the user's Week start preference; today is marked; arrows, PageUp/PageDown (Shift: a year), Home/End, Enter and Esc work; every day is labelled for screen readers. Time fields stay native.
72. (decided 2026-12-30) **Calendar grid:** a timed event over more than one local day is drawn only in the time grid, one segment per covered day (Tue 17:45 – Wed 00:45: Tue 17:45–24:00 and Wed 00:00–00:45; "↦ ends Wed 00:45" / "from Tue 17:45"; the segments share hover and selection and open the same event; dragging any of them moves the whole event, the last one's bottom edge resizes its end); the All day row holds only all-day events; in Month it is an entry on each covered day. The open event panel's times are drawn live: a new event's draft frame stays while the create panel is open and follows its start, end, dates and All day (an all-day draft in the All day row or as a Month bar), is removed on close and replaced by the event when it is created; an existing event's block moves and resizes with the panel's times. Updated 2026-12-30 (event panel): every date, time, Duration, All day or Same day change of an existing event saves at once like the other panel fields (no preview waiting for a save): the change is drawn at once, saved when the burst of changes pauses (1 s), with one toast per burst "Moved to Thu 31 Dec, 2:00 PM" whose Undo puts back the times the burst started from (one PATCH; a recurring event: the same scope, "All events" as the series PATCH); a recurring event asks the scope once per burst, and after "All events" or "This and following" every shown occurrence of that scope moves at once (optimistic, rolled back on an error); "This and following" splits the series and has no Undo (as a Calendar drag); closing the panel (✕, Esc, the scrim) saves a pending change of a single event at once; for a recurring event it asks the scope first, then saves and closes, and Cancel keeps the panel open with the old times; only a navigation away or an unmount without a close drops a recurring event's pending change. A recurring event's pending change is also sent (its scope asked) when the focus moves to another panel field, and before any other field of the panel is saved, so two scope questions never overlap. From ~1024 px the Calendar's event panel is docked on the right (no scrim, the calendar stays usable and narrows); below it stays the bottom sheet and the grid scrolls the draft above the sheet's top edge; other pages keep their panels. The All day row and Month create (a click or tap on a day: an all-day event there; a drag over days: over the range), move (by whole days; all-day bars keep their length, a timed event dropped on another day in Month keeps its times; the same day sends nothing) and resize (a bar's start or end edge); recurring events ask for the scope; viewers cannot; on touch a long-press starts a move, resize or range, a tap opens or creates. Month draws all-day events as bars across their days, continued on the next week row. No calendar surface selects text while dragging.
73. (decided 2026-12-29) **Sidebar drop targets (web):** Tasks, Calendar, Resources, Inbox, Projects and Areas in the web sidebar accept drops of task, event, document and Inbox entry rows from any list (Inbox, Tasks, Resources, project and area pages, Agenda). Agenda, Activity, Archive and Trash are not targets. While dragging, a target shows what will happen ("Move to Tasks", "Link to a project…"); non-targets show nothing. Viewers cannot drag; archived and trashed items cannot be dragged; dropping an item onto a target where it already lives with the same kind is a no-op (no toast).
74. (decided 2026-12-29, exception to 59 / capture-classify decision 7) **Drop onto Tasks, Calendar or Resources:** if the item is another kind, it becomes a task / event / document (carry-over as in decision 60; an event without a date is all-day on the device's today) and is filed there at once (Resources: the root). This is an explicit exception to decision 59 (capture-classify decision 7) for this gesture and "Send to…" only; changing the type anywhere else still returns the item to the Inbox. Toast: `“…” is a task now and moved to Tasks · Undo · Open` (or `Moved “…” to Tasks` when the kind did not change); Undo restores both the kind and the place.
75. (decided 2026-12-29) **Drop onto Projects or Areas:** opens the shared multi-select project/area chips picker; the item is linked to the chosen project(s) or area(s) and stays where it is (kind and home unchanged).
76. (decided 2026-12-29) **Drop onto Inbox:** moves the item back to the Inbox keeping its kind and fields, after a confirmation dialog (`Move 3 items back to the Inbox? They keep their type; file them again with Ready.`) with a "Don't ask again" checkbox, remembered per device and resettable in Settings; without the question it acts at once with a toast and Undo.
77. (decided 2026-12-29) **Several items & Open in the toast:** dragging a row that is part of the selection drags the whole selection ("3 items" badge); mixed kinds are allowed (`kind-batch` + `send-batch`, `links/batch`); results are per item — failures stay selected on the source screen with their reason, and one Undo covers the rest. All moved items go to one place, so **Open** always applies: one item opens the item itself (task/event panel, document); several items open the target list (Tasks; Calendar on the day of the first moved event; Resources root; Inbox), scrolled to the moved items and highlighted for a few seconds; Projects/Areas opens the chosen project or area page (several chosen: the first); partial result opens only the moved items.
78. (decided 2026-12-29) **"Send to…" action:** keyboard shortcut `S` on a row or selection (web) and the long-press menu (mobile; no drag onto the mobile tab bar) offer the same targets, behaviour, toasts, Undo and Open as sidebar drag-and-drop, so keyboard and touch users have the full feature.

---

## Epic: Onboarding & sign-in

### ON-01 Sign in with Google or GitHub
**As a** new or returning user, **I want** to sign in with my Google or GitHub account, **so that** I can use Organizer without creating a separate password.

**Acceptance criteria**
1. **Given** I am signed out, **when** I open the app, **then** I see the sign-in screen with the Organizer logo and two buttons, "Continue with Google" and "Continue with GitHub", and no other way into the app.
2. **Given** I am on the sign-in screen, **when** I choose a provider, **then** I am taken to that provider's sign-in page (web: same tab; mobile: system browser sheet).
3. **Given** I complete sign-in at the provider, **when** I return to Organizer, **then** I am signed in and land on the screen defined by ON-03 or ON-04, and the sign-in screen is not in the back history.
4. **Given** a sign-in is in progress, **when** I am waiting for the return, **then** I see a loading state and the provider buttons are disabled so I cannot start a second sign-in.
5. **Given** I am signed in, **when** I reload the page (web) or reopen the app (mobile), **then** I stay signed in and do not see the sign-in screen.
6. **Given** I am on mobile, **when** the provider redirects to `organizer://auth/callback`, **then** the app opens and finishes sign-in, and the browser sheet closes.

**Platform:** both · **Priority:** Must
**Notes:** Keycloak with PKCE; the UI shows only Google and GitHub in v1.
**Web status:** done (2026-12-24): conditions 1–5; condition 6 is mobile.

### ON-02 Sign-in errors
**As a** user, **I want** to see a clear message when sign-in fails, **so that** I know what happened and what to do.

**Acceptance criteria**
1. **Given** I started sign-in, **when** I cancel at the provider or close the browser sheet, **then** I return to the sign-in screen with no error, and the buttons are enabled again.
2. **Given** my provider account has no email address, **when** I return from the provider, **then** I am not signed in and see "Your account has no email address. Organizer needs an email to sign you in." with "Try another account".
3. **Given** Keycloak or the provider is unreachable or returns an error, **when** sign-in fails, **then** I see "Sign-in failed. Please try again." with "Try again", and no partial session is created.
4. **Given** I have no internet connection, **when** I press a provider button, **then** I see "You're offline. Check your connection and try again." and I am not sent to the provider.
5. **Given** sign-in at the provider succeeded but the Organizer API is unavailable, **when** the app cannot load my profile, **then** I see "Organizer is unavailable right now" with "Retry", and I stay signed in so that a retry does not need the provider again.
6. **Given** my Organizer account was deleted but my sign-in account still exists, **when** I sign in, **then** I see "Your Organizer account was deleted." with "Delete sign-in account", which opens Keycloak's delete confirmation again (API `403 account_deleted`).

**Platform:** both · **Priority:** Must
**Notes:** Backend change: API returns `403 missing_email` (today generic `403 forbidden`). Manual check before deploy: how Keycloak itself behaves when a Google/GitHub account has no email (it may stop the flow before Organizer).
**Web status:** not done: c3 ("Sign-in failed. Please try again.") and c4 (the offline message) are covered; c6 shows "Your Organizer account was deleted." with "Delete sign-in account" and "Sign out" (2026-12-25, step 7); c2: 403 `missing_email` shows "Your account has no email address. Organizer needs an email to sign you in." with the account console link, "Try another account" and "Sign out" (2026-12-25, B9); open: c1 (a cancel shows "Sign-in failed") and the c5 text (2026-12-25, `docs/web-gaps.md`).

### ON-03 First sign-in creates my personal space
**As a** new user, **I want** to land in my own space right after my first sign-in, **so that** I can start working at once.

**Acceptance criteria**
1. **Given** I sign in for the first time, **when** sign-in finishes, **then** a personal space is created for me and opened as the active space.
2. **Given** I am in my new personal space, **when** it has no content, **then** I see an empty state with actions "New project", "New area", "New task", "New document" and "New event", and a short line explaining Inbox, Projects, Areas and Resources.
3. **Given** I am in my new personal space, **when** I open the space switcher, **then** it is marked "Personal" and is the only space unless I have accepted invites.
4. **Given** the personal space cannot be created (server error), **when** I land after sign-in, **then** I see "We couldn't set up your account" with "Retry", and the app does not show an empty or broken shell.
5. **Given** I signed in for the first time on one device, **when** I sign in on another device, **then** I see the same personal space and no second one is created.

**Platform:** both · **Priority:** Must
**Notes:** The personal space is created on the backend; the client only shows the result.
**Web status:** not done: 1, 3 and 5 are covered (the backend creates the space; the switcher marks it "Personal"); open: 2 (the empty state with the five "New …" actions and the PARA line) and 4 ("We couldn't set up your account": a failed load shows "Couldn't load spaces" with Retry) (2026-12-25, `docs/web-gaps.md`).

### ON-04 Returning user lands in the last space
**As a** returning user, **I want** to land in the space I used last, **so that** I can continue where I left off.

**Acceptance criteria**
1. **Given** I used space X last, **when** I sign in or open the app, **then** space X is opened as the active space.
2. **Given** space X has been deleted (in trash or purged), **when** I open the app, **then** my personal space opens and I see "The space you used last is no longer available."
3. **Given** I was removed from space X, **when** I open the app, **then** my personal space opens and I see the same notice.
4. **Given** no last space is stored (new device, cleared storage), **when** I open the app, **then** my personal space opens.
5. **Given** I open a deep link (ON-05), **when** the app starts, **then** the deep link wins over the last space.

**Platform:** both · **Priority:** Must
**Notes:** Decided: last space is stored per device.
**Web status:** not done: 1, 4 and 5 are covered; open: 2 and 3 (the notice "The space you used last is no longer available.").

### ON-05 Deep link while signed out
**As a** user who received a link, **I want** to get to the linked item after signing in, **so that** I don't have to look for it.

**Acceptance criteria**
1. **Given** I am signed out, **when** I open a link to a document, task, event, area or invite, **then** I see the sign-in screen, and after sign-in I am taken to the linked item.
2. **Given** I signed in through a deep link, **when** I don't have access to the item's space, **then** I see "You don't have access to this item" with "Go to my spaces", and nothing about the item is shown.
3. **Given** I signed in through a deep link, **when** the item is in trash, **then** I see "This item is in the trash" (editors and owners also get "Open in trash").
4. **Given** I signed in through a deep link, **when** the item does not exist or has been purged, **then** I see "This item no longer exists".
5. **Given** the link is an invite link, **when** I sign in, **then** I am taken to the invite acceptance screen (see Spaces & sharing).
6. **Given** I am on mobile with the app installed, **when** I tap an Organizer web link, **then** it opens in the app at the same item.

**Platform:** both · **Priority:** Must
**Notes:** Depends on invite stories and NV-07. Universal links (iOS) / App Links (Android) need domain association files on organizer.zettelkast.com (deploy task; answered: para-model.md k).
**Web status:** not done: the return to the link after sign-in works; 1–4 for tasks, events and documents (no access, in trash, no longer exists; 2026-12-25); "Open in trash" for editors and owners (2026-12-25, step 7); projects, areas and folders (2026-12-25, `fix/web-predeploy`); 5: the invite screen keeps the link through sign-in (2026-12-25, step 7); 6 is mobile.

### ON-06 Session expiry
**As a** signed-in user, **I want** my session to renew without interrupting me, and to sign in again without losing my work when it cannot, **so that** I don't lose edits.

**Acceptance criteria**
1. **Given** my access token is about to expire, **when** I keep working, **then** it is renewed in the background and I notice nothing.
2. **Given** renewal fails (refresh token expired or revoked), **when** the app needs the API, **then** a dialog "Your session expired. Sign in again to continue." appears over the current screen, which stays as it is.
3. **Given** the session-expired dialog is shown, **when** I sign in again with the same account, **then** I return to the same screen and any unsaved task, event or area edits are sent.
4. **Given** the session-expired dialog is shown, **when** I sign in with a different account, **then** the previous user's unsaved edits are discarded with a warning, and the new user lands as in ON-04.
5. **Given** I am editing a document when the session expires, **when** the dialog shows, **then** the editor becomes read-only with a "Reconnecting" state, and after sign-in my local edits are synced.
6. **Given** I am offline, **when** the token expires, **then** I see the connection state (Connection & errors), not the session-expired dialog, until I am back online.

**Platform:** both · **Priority:** Must
**Notes:** Depends on Connection & errors and Documents & co-editing (collab re-auth).
**Web status:** not done: 1 and 2 are covered; 6 is implemented but has no automated test; open: 3 (the screen is restored, but there are no edits to send yet), 4 (different account) and 5 (the document editor reconnects with a fresh token and syncs local edits, but is not made read only while the dialog shows).

### Could
- ON-07 Sign in with email and password or with other providers.

### Won't (v1)
- First-run product tour.
- Guest mode.

---

## Epic: Navigation & app shell

### NV-01 Web app shell
**As a** user on the web, **I want** a consistent layout with a sidebar and a main area, **so that** I always know where I am and can get anywhere quickly.

**Acceptance criteria**
1. **Given** I am signed in, **when** any screen inside a space is open, **then** I see a sidebar with, from top to bottom: the wordmark "organizer", the space switcher, Search (Cmd/Ctrl+K), New; the section "Space": Inbox, Tasks, Projects, Areas, Resources; "Views": Agenda, Calendar, Activity (decision 69); "Storage": Archive, Trash; and my avatar and name at the bottom; the selected screen is in the main area and its entry is highlighted.
2. **Given** the sidebar is open, **when** I press the collapse button (or Cmd/Ctrl+\), **then** it collapses to a 64 px icon rail (each icon has a tooltip with its name, the Inbox count shows as a badge) and the main area grows; pressing it again expands it.
3. **Given** I collapsed the sidebar, **when** I reload the page, **then** it stays collapsed (stored on this device).
4. **Given** I click my avatar and name at the bottom, **when** it opens, **then** Profile & settings opens (ST-01).
5. **Given** a screen is loading, **when** the data has not arrived yet, **then** the main area shows a skeleton and the sidebar stays usable.
6. **Given** I am a viewer in the active space, **when** I look at the sidebar, **then** "Trash" and "Archive" are still shown (read only) and "New" is disabled with the tooltip "You can view this space but not add to it" (decision 55).
7. **Given** I press Cmd/Ctrl+K or click Search, **when** it opens, **then** global search opens (NV-05).

**Platform:** web · **Priority:** Must
**Notes:** Decided: viewers see the trash, read only. Layout per decision 42; narrow windows in NV-09.
**Web status:** not done: 1, 3, 4 and 7 are covered, 2 except the Inbox count badge (2026-12-25, `docs/web-gaps.md`); open: the badge, 5 (skeleton; "Loading…" text) and the c6 tooltip (the "New" entries are disabled for viewers).

**Note (2026-12-30, sidebar animation, c2):** from 1024 px the Collapse / Expand button (and Cmd/Ctrl+\) slides the sidebar between 248 px and the 64 px rail in 220 ms: collapsing keeps the expanded sidebar while its box narrows (clipped, its labels fading out, the icons in place) and shows the rail when the slide ends; expanding shows the expanded sidebar at once with its labels fading in while the box widens. The main area follows the box's width in the same transition (no jump). With reduced motion it switches at once. The stored choice is unchanged (c3).

### NV-02 Space switcher
**As a** member of several spaces, **I want** to switch the active space, **so that** I can work in one context at a time.

**Acceptance criteria**
1. **Given** I open the switcher, **when** the list appears, **then** my personal space is first, labelled "Personal", followed by other spaces in alphabetical order, each with my role (Owner / Editor / Viewer); the active space is marked.
2. **Given** I choose another space, **when** it opens, **then** the sections, Agenda, Tasks and Calendar show that space's content, the URL changes, and it is stored as my last space.
3. **Given** the switcher is open, **when** I choose "New space", **then** the create-space dialog opens (see Spaces & sharing).
4. **Given** I have more than 100 spaces, **when** I scroll the list, **then** more spaces load.
5. **Given** a space is deleted or I am removed from it while the switcher is open, **when** the live update arrives, **then** that space disappears from the list.
6. **Given** the active space is deleted or I am removed from it, **when** the live update arrives, **then** I am moved to my personal space and see "You no longer have access to <space name>" (or "<space name> was deleted").
7. **Given** my role in a space changes, **when** the live update arrives, **then** the role label updates at once.
8. **Given** the space list fails to load, **when** I open the switcher, **then** I see "Couldn't load spaces" with "Retry".
9. **Given** I open the switcher, **when** it shows, **then** below the spaces I see "Space settings" (SP-04); on mobile also "Archive" and "Trash" of the active space, then "Deleted spaces (N)" (TR-04) (decision 53).

**Platform:** both · **Priority:** Must
**Notes:** Depends on Live updates (access_revoked).
**Web status:** not done: 1, 2 (switching keeps the current section when it exists, else the Inbox; 2026-12-25, step 7), 3 (the entry is labelled "Create space") and 9 are covered; open: 4 (more than 100 spaces), 5–7 (live updates) and 8 (load error in the switcher).

### NV-03 Area tree
*Replaced by PA-01 (sections in the sidebar) and PA-08 (Resources and folders).*

### NV-04 URLs, breadcrumbs and copy link
**As a** user, **I want** every item to have its own address and a visible path, **so that** I can share links and know where an item lives.

**Acceptance criteria**
1. **Given** I open a space, area, document, task or event, **when** it is shown, **then** the URL uniquely identifies it, and opening that URL in a new tab shows the same item.
2. **Given** an item is open, **when** I look at the top of the main area, **then** I see breadcrumbs of the item's home ("<space> › Inbox" or "<space> › Resources › <folder> › … › <item>"; projects and areas: "<space> › Projects/Areas › <name>"); each part except the last is a link.
3. **Given** the path is wider than the available space, **when** breadcrumbs are shown, **then** middle areas collapse into "…", which opens a menu with the hidden areas.
4. **Given** an item is open, **when** I press "Copy link", **then** the URL is copied and I see "Link copied". On mobile the system share sheet opens instead.
5. **Given** I navigate between items, **when** I use browser back and forward, **then** I move through the items I visited.
6. **Given** an item is moved by someone else, **when** the live update arrives, **then** the breadcrumbs update and the URL stays valid.

**Platform:** both · **Priority:** Must
**Web status:** not done: 1, 5 and Copy link with "Link copied" (4) are covered; breadcrumbs on documents, folders, projects and areas (2026-12-25, `docs/web-gaps.md`); open: home breadcrumbs in the task and event panels (2; the task panel shows space / Inbox or Tasks since 2026-12-28, decision 58), the "…" collapse (3), 6 not checked; the share sheet (4) is mobile.

### NV-05 Global search
**As a** user, **I want** to search across all my spaces, **so that** I can find anything quickly.

**Acceptance criteria**
1. **Given** I am anywhere in the app, **when** I press Cmd/Ctrl+K (web) or the Search tab (mobile), **then** a search field opens with focus.
2. **Given** I type at least 2 characters, **when** I stop typing for 300 ms, **then** I see results from all my spaces matching titles of areas, documents, tasks and events and document text, grouped by type, each with title, space and area path.
3. **Given** results are shown, **when** I choose one, **then** the item opens; if it is in another space, that space becomes active.
4. **Given** nothing matches, **when** the search finishes, **then** I see "No results for '<query>'".
5. **Given** the request fails or I am offline, **when** I search, **then** I see "Search is unavailable. Try again." with "Retry".
6. **Given** an item is in trash, **when** I search, **then** it is not in the results.
7. **Given** the match is inside a document's text, **when** results are shown, **then** I see a snippet with the match highlighted.
8. **Given** many results, **when** I scroll to the end, **then** the next page loads.
9. **Given** search is open on the web, **when** I use arrow keys and Enter, **then** I can open a result without the mouse; Esc closes search.

**Platform:** both · **Priority:** Must
**Notes:** Backend change: new search route. Decided: results include everything the user can open, regardless of role.
**Web status:** not done: Cmd/Ctrl+K palette (recent items, commands, up to 8 results of the current space with the match highlighted, arrows + Enter, Esc) and the results page `/s/:spaceId/search` (type and place filters, "All spaces" with the space name, snippets with the match, Load more, the "Type 3+ characters to search document text" hint) (2026-12-25, step 7); open: results from all spaces in the palette (current space only, as the step-7 plan asks), grouping by type, switching the active space when opening a result of another space (the item opens by its own URL under the current space), the c4 and c5 texts ("No matches in this space.", "Couldn’t search. Try again." without Retry), the 300 ms debounce in the palette (200 ms). The place filter uses the result's `home` (an item at the Resources root counts as Resources); a failed page stops the automatic loading ("Couldn’t load more" with Retry); Cmd/Ctrl+K is ignored in text fields (2026-12-25, B2).

### NV-06 Quick create
**As an** editor or owner, **I want** to create a new item from wherever I am, **so that** I can capture things fast.

**Acceptance criteria**
1. **Given** I am an editor or owner, **when** I press "New" (web: in the sidebar) or the Add (+) tab (mobile), **then** I can choose Project, Area, Folder, Document, Task or Event.
   *Superseded 2026-12-28 (decision 57):* the choices start with "Capture" (an Inbox entry); see CC-01.
2. **Given** a Resources folder is open, **when** I create a document, task or event, **then** its home is that folder; on a project or area page it is created in the Resources root and linked (decision 25); anywhere else it goes to Inbox. Folders are created in the open folder or the Resources root.
   *Superseded 2026-12-28 (decision 58, ADR-037):* in a folder only a document is created there; a task goes to Tasks and an event to the Calendar, linked when created on a project or area page; Capture goes to the Inbox.
3. **Given** I create a document, **when** it is created, **then** it opens with the cursor in the title. For a task or event, the create form opens.
4. **Given** I am a viewer, **when** I look at the shell, **then** "New" is disabled (web: tooltip; mobile: the Add tab stays visible but disabled) and a tap or hover shows "You can view this space but not add to it" (decision 55).
5. **Given** the open folder, project or area was archived or deleted by someone else, **when** I try to create inside it, **then** I see "<name> is no longer available" and nothing is created.
6. **Given** creation fails, **when** the server returns an error, **then** I see "Couldn't create <type>. Try again." and no ghost item stays in the tree.

**Platform:** both · **Priority:** Must
**Web status:** not done: "New" in the sidebar offers Task, Event and Document (disabled for viewers) (2026-12-25, `docs/web-gaps.md`); open: Project, Area and Folder in "New" (1; on their own screens), 2 for "New" (it creates in the Inbox; the quick add rows use their screen), 3 not checked, the c4 tooltip, c5 and c6 texts; the Add tab (4) is mobile.

### NV-07 Not found, no access and in-trash screens
**As a** user, **I want** a clear screen when an item can't be shown, **so that** I understand why and know what to do next.

**Acceptance criteria**
1. **Given** I open a URL for an item that does not exist or was purged, **when** the screen loads, **then** I see "This item no longer exists" with "Go to my spaces".
2. **Given** I open an item in a space I am not a member of, **when** the screen loads, **then** I see "You don't have access to this item" and no title or content of the item.
3. **Given** I open an item that is in trash, or whose parent area is in trash, **when** the screen loads, **then** I see "This item is in the trash"; editors and owners also see "Open in trash".
4. **Given** I open an unknown route, **when** the screen loads, **then** I see "Page not found" with "Go to my spaces".
5. **Given** I lose access to the space while an item is open, **when** the live update arrives, **then** the item closes and I see the "no access" screen.

**Platform:** both · **Priority:** Must
**Web status:** not done: tasks, events and documents show the three texts; "Open in trash" for editors and owners on the in-trash screen (2026-12-25, step 7); projects, areas and folders too (an archived folder: "Open Archive") (2026-12-25, `fix/web-predeploy`); open: c5 for every screen.

### NV-08 Mobile navigation
**As a** mobile user, **I want** navigation that feels native, **so that** the app is easy to use with one hand.

**Acceptance criteria**
1. **Given** I am signed in on mobile, **when** the app is open, **then** I see a floating pill tab bar above the content with icons only: Home, Calendar, Add (+), Search, Profile (my avatar); each has an accessible label for VoiceOver/TalkBack, and the active tab has a tinted pill.
2. **Given** I am on Home, **when** I look at the top, **then** I see the active space's name (tapping it opens the space switcher as a bottom sheet) and below it a horizontally scrolling chip menu: Inbox, Agenda, Projects, Areas, Resources, Tasks; the selected chip is highlighted and its screen shows below.
3. **Given** I tap Add, **when** it opens, **then** the quick create menu (NV-06) opens as a sheet.
4. **Given** I tap Profile, **when** it opens, **then** Profile & settings opens (ST-01).
5. **Given** I tap Search, **when** it opens, **then** search opens with focus (NV-05).
6. **Given** I open a project, area, folder or item, **when** it opens, **then** it is pushed onto the tab's stack; iOS swipe-back and Android back return to the previous screen.
7. **Given** I open task details, the repeat editor or a document, **when** it shows, **then** the tab bar is hidden; it returns when I go back.
8. **Given** I switch tabs or Home chips, **when** I come back, **then** the stack, the selected chip and the scroll position are kept.
9. **Given** a sheet or dialog is open on Android, **when** I press back, **then** it closes first; at the root of a tab, back sends the app to the background.
10. **Given** content scrolls under the tab bar, **when** I reach the end of a list, **then** the last row can still be scrolled above the bar; there are no floating "+" buttons on screens.
11. **Given** I am a viewer, **when** I use the app, **then** create and edit actions are hidden; the Add tab stays visible but disabled and a tap shows "You can view this space but not add to it" (NV-06 c4, decision 55).

**Platform:** mobile · **Priority:** Must
**Notes:** Decision 41 (replaces the tabs Spaces, Tasks, Calendar, Search, Settings). Archive, Trash and Space settings open from the space switcher sheet (NV-02 c9, decision 53).

**Note (2026-12-30, on-screen keyboard, web):** every bottom sheet of the web (item panels, dialogs, pickers, ⋯ menus) stays inside the visual viewport while the on-screen keyboard is open: its bottom sits on the keyboard and its height is at most the visible height minus the top gap (3 rem below 600 px, 1.5 rem from 600 px), so its handle, header and the focused field stay on screen; the focused field is scrolled into view inside the sheet's body, never by scrolling the page. Done with `visualViewport` resize and scroll events (`lib/visual-viewport.ts`), which Android Chrome (default `resizes-visual`) and iOS Safari both fire; no viewport meta change. Checked in Chromium with an emulated visual viewport, not on a real phone.

### NV-09 Responsive web
**As a** user on a narrow window, **I want** the layout to adapt, **so that** the app stays usable.

**Acceptance criteria**
1. **Given** the window is between about 768 and 1024 px wide, **when** the app is shown, **then** the sidebar is the 64 px icon rail (NV-01 c2) automatically, whatever my stored choice.
2. **Given** the window is narrower than about 768 px, **when** the app is shown, **then** the sidebar is hidden and a ☰ button in the header opens it as a full drawer.
3. **Given** the drawer is open, **when** I choose an entry, tap outside or press Esc, **then** it closes.
4. **Given** I widen the window past 1024 px, **when** the layout updates, **then** the sidebar returns in my stored state (expanded or rail).

**Platform:** web · **Priority:** Should
**Notes:** Decision 42.
**Web status:** done (2026-12-25, `docs/web-gaps.md`): 1–4 (`lib/sidebar.ts`, `components/AppShell.tsx`).

### NV-13 Agenda
**As a** member, **I want** one screen with what is overdue, today and tomorrow, **so that** I know what to do now without opening Tasks and Calendar.

**Acceptance criteria**
1. **Given** I open Agenda (web: sidebar; mobile: Home chip), **when** it loads, **then** I see, for the active space, the groups Overdue, Today and Tomorrow; Today holds events of today, tasks due today and every task completed today whatever its due date, in chronological order (all-day events and tasks without a time first, then timed events by start); the list ends with "That's everything up to tomorrow" and an "Open Calendar" button.
2. **Given** there are open (not done) tasks due before today or Active projects whose deadline is before today, **when** Agenda loads, **then** they are in Overdue (oldest first) with the due date or deadline in red; Overdue is hidden when empty.
3. **Given** an event of today has ended, **when** I look at Today, **then** it is dimmed and marked "Ended" (hidden when "Show past events" is off).
4. **Given** a task that does not repeat was completed today (whatever its due date; a task done today leaves Overdue), **when** I look at Today, **then** it is struck through with who and when, e.g. "Done 08:40 by Anna" (hidden when "Show done tasks" is off).
5. **Given** today is shown, **when** I look at Today, **then** a "NOW" line sits between past and coming entries at the current time and moves as time passes.
6. **Given** a single-day event is in progress (multi-day events: c7), **when** Agenda shows, **then** a Now block at the very top shows it with title, time, "ends in N min", its linked project and location; it also stays in Today; several running events show several cards; the card disappears when the event ends.
7. **Given** an event spans several days, **when** it covers today or tomorrow, **then** it is listed on each of its days with "Day N of M"; the time shows only on the first and last day ("from 18:00", "until 12:00"); it never appears in Overdue or the Now block; all-day events show "All day".
8. **Given** a routine is overdue, **when** Agenda shows, **then** it is listed once with its current due date.
9. **Given** I am an editor or owner, **when** I tick the checkbox of a task that does not repeat, **then** it is marked Done (TK-03) and shows struck through in Today with "Done HH:MM by <name>" (a task ticked in Overdue moves to Today; c4); **when** I tick a routine's checkbox, **then** it is completed as in TK-10: I see "Next: <date>" with "Undo", and it moves to the group of its new due date or leaves the Agenda; it also stays in Today as a done row "Done HH:MM by <name>" (from the completion log); viewers see checkboxes disabled.
10. **Given** I tap an entry, **when** it opens, **then** a task opens its details (TK-02), an event its details (EV-02), a project deadline its project page.
11. **Given** nothing is overdue, due or scheduled up to tomorrow, **when** Agenda loads, **then** I see "Nothing for today or tomorrow" with "Open Calendar" (and, for editors and owners, "New task" / "New event").
12. **Given** times are shown, **when** the event's zone differs from mine, **then** times and the day groups use my device's time zone (EV-04); all-day events and due dates stay on their dates.
13. **Given** the app stays open past midnight, **when** the date changes, **then** Agenda reloads: yesterday's open tasks move to Overdue, Tomorrow becomes Today.
14. **Given** data is loading, **when** it has not arrived, **then** I see a skeleton; **given** loading fails, **then** I see "Couldn't load the agenda" with "Retry".
15. **Given** something changes elsewhere, **when** the live update arrives, **then** Agenda updates (LU-01).

**Platform:** both · **Priority:** Must
**Notes:** Decision 43. Placed in Navigation & app shell because, like "Tasks" and "Calendar" (decision 3), it is a space-wide view across tasks, events and project deadlines, not a PARA section. Backend change (items 13, 14, 19): overdue, done today, assignee and link filters, event location and linked project; "Done by" for plain tasks. Decision 50 (active space only). "Done by" for routines comes from `task_completions.completed_by`; for plain tasks it needs backend item 14.

**Web status:** not done: Now, Overdue (50 + "N more"), Today in the server order (all-day and multi-day events and deadlines, then events, done tasks and routine completions by time, then open tasks), Tomorrow, past events dimmed, multi-day "day N of M" / from / until, task checkbox with Undo (routines and "Ask me" as on Tasks), rows open the task and event panels, "Open Calendar", quick add due today, device zone, live updates and the midnight re-query, "Couldn’t load the agenda" with Retry (2026-12-25); open: the end line, the NOW line, "ends in N min" and "Done HH:MM by <name>" texts (the time only), "Ended" label (dimmed only), skeleton, the empty texts of c11.

### NV-14 Agenda filters
**As a** member, **I want** to filter the Agenda, **so that** it shows only what matters to me.

**Acceptance criteria**
1. **Given** I am on Agenda, **when** I tap the filter icon, **then** filters open (mobile: bottom sheet; web: overlay sheet) with: Show Tasks / Events / Project deadlines; Tasks assigned to Anyone / Me / Pick…; Projects & areas; Show done tasks; Show past events; Show tomorrow.
2. **Given** I choose "Pick…", **when** the assignee picker opens, **then** I can select several members, "Unassigned" and former members (marked "(former member)"); events are never filtered by person.
3. **Given** I open "Projects & areas", **when** the picker opens, **then** I can search, multi-select projects and areas, use "Select all" and select "Not linked (Inbox, Resources)" for items linked to no project or area; a project deadline shows when its project is selected.
4. **Given** I change a filter, **when** it applies, **then** the list updates at once and the choice is saved on this device.
5. **Given** any filter differs from the default (all types, Anyone, all projects and areas, done tasks, past events and tomorrow shown), **when** I look at the filter icon, **then** it shows a dot; "Reset" restores the defaults.
6. **Given** "Show tomorrow" is off, **when** Agenda shows, **then** the Tomorrow group is hidden and the end line reads "That's everything for today".
7. **Given** the filters match nothing, **when** Agenda shows, **then** I see "Nothing matches these filters" with "Reset".
8. **Given** a selected project or member no longer exists or I lost access, **when** Agenda loads, **then** that selection is dropped silently.

**Platform:** both · **Priority:** Must
**Notes:** Decision 43. Filters are per device (client only); filtering by assignee and link needs backend item 13. c6 per decision 50.

**Web status:** not done: People (Everyone / Me / pick members), Scope (whole space or picked projects and areas with "Select all" per list) and Show Tomorrow, stored per device and space, Clear filters (2026-12-25); open: types, done and past toggles, "Unassigned" and former members, "Not linked", search, the dot, c7 and c8.

### Could
- NV-10 Favorites / pinned items in the sidebar.
- NV-11 Recently opened items.
- NV-12 Keyboard shortcut help on "?".

### Won't (v1)
- Multiple tabs or split view inside the app.

---

## Epic: Spaces & sharing

### SP-01 Create a space
**As a** user, **I want** to create a new space, **so that** I can organise a project or share work with others.

**Acceptance criteria**
1. **Given** I choose "New space" (switcher or quick create), **when** the dialog opens, **then** I see a "Name" field with focus and "Create" / "Cancel".
2. **Given** the name is empty or only spaces, **when** I look at "Create", **then** it is disabled.
3. **Given** the name is longer than 200 characters, **when** I type, **then** input stops at the limit and a counter shows it.
4. **Given** a valid name, **when** I press "Create", **then** the space is created, I am its owner, it becomes the active space, and it appears in the switcher in alphabetical order.
5. **Given** the new space is empty, **when** it opens, **then** I see the empty state from ON-03 plus "Invite people".
6. **Given** creation fails or I am offline, **when** I press "Create", **then** the dialog stays open with my name kept and shows "Couldn't create the space. Try again."
7. **Given** I press "Create" twice quickly, **when** the request is in progress, **then** only one space is created (button disabled while saving).

**Platform:** both · **Priority:** Must
**Notes:** Limit 200 characters after trimming, same as the API (`SpaceName`). Duplicate names are allowed.
**Web status:** not done: the Create space dialog from the switcher creates the space and switches to it (step 2); open: c3 counter, c5 "Invite people" in the empty state, c6 text.

### SP-02 Rename a space
**As an** owner (or the user of a personal space), **I want** to rename a space, **so that** its name stays meaningful.

**Acceptance criteria**
1. **Given** I am an owner, or the space is my personal space, **when** I open space settings, **then** the name is editable; editors and viewers see it as plain text.
2. **Given** I change the name and confirm (Enter or "Save"), **when** the save succeeds, **then** the new name shows in settings, the switcher, breadcrumbs and the mobile header, and all members see it live.
3. **Given** I clear the name, **when** I try to save, **then** saving is blocked with "Name can't be empty" and the old name is kept.
4. **Given** another owner renamed the space after I started editing, **when** I save, **then** I see a conflict: "<name> was renamed to '<their name>'. Keep theirs or use yours?" (see Live updates & conflicts).
5. **Given** I lose the owner role while editing, **when** I save, **then** I see "You no longer have permission to rename this space" and the field becomes read only.
6. **Given** the save fails, **when** the server returns an error, **then** the field shows my unsaved name and "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Web status:** not done: the name in space settings (owners; others read only), Rename with `baseVersion`, "Space renamed" (2026-12-25, step 7); open: c3 text (the button is disabled), c4 conflict choice (a toast with the API reason), c5, c6 texts.

### SP-03 Delete a space
**As an** owner, **I want** to delete a space I no longer need, **so that** it stops cluttering everyone's list, with a 30-day chance to undo.

**Acceptance criteria**
1. **Given** I am an owner of a regular space, **when** I open space settings, **then** I see "Delete space" in a danger zone; editors and viewers don't see it.
2. **Given** the space is my personal space, **when** I open its settings, **then** "Delete space" is not shown, and I see "Your personal space can't be deleted."
3. **Given** I press "Delete space", **when** the confirmation opens, **then** it says the space and all its content go to trash for 30 days and all members lose access, and "Delete" is enabled only after I type the space name exactly.
4. **Given** I confirm, **when** deletion succeeds, **then** I am moved to my personal space with the toast "<name> moved to trash" and "Undo" (restore).
5. **Given** other members are in that space, **when** it is deleted, **then** they are moved to their personal space with "<name> was deleted", and open documents close.
6. **Given** deletion fails, **when** the server returns an error, **then** I stay in the space and see "Couldn't delete the space. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Where a deleted space can be restored from (it no longer appears in the switcher) is decided in the Trash epic.
**Web status:** not done: "Delete space" for owners with the name typed exactly, moved to the personal space with "<name> moved to Trash"; personal space: "can’t be deleted" note; restore from `/spaces/deleted` (2026-12-25, step 7); open: Undo in the toast, c5 (live: other members), c6 text (the API reason as a message).

### SP-04 Space settings screen
**As a** member, **I want** one place for a space's name, members and invites, **so that** I can see and (as owner) manage who has access.

**Acceptance criteria**
1. **Given** I am in a space, **when** I choose "Space settings" in the space switcher (web: menu; mobile: sheet), **then** I see the sections General (name), Members, Invites (owners only) and Danger zone (owners only).
2. **Given** I am an editor or viewer, **when** I open settings, **then** everything is read only and owner-only sections are hidden.
3. **Given** the space is my personal space, **when** I open settings, **then** Members and Invites are replaced by "Personal spaces can't be shared. Create a new space to work with others." with "New space".
4. **Given** my role changes while settings are open, **when** the live update arrives, **then** the screen switches between owner and read-only mode without a reload.
5. **Given** settings fail to load, **when** I open them, **then** I see "Couldn't load settings" with "Retry".

**Platform:** both · **Priority:** Must
**Notes:** Decision 53: no sidebar or Home chip entry.
**Web status:** not done: `/s/:spaceId/settings` with Name, Members, Invites (owners), Leave or delete, opened from "Space settings" in the switcher menu; editors and viewers read only; personal space: "Personal spaces can’t be shared. Create a new space to work with others." (2026-12-25, step 7; the switcher entry checked 2026-12-25, `docs/web-gaps.md`); open: "New space" button in c3, c4 live role switch without refetch, c5 "Couldn’t load settings" with Retry (per-section messages).

### SP-05 Members list
**As a** member, **I want** to see who is in the space and their role, **so that** I know who can see and change content.

**Acceptance criteria**
1. **Given** I open Members, **when** the list loads, **then** each row shows avatar, display name, email and role; my row is marked "You"; owners are listed first, then editors, then viewers, alphabetical within each group.
2. **Given** I am an editor or viewer, **when** I view the list, **then** I see the same information without any actions.
3. **Given** more than 100 members, **when** I scroll, **then** more load.
4. **Given** someone joins, leaves, is removed or changes role, **when** the live update arrives, **then** the list updates.
5. **Given** a member changed their display name, **when** I view the list, **then** I see the new name.

**Platform:** both · **Priority:** Must
**Notes:** Decided: editors and viewers can see the member list, including emails.
**Web status:** not done: avatar, name, email, role, "(you)"; former members on demand (2026-12-25, step 7); open: ordering by role, paging over 100 (the API returns all), c4 live refresh beyond the members list refetch.

### SP-06 Change a member's role
**As an** owner, **I want** to change a member's role, **so that** people have the right level of access.

**Acceptance criteria**
1. **Given** I am an owner, **when** I open a member's role menu, **then** I can choose Owner, Editor or Viewer.
2. **Given** I choose a new role, **when** the change succeeds, **then** the row shows the new role and the toast "<name> is now <role>".
3. **Given** the member is the only owner (including me), **when** I open the role menu, **then** Editor and Viewer are disabled with the hint "A space needs at least one owner. Make someone else owner first."
4. **Given** I demote myself (another owner exists), **when** I confirm the warning "You will lose owner rights", **then** my role changes and the screen switches to read-only mode.
5. **Given** a member's role changes, **when** they have the space open, **then** their UI updates at once: editor → viewer makes open documents read only and hides edit actions; viewer → editor enables them; changes to owner show owner actions.
6. **Given** another owner changed the same member's role a moment earlier, **when** my change arrives, **then** I see a conflict and the current role.
7. **Given** the change fails, **when** the server returns an error, **then** the row keeps the old role and shows "Couldn't change the role."

**Platform:** both · **Priority:** Must
**Web status:** not done: role select for owners, "<name> is now <role>" toast, API refusals (`last_owner`) as toasts (2026-12-25, step 7); open: c3 disabled options and hint, c4 self-demotion warning, c6 conflict, c7 text.

### SP-07 Remove a member
**As an** owner, **I want** to remove a member, **so that** they no longer have access.

**Acceptance criteria**
1. **Given** I am an owner, **when** I choose "Remove" on a member, **then** I see "Remove <name> from <space>? They will lose access immediately. Tasks assigned to them keep them as a former member."
2. **Given** I confirm, **when** removal succeeds, **then** the member disappears from the list.
3. **Given** the member is the only owner, **when** I look at their row, **then** "Remove" is disabled with the same hint as SP-06.
4. **Given** the removed member has the space open, **when** removal happens, **then** their screens and documents of that space close, they move to their personal space and see "You were removed from <space>".
5. **Given** I want to remove myself, **when** I look at my row, **then** I see "Leave" instead of "Remove" (SP-08).
6. **Given** removal fails, **when** the server returns an error, **then** the member stays and I see "Couldn't remove <name>."

**Platform:** both · **Priority:** Must
**Web status:** not done: Remove with a confirmation (owners), the row disappears (2026-12-25, step 7); open: c1 exact text, c3 disabled for the only owner (the API refuses), c4 texts, c5 "Leave" on my own row (Leave space is in its own section), c6 text.

### SP-08 Leave a space
**As a** member, **I want** to leave a space, **so that** it no longer appears in my list.

**Acceptance criteria**
1. **Given** I am a member of a regular space, **when** I choose "Leave space", **then** I see "Leave <space>? You will lose access until someone invites you again."
2. **Given** I confirm and I am not the only owner, **when** leaving succeeds, **then** I move to my personal space and the space disappears from my switcher.
3. **Given** I am the only owner, **when** I choose "Leave space", **then** leaving is blocked with "You're the only owner. Make someone else owner or delete the space." and the actions "Manage members" and "Delete space".
4. **Given** the space is my personal space, **when** I look for "Leave space", **then** it is not shown.
5. **Given** leaving fails, **when** the server returns an error, **then** I stay in the space and see "Couldn't leave the space."

**Platform:** both · **Priority:** Must
**Web status:** not done: Leave space with a confirmation, to the personal space with "You left <space>"; `last_owner` shown in the dialog; hidden in a personal space (2026-12-25, step 7); open: the c3 actions "Manage members" / "Delete space", c5 text.

### SP-09 Create an invite
**As an** owner, **I want** to create an invite link for a specific email and role, **so that** I can bring a person into the space.

**Acceptance criteria**
1. **Given** I am an owner of a regular space, **when** I choose "Invite people", **then** a dialog asks for Email and Role (Editor default, or Viewer); Owner is not offered.
2. **Given** the email is not valid, **when** I press "Create link", **then** I see "Enter a valid email" and nothing is created.
3. **Given** the email belongs to a current member, **when** I press "Create link", **then** I see "<email> is already a member."
4. **Given** a pending invite exists for this email, **when** I press "Create link", **then** I see "There's already a pending invite for <email>" with "Revoke and create new".
5. **Given** valid input, **when** the invite is created, **then** I see the link, "Copy link" (mobile: "Share"), the expiry date (7 days), and the warning "This link is shown only once. It works only for <email>."
6. **Given** I close the dialog, **when** I open it again, **then** the link is not shown again; the invite appears in the list as Pending (SP-10).
7. **Given** the space is my personal space, **when** I look for "Invite people", **then** it is not shown (SP-04).
8. **Given** creation fails, **when** the server returns an error, **then** the dialog keeps my input and shows "Couldn't create the invite."

**Platform:** both · **Priority:** Must
**Notes:** The app sends no emails in v1; the owner shares the link.
**Web status:** not done: email + role (Editor default, Viewer) → the link shown once with "Copy link" and "The link works once, for that email, for 7 days"; hidden in a personal space (2026-12-25, step 7); open: c2 text ("Enter a valid email address."), c3 and c4 (the API has no such checks), c8 text, a dialog instead of the inline form.

### SP-10 Invites list and revoke
**As an** owner, **I want** to see invites and revoke unused ones, **so that** I control who can still join.

**Acceptance criteria**
1. **Given** I am an owner, **when** I open Invites, **then** I see each invite with email, role, created by, created date and status: Pending (with "expires in N days"), Expired, Used (with who and when), or Revoked.
2. **Given** an invite is Pending, **when** I choose "Revoke" and confirm, **then** its status becomes Revoked and its link stops working.
3. **Given** an invite is Expired, Used or Revoked, **when** I view it, **then** no actions are offered.
4. **Given** someone accepts an invite while I have the list open, **when** the live update arrives, **then** the invite shows Used and the person appears in Members.
5. **Given** there are no invites, **when** I open the list, **then** I see "No invites yet" with "Invite people".
6. **Given** revoke fails or the invite was used a moment earlier, **when** the server answers, **then** I see the current status and "This invite was already used".

**Platform:** both · **Priority:** Must
**Notes:** Decided: all invites listed, newest first, paged by 100; a "Pending only" filter is on by default. Backend change: revoke keeps the row (`revoked_at`) and the list route returns all statuses.
**Web status:** not done: invites with email, role, status (Pending / Accepted / Expired / Revoked), expiry or created date, Revoke on pending ones; "No invites yet." (2026-12-25, step 7); open: created by, who accepted, the revoke confirmation, the "Pending only" filter, c4 live (refetch on the invite events only through list refresh), c6 text, paging over 100.

### SP-11 Accept an invite
**As an** invited person, **I want** to open the link and join the space, **so that** I can start working with the others.

**Acceptance criteria**
1. **Given** I am signed out, **when** I open an invite link, **then** I sign in first (ON-05) and then see the invite screen.
2. **Given** I am signed in with a verified email that matches the invite, **when** the invite screen opens, **then** I see the space name, who invited me, my role, and "Accept" / "Decline".
3. **Given** I press "Accept", **when** it succeeds, **then** I become a member with that role, the space becomes active, and I see "You joined <space> as <role>".
4. **Given** I press "Decline", **when** I confirm, **then** I go to my last space and the invite stays usable until it expires.
5. **Given** I press "Accept" twice quickly, **when** the request is in progress, **then** I join only once (button disabled while saving).

**Platform:** both · **Priority:** Must
**Notes:** Decided: "Decline" only navigates away. Backend change: the invite screen needs `GET /api/invites/:token` (today there is no way to read an invite before accepting).
**Web status:** not done: signed out a prompt with "Sign in" (the link is the return target), then the space, inviter and role with "Join <space>", "You joined <space> as <role>" and the space opens; the button is disabled while joining (2026-12-25, step 7); "Not now" goes to my spaces and leaves the invite pending (2026-12-25, B8); open: "Decline" (the API has no decline route).

### SP-12 Invite errors
**As an** invited person, **I want** a clear explanation when an invite can't be used, **so that** I know what to do.

**Acceptance criteria**
1. **Given** the invite has expired, **when** I open the link, **then** I see "This invite has expired. Ask the space owner for a new one."
2. **Given** the invite was already used, **when** I open the link, **then** I see "This invite has already been used."
3. **Given** the invite was revoked, **when** I open the link, **then** I see "This invite is no longer valid."
4. **Given** the link is malformed or unknown, **when** I open it, **then** I see "This invite link is invalid."
5. **Given** I am signed in with an email that doesn't match the invite, **when** I open the link, **then** I see "This invite is for a different email address." with "Sign in with another account" (signs me out and back to sign-in, keeping the invite link). The invited email is not shown in full (e.g. "s***@gmail.com").
6. **Given** my email is not verified, **when** I open the link, **then** I see "Verify your email address to accept this invite." with an explanation that verification happens at my sign-in provider, and "Try again".
7. **Given** I am already a member of that space, **when** I open the link, **then** the space opens with "You're already a member of <space>."
8. **Given** the space was deleted, **when** I open the link, **then** I see "This space no longer exists."
9. **Given** I am offline or the server fails, **when** I open the link, **then** I see "Couldn't check the invite" with "Retry".

**Platform:** both · **Priority:** Must
**Notes:** Backend change: today accept returns 410 `invite_invalid` for unknown, used, revoked, wrong email, trashed and purged space alike, and checks email verification before the invite. The new `GET /api/invites/:token` must return a distinct code per case and check the invite first. With `revoked_at` (decision 17) revoked invites can be told apart; invites of a purged space are deleted with it and show "This invite link is invalid".
**Web status:** not done: an own screen for every code (expired, used, revoked, invalid, another email with the masked address, email not verified, already a member with "Open the space", space deleted, personal space) (2026-12-25, step 7); open: the exact texts of c1–c8, "Sign in with another account" (c5), "Try again" (c6), c7 opening the space directly, c9 Retry.

### Could
- SP-13 Space icon or colour.
- SP-14 "Resend" invite: revoke and create a new one for the same email in one action.
- SP-15 Dedicated "Transfer ownership" flow.

### Won't (v1)
- Sending invites by email.
- Open invite links not tied to an email.
- Sharing individual items instead of the whole space.

---

## Epic: PARA structure (replaces "Areas")

### PA-01 Sections in the sidebar
**As a** member, **I want** the space organised into PARA sections, **so that** I always know where things belong.

**Acceptance criteria**
1. **Given** a space is open, **when** I look at the sidebar (web), **then** I see the section "Space": Inbox (with the number of items), Agenda, Projects, Areas, Resources, Tasks; "Views": Calendar; "Storage": Archive, Trash (NV-01). On mobile, Home shows the chips Inbox, Agenda, Projects, Areas, Resources, Tasks and Calendar is its own tab (NV-08).
2. **Given** I open Projects, **when** the list shows, **then** I see Active projects (in the chosen sort, PA-17) and a collapsed "Completed (N)" group; each project shows its deadline and "Overdue" when it applies.
3. **Given** I open Areas, **when** the list shows, **then** I see the areas in the chosen sort (PA-18).
4. **Given** I open Resources, **when** the tree shows, **then** I see folders (nested, expandable) and items in the Resources root in manual order, each with a type icon.
   *Superseded 2026-12-28 (decision 58):* Resources shows folders and documents only.
5. **Given** Inbox is empty, **when** I look at the sidebar, **then** no count is shown.
6. **Given** another member creates, renames, moves, archives or deletes something, **when** the live update arrives, **then** the open screen updates without losing my scroll position.
7. **Given** a screen fails to load, **when** I open it, **then** I see "Couldn't load" with "Retry" and the sidebar keeps working.
8. **Given** a list has more than 100 entries, **when** I scroll to its end, **then** "Load more" loads the next page.

**Platform:** both · **Priority:** Must
**Notes:** Replaces NV-03 (area tree). Section order per decision 42. Web sidebar entries only open their screen; the folder tree (expanded state stored per device) and its drag-and-drop live on the Resources screen (decision 53).

**Web status:** not done: the Projects and Areas entries open their real screens (2026-12-25); Inbox, Resources, Archive and Trash open their screens; Search opens the palette (2026-12-25, step 7); open: the Inbox count (1, 5), totals over 100 ("100+ active"), the nested expandable tree (4) (2026-12-25, `docs/web-gaps.md`).

### PA-02 Inbox
**As a** member, **I want** an Inbox where new, unsorted items wait, **so that** I can capture quickly and sort later.

**Acceptance criteria**
1. **Given** I open Inbox, **when** it loads, **then** I see all items whose home is Inbox, newest first, each with type icon, title, created by and when; tasks also show status, assignee and due date.
   *Superseded 2026-12-28 (decisions 57, 59):* the Inbox also shows Inbox entries (title and first line of text) and configured items with their type; see CC-03.
2. **Given** I am an editor or owner, **when** I hover or long-press an item, **then** I get the actions Move to… (a Resources folder or the Resources root), Link to project/area, Archive, Delete, and Done for tasks.
   *Superseded 2026-12-28 (decision 59):* the actions are Set type, Send (configured items), Change type, Link to project/area, Create project/area from this (CC-07), Archive, Delete, Done for tasks; Move to… a folder only for documents.
3. **Given** I move an item out of Inbox, **when** the move succeeds, **then** it leaves the list, the count drops, and I see "Moved to <place>" with "Undo".
   *Superseded 2026-12-28 (decision 59):* an item leaves the Inbox by Send (CC-04).
4. **Given** I only link an Inbox item to a project, **when** the link is saved, **then** the item stays in Inbox (its home is unchanged) and shows the project chip.
5. **Given** Inbox is empty, **when** it loads, **then** I see "Inbox zero. Nothing to sort." and, for editors and owners, "New task" / "New document" / "New event".
   *Amended 2026-12-28 (decision 57):* the empty state offers "Capture".
6. **Given** I am a viewer, **when** I open Inbox, **then** I see the items without processing actions.
7. **Given** someone else processes an item, **when** the live update arrives, **then** it leaves my list.
8. **Given** an action fails, **when** the server returns an error, **then** the item stays and I see "Couldn't <action>. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 23). Items created without a chosen place go here (NV-06, TK-01).
**Web status:** not done: the Inbox screen: items newest first with type icon and title (tasks: due date), hover actions (the "⋯" menu below 768 px) Link to… (only links; the row stays and shows the project/area chip), Link & file (Shift+L, also in the selection bar: links and moves to the Resources root, one Undo for both), Move to… (folder picker), Archive, multi-select (checkboxes, Shift ranges, Select all) with one Undo toast, keyboard J/K/X/L/Shift+L/M/E/Enter/Esc, quick add (Enter task, "/doc " document, "/event" event panel), live updates, viewers without actions, refused actions restore the rows with the reason (2026-12-25, step 7); open: created by / when, status and assignee in the row, Delete and Done in the row actions, Move to Inbox, c5 text ("Inbox is empty — nice" per the step-7 plan, no create buttons), the count in the sidebar, c8 texts. 2026-12-28 (`feat/cc-homes`, decisions 58, 61): Move to… a folder only for documents; Link & file sends tasks to Tasks and events to the Calendar.

### PA-03 Create and edit a project
**As an** editor or owner, **I want** to create projects with a deadline and status, **so that** I can track outcomes with an end.

**Acceptance criteria**
1. **Given** I choose "New project", **when** the form opens, **then** I see Title (required, max 200), Description (optional), Deadline (optional, date only) and Areas to link (optional, multi-select).
2. **Given** a valid title, **when** I press "Create", **then** the project is created as Active at the end of the Projects list and its page opens.
3. **Given** a project is open, **when** I edit the title, description or deadline inline, **then** the change is saved and shown to all members live; an empty title is refused with "Title can't be empty".
4. **Given** the project is Active and its deadline is before today (my time zone), **when** I look at it, **then** it shows "Overdue" in red; a Completed project never shows "Overdue".
5. **Given** another member changed the same field after I started editing, **when** I save, **then** I see the conflict choice "Keep theirs / Use mine".
6. **Given** I am a viewer, **when** I open a project, **then** all fields are read only and "New project" is not shown.
7. **Given** saving fails, **when** the server returns an error, **then** my input stays and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 21). Project deadline is independent of linked tasks/events.

**Web status:** done (2026-12-25): create and edit dialog (title, description, deadline, linked areas), edit with `baseVersion` and the conflict toast.

### PA-04 Project page
**As a** member, **I want** a page that shows everything linked to a project, **so that** I can work on it in one place.

**Acceptance criteria**
1. **Given** I open a project, **when** it loads, **then** I see title, status, deadline, description, linked areas as chips, and the list of linked items in the project's manual order (tasks with status, assignee, due date; events with date and time; documents), and a "…" menu (Mark completed / Reopen, Archive, Version history, Delete).
   *Amended 2026-12-28 (decision 63):* linked Inbox entries are listed in their own group "Inbox", each row marked "In Inbox" (opens the Inbox at the item).
2. **Given** I choose a type filter (All / Tasks / Documents / Events), **when** it applies, **then** only that type is shown, in manual order.
   *Amended 2026-12-28 (decision 64):* the filter is All / Inbox / Tasks / Documents / Events; "Inbox" shows only neutral Inbox entries linked to the project; configured but unsent tasks, documents and events show under their own type, marked "In Inbox". *Amended 2026-12-29 (decision 68):* at most 5 entries, newest first, no "In Inbox" marker inside, then "Show all N in Inbox" (the Inbox filtered `?linked=<id>`); collapsed when N > 5; Hide / Show remembered per device across reloads.
3. **Given** I am an editor or owner, **when** I use "Add task" / "New document" / "New event" on the page, **then** the item is created in the Resources root and linked to the project (decision 25); the form lets me pick a folder instead.
   *Superseded 2026-12-28 (decision 58):* a task goes to Tasks, an event to the Calendar, a document to the Resources root (a folder can be chosen for documents only), each linked to the project.
4. **Given** I choose "Link existing item", **when** I search and pick items, **then** they are linked and appear at the end of the list.
5. **Given** I choose "Unlink" on an item, **when** I confirm, **then** the link is removed and the item stays where it lives; I see "Unlinked" with "Undo".
6. **Given** I drag a linked item, **when** I drop it, **then** the new order is saved for this project only (PA-08 rules for concurrent reordering apply).
7. **Given** the project has no links, **when** it loads, **then** I see "No items linked yet" with the add and link actions (editors and owners).
8. **Given** a linked item is archived or in trash, **when** the page loads, **then** it is not in the list; a footer shows "N archived items" linking to Archive.
9. **Given** the page fails to load, **when** I open it, **then** I see "Couldn't load this project" with "Retry".

**Platform:** both · **Priority:** Must

**Web status:** done (2026-12-25): breadcrumb, status badge, deadline, area chips with "Link area", Complete/Reopen, Edit, Archive, Delete, Tasks / Documents / Events with quick add into Resources and linked, linked tasks reordered by drag; document rows open the document page and "Add document" creates a linked document in Resources (2026-12-25).

### PA-05 Create and edit an area
**As an** editor or owner, **I want** to create areas of responsibility, **so that** I can group projects and items that never end.

**Acceptance criteria**
1. **Given** I choose "New area", **when** the form opens, **then** I see Title (required, max 200) and Description (optional); there is no deadline or status.
2. **Given** a valid title, **when** I press "Create", **then** the area appears at the end of the Areas list and its page opens.
3. **Given** I edit the title or description inline, **when** I save, **then** all members see it live; an empty title is refused; a concurrent edit of the same field shows the conflict choice.
4. **Given** I am a viewer, **when** I open an area, **then** it is read only and "New area" is not shown.
5. **Given** saving fails, **when** the server returns an error, **then** my input stays and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must

**Web status:** done (2026-12-25): create and edit dialog (title, description) with the conflict toast.

### PA-06 Area page
**As a** member, **I want** an area page with its projects and items, **so that** I can see everything I am responsible for.

**Acceptance criteria**
1. **Given** I open an area, **when** it loads, **then** I see the title with the badge "Area · ongoing", the description, a "Projects" block (linked projects with status and deadline, and "+ Link project" for editors and owners), then the linked items as Tasks / Docs / Events (mobile: tabs; web: three columns), each in this area's manual order, and a "…" menu (Archive, Version history, Delete).
   *Amended 2026-12-28 (decision 63):* linked Inbox entries are listed in their own group "Inbox", each row marked "In Inbox" (opens the Inbox at the item).
   *Amended 2026-12-28 (decision 64):* that group is a compact "Inbox · N" strip above the three columns (web) / tabs (mobile), shown only when N > 0 and expandable into a list; configured but unsent typed items show in their own column or tab, marked "In Inbox". *Amended 2026-12-29 (decision 68):* at most 5 entries, newest first, no "In Inbox" marker inside, then "Show all N in Inbox" (the Inbox filtered `?linked=<id>`); collapsed when N > 5; Hide / Show remembered per device across reloads.
2. **Given** I am an editor or owner, **when** I use "+ Link project" or "Link existing item", **then** I can search and link; "New project" here creates a project already linked to this area; new tasks, documents and events (from the Tasks, Docs or Events part) are created in the Resources root and linked (decision 25).
   *Superseded 2026-12-28 (decision 58):* new tasks go to Tasks, events to the Calendar, documents to the Resources root, each linked.
3. **Given** I unlink a project or item, **when** I confirm, **then** only the link is removed, with "Undo".
4. **Given** I drag entries within a list, **when** I drop, **then** the order is saved for this area only.
5. **Given** "Hide completed projects" is on (default), **when** the page shows, **then** Completed projects are hidden behind "Show N completed".
6. **Given** the area has no links, **when** it loads, **then** I see "Nothing linked to this area yet" with the link actions.
7. **Given** the page fails to load, **when** I open it, **then** I see "Couldn't load this area" with "Retry".
8. **Given** one of Tasks / Docs / Events is empty, **when** the page shows, **then** that tab or column shows "No <type> linked" with its create action (editors and owners).

**Platform:** both · **Priority:** Must
**Notes:** Layout per decision 46.

**Web status:** done (2026-12-25): breadcrumb, "Area · ongoing", actions, Projects block with "Link project", Tasks / Documents / Events (columns on wide screens), items created here stored in Resources and linked (note shown); task, event and document rows open their panel or page (2026-12-25).

### PA-07 Link and unlink items, projects and areas
**As an** editor or owner, **I want** to link an item to several projects and areas, **so that** one note or task can serve several contexts.

**Acceptance criteria**
1. **Given** I open an item's menu, or press "+ Link" in "Linked to" in its details, **when** the picker opens (web: popover; mobile: sheet), **then** it shows a search field, a "Linked" section on top with the current links, then Projects (▸) and Areas (◆) (Active ones), and the text "Linking never moves the item; unlinking never deletes it."
2. **Given** I tick or untick an entry, **when** I do it, **then** the link is added or removed at once (no confirm button) and the chips on the item update for everyone live.
3. **Given** I open a project, **when** I edit its "Areas" field, **then** I can link it to several areas and unlink areas.
4. **Given** the target project or area was archived or deleted meanwhile, **when** I tick it, **then** I see "<name> is no longer available", the tick is undone and the entry leaves the list.
5. **Given** two members change the links of the same item at the same time, **when** both arrive, **then** both sets of changes apply (adding and removing different links never conflicts).
6. **Given** I am a viewer, **when** I look at an item, **then** I see its link chips but cannot change them.
7. **Given** saving fails, **when** the server returns an error, **then** that entry's previous state comes back and I see "Couldn't update links."
8. **Given** the item itself is archived, **when** I open its details, **then** "+ Link" is not shown and the chips are read only.
9. **Given** search matches nothing, **when** I type, **then** I see "No projects or areas match".

**Platform:** both · **Priority:** Must
**Notes:** Links are many-to-many; link changes are recorded in the link history (`link_log`), not in the project/area version (decisions 21, 40). Completed projects are not offered in the picker, but existing links to them stay (shown in "Linked"). Picker per decision 48.
**Web status:** not done: the link editor in the task and event panels: search, "Linked" on top, active projects and areas, ticks saved at once, viewers and archived items read only (2, 5, 6, 8) (2026-12-25, `docs/web-gaps.md`); open: the item menu entry and the c1 text, 3 not checked, c4, c7 and c9 texts, entries beyond the first 100 projects or areas.

### PA-08 Resources and folders
**As an** editor or owner, **I want** to keep reference material in Resources with nested folders, **so that** every item has a clear home.

**Acceptance criteria**
1. **Given** I open Resources, **when** it loads, **then** I see folders and root items in manual order; opening a folder shows its subfolders, items and links to items elsewhere in Resources (links marked with a link icon).
   *Superseded 2026-12-28 (decisions 58, 61):* folders hold subfolders, documents and links to documents only.
2. **Given** I choose "New folder" (in the root or inside a folder), **when** I type a title (1–200) and confirm, **then** the folder is created at the end; an empty title cancels.
3. **Given** I rename a folder, **when** I save, **then** everyone sees the new name live; concurrent rename shows the conflict choice.
4. **Given** I choose "Move to…" on an item or folder, **when** the dialog opens, **then** it shows Inbox (items only), the Resources root and the folder tree; a folder and its descendants are disabled as targets for itself.
   *Superseded 2026-12-28 (decision 58):* "Move to…" with folders is offered for documents and folders only; tasks and events move only between the Inbox and their home.
5. **Given** I drag items or folders within a list (web: also in the folder tree on the Resources screen; mobile: long-press), **when** I drop, **then** the new order or new parent is saved and everyone sees it live; two people reordering at once both apply without a conflict dialog.
6. **Given** I choose "Add link here" in a folder, **when** I pick an item from Resources, **then** a link to it appears in the folder; removing the link never moves or deletes the item.
   *Superseded 2026-12-28 (decision 61):* only documents can be linked into a folder.
7. **Given** the target folder was archived or deleted meanwhile, **when** I move something into it, **then** I see "That folder is no longer available" and nothing moves.
8. **Given** a folder is empty, **when** I open it, **then** I see "This folder is empty" and create actions (editors and owners).
9. **Given** I am a viewer, **when** I browse Resources, **then** create, move, rename and drag are not available.

**Platform:** both · **Priority:** Must
**Notes:** Replaces the former area stories (create, rename, move, order). Backend change: folders only in Resources; positions on items, folders and links (decision 26). Folder nesting is limited to 20 levels (answered: para-model.md k).
**Web status:** not done: folders and root items (subfolders first), breadcrumb, link entries marked "Link", New folder, Rename (`baseVersion`), Delete (Undo), Move to… (itself and its subfolders excluded), drag of items and folders onto folders and breadcrumb links with the API's refusals as toasts, "This folder is empty", sorts Manual / Title / Recently updated / Date created, viewers read only (2026-12-25, step 7); open: reordering by drag inside a list, a folder tree beside the list, "Add link here", Inbox as a Move to… target, the conflict choice of c3 (a toast), the c7 text (the API reason is shown).

### PA-09 An item's home and links
**As a** member, **I want** to see where an item lives and what it is linked to, **so that** I understand its context.

**Acceptance criteria**
1. **Given** I open a task, document or event, **when** it loads, **then** I see its home as breadcrumbs (Inbox, or Resources › folder › …) and a "Linked to" row with chips for every linked project (▸) and area (◆), and "+ Link" for editors and owners (PA-07).
   *Superseded 2026-12-28 (decision 58):* the home is Inbox, Tasks, Calendar or Resources › folder › … (documents); an unsent item shows "In Inbox".
2. **Given** I click a chip, **when** I have access, **then** that project or area opens.
3. **Given** a linked project is Completed, **when** I look at the chips, **then** its chip shows a check mark.
4. **Given** an item is linked to an archived project, **when** I look at the chips, **then** that chip is greyed with "Archived".
5. **Given** links change elsewhere, **when** the live update arrives, **then** the chips update.

**Platform:** both · **Priority:** Must
**Web status:** not done: chips for linked projects and areas open them, archived chips dimmed, live updates (2, 5) (2026-12-25, `docs/web-gaps.md`); open: home breadcrumbs in the panels (1), the completed check mark (3), the "Archived" label (4).

### PA-10 Complete and reopen a project
**As an** editor or owner, **I want** to mark a project completed, **so that** it leaves my active list before I decide to archive it.

**Acceptance criteria**
1. **Given** an Active project, **when** I choose "Mark completed", **then** its status becomes Completed, it moves to the "Completed" group of the Projects list, its "Overdue" mark disappears, and I see "Project completed" with "Archive now" and "Undo".
2. **Given** a Completed project, **when** I choose "Reopen", **then** it becomes Active again at the end of the Active list.
3. **Given** linked tasks are not done, **when** I mark the project completed, **then** I see "N linked tasks are still open. Complete the project anyway?"; the tasks are not changed.
4. **Given** another member changed the status a moment earlier, **when** my change arrives, **then** I see the conflict choice.
5. **Given** I am a viewer, **when** I open the menu, **then** status actions are not shown.

**Platform:** both · **Priority:** Must

**Web status:** done (2026-12-25): Complete / Reopen on the project page; the Completed group on Projects.

### PA-11 Archive and unarchive
**As an** editor or owner, **I want** to archive things at the end of their life, **so that** they leave my working views but stay available.

**Acceptance criteria**
1. **Given** I choose "Archive" on a task, document, event or folder, **when** I confirm, **then** it goes to Archive (a folder takes its contents with it), disappears from Inbox, Resources, project/area pages, Tasks and Calendar for everyone, and I see "Archived" with "Undo".
2. **Given** I choose "Archive" on a project or area, **when** the dialog opens, **then** it says "N linked items are not used by any other active project or area" and offers: Keep them in Resources (default) / Archive them too / Move them to Inbox; it also says "M items are linked elsewhere and stay as they are".
   *Amended 2026-12-28 (decision 58):* the first option reads "Keep them where they are".
3. **Given** I confirm the project/area dialog, **when** it succeeds, **then** the project or area is archived with its links kept, and the chosen action is applied to the N items.
4. **Given** an archived item is opened, **when** it shows, **then** it is read only with the banner "Archived on <date> by <name>" and "Unarchive" (editors and owners).
5. **Given** I press "Unarchive", **when** it succeeds, **then** the item returns to its home (or to Inbox if its home folder is gone or archived) with its links; an unarchived project or area comes back with all its links.
6. **Given** an archived document is opened by someone, **when** it shows, **then** the editor is read only for everyone.
7. **Given** I am a viewer, **when** I open menus, **then** Archive and Unarchive are not shown.
8. **Given** archiving fails, **when** the server returns an error, **then** nothing changes and I see "Couldn't archive <title>."

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 22). Archive has no expiry; archived items are not purged.

**Web status:** not done: archive with the linked-items choice (keep, archive too, Inbox) and Undo for 5 s; Archive on Inbox and Resources items with Undo; the Archive screen with Unarchive (back to its place, or the Inbox / the Resources root with a toast saying so) (2026-12-25, step 7); open: the "Archived on <date> by <name>" banner with Unarchive on the item screens, the c8 text.

### PA-12 Archive section
**As a** member, **I want** to browse the archive, **so that** I can find and restore old work.

**Acceptance criteria**
1. **Given** I open Archive, **when** it loads, **then** I see tabs Inbox, Projects, Areas, Resources, each listing archived entries with title, type, archived date and by whom, newest first.
2. **Given** I search inside Archive, **when** I type, **then** only archived entries matching the title are shown.
3. **Given** global search (NV-05) finds an archived item, **when** results show, **then** it carries an "Archived" label.
4. **Given** Archive is empty, **when** it loads, **then** I see "Nothing archived yet".
5. **Given** I am an editor or owner, **when** I select entries, **then** I can "Unarchive" or "Delete" them (Delete moves them to Trash).
6. **Given** the list is long, **when** I scroll, **then** the next 100 load.

**Platform:** both · **Priority:** Must
**Web status:** not done: the Archive screen grouped by kind (Projects, Areas, Folders, Documents, Tasks, Events), newest first, archived date, Unarchive with "restored to Inbox" / "restored to Resources" when the place is gone, archived objects open read only, "Nothing archived.", Load more (2026-12-25, step 7); open: the section tabs (grouped by kind instead), search, archived by whom, multi-select; Delete per entry done 2026-12-29 (PA-20).

### PA-13 Delete a project, area or folder
**As an** editor or owner, **I want** to delete a project, area or folder, **so that** mistakes and clutter go away, with a chance to undo.

**Acceptance criteria**
1. **Given** I delete a project or area, **when** I confirm "Move <name> to trash? Linked items are not deleted.", **then** only the project or area goes to Trash; linked items stay where they live, and I see "Undo".
2. **Given** I delete a folder, **when** I confirm "Move <name> and everything stored in it to trash?", **then** the folder and the items whose home is inside it go to Trash; links to them disappear from projects and areas until restored.
3. **Given** I restore a deleted item, project, area or folder, **when** it succeeds, **then** it returns to its place with its links.
4. **Given** someone has the deleted project, area or folder open, **when** it is deleted, **then** they see "This item is in the trash".
5. **Given** I am a viewer, **when** I open menus, **then** Delete is not shown.
6. **Given** deletion fails, **when** the server returns an error, **then** nothing changes and I see "Couldn't delete <name>."

**Platform:** both · **Priority:** Must
**Notes:** Decision 27 (assumption).
**Web status:** not done: Delete of projects, areas and folders to the Trash with Undo; restore brings the links back (3) (2026-12-25, `docs/web-gaps.md`); open: the c1 and c2 confirmations (deleted at once with Undo), c4 (others see "Couldn't load this project"), c5 not checked, c6 text.

### PA-17 Projects list: sort and views
**As a** member, **I want** to sort the Projects list and choose how much it shows, **so that** I can scan projects the way I need.

**Acceptance criteria**
1. **Given** I open Projects, **when** I open the sort menu, **then** I can choose Manual (default), Deadline, Title, Recently updated or Date created.
2. **Given** a sort other than Manual, **when** it applies, **then** a direction toggle shows (Deadline: Soonest / Latest; Title: A–Z / Z–A; Recently updated and Date created: Newest / Oldest; Recently updated counts field changes and link changes, `activity_at`); projects without a deadline are last in both Deadline directions; for Manual the toggle is hidden.
3. **Given** Manual is chosen and I am an editor or owner, **when** I look at the list, **then** drag handles show and dragging saves the order for everyone in the space; in any other sort there are no drag handles.
11. (decision 70) **Given** the Active group, **when** it shows (Compact or Detailed), **then** its projects are in two independent columns without gaps (one column below ~600 px of list width, left group, divider, right group); with Manual I can drag a project into the other column at any position (also into an empty one, also across the divider), keyboard left/right change the column, and the column is kept for every member after a reload; other sorts fill the columns automatically; a new or reopened project goes to the end of the column with fewer projects (ties: left).
4. **Given** I choose the view Compact, **when** the list shows, **then** each project is one row with title and deadline.
5. **Given** I choose the view Detailed, **when** the list shows, **then** each project is a card with title, deadline badge ("Overdue" highlighted for an Active project past its deadline), description, up to 10 open linked tasks (title only, no checkboxes; by due date: overdue first, then upcoming, no due date last) and "+N more open tasks", linked areas, and the numbers of linked documents and events.
6. **Given** any view, **when** it shows, **then** there is no progress indicator (no bar, no "3 of 7 done").
7. **Given** I change sort, direction or view, **when** I come back on this device, **then** they are restored (one setting per Projects screen: sort and direction apply to Active, the view to both groups; stored per device).
8. **Given** the Completed group, **when** it is open, **then** its projects are always sorted by completion date, newest first, with no sort control and no drag handles; the chosen view applies.
9. **Given** projects change elsewhere, **when** the live update arrives, **then** the list re-sorts; loading fails, **then** "Couldn't load projects" with "Retry".
10. **Given** there are no projects, **when** the list loads, **then** I see "No projects yet" with "New project" (editors and owners).

**Platform:** both · **Priority:** Must
**Notes:** Decisions 44, 45. Preferences are per device (client only). Backend change (items 15, 16, 20): sort parameters, open tasks and counts per row, `activity_at`. Decision 52. Decision 70 (2026-12-29, c11): `column` per project, `POST /api/projects/:id/move { position?, column? }`, manual order (column, position).

**Web status:** done (2026-12-25): sort, direction, Compact/Detailed stored per device, manual order by drag (keyboard too), cards with open tasks and counts, Completed group, cursor loading; open: the header counts are counted from the loaded pages ("100+"): the API has no total count.

### PA-18 Areas list: sort and views
**As a** member, **I want** to sort the Areas list and choose how much it shows, **so that** I can see my areas of responsibility at a glance.

**Acceptance criteria**
1. **Given** I open Areas, **when** I open the sort menu, **then** I can choose Manual (default), Title, Recently updated or Date created (no Deadline).
2. **Given** a sort other than Manual, **when** it applies, **then** a direction toggle shows (A–Z / Z–A, Newest / Oldest; Recently updated counts field changes and link changes (`activity_at`)); for Manual it is hidden.
3. **Given** Manual is chosen and I am an editor or owner, **when** I look at the list, **then** drag handles show and the order is shared with everyone in the space; other sorts have no drag handles.
8. (decision 70) **Given** the Areas list, **when** it shows (Compact or Detailed), **then** the areas are in two independent columns without gaps (one column below ~600 px of list width, left group, divider, right group); with Manual I can drag an area into the other column at any position (also into an empty one, also across the divider), keyboard left/right change the column, and the column is kept for every member after a reload; other sorts fill the columns automatically; a new area goes to the end of the column with fewer areas (ties: left).
4. **Given** the view Compact, **when** the list shows, **then** each area is one row with title and the number of linked projects.
5. **Given** the view Detailed, **when** the list shows, **then** each area is a card with description, linked projects as chips with their deadline, up to 10 open tasks linked to the area directly (not through its projects; no checkboxes; by due date: overdue first, then upcoming, no due date last) and "+N more open tasks", and the numbers of linked documents and events; no progress indicator.
6. **Given** I change sort, direction or view, **when** I come back on this device, **then** they are restored.
7. **Given** there are no areas, **when** the list loads, **then** I see "No areas yet" with "New area" (editors and owners); loading fails, **then** "Couldn't load areas" with "Retry".

**Platform:** both · **Priority:** Must
**Notes:** Decisions 44, 45, 52. Backend change (items 15, 16, 20). Decision 70 (2026-12-29, c8): `column` per area, `POST /api/areas/:id/move { position?, column? }`.

**Web status:** done (2026-12-25): as PA-17 without the Deadline sort; cards with project chips; open: the same total-count gap.

### PA-19 Delete from the Resources list
**As an** editor or owner, **I want** to delete a document or folder straight from the Resources list, **so that** I can clear out a library without opening each item.

**Acceptance criteria**
1. **Given** I am an editor or owner in Resources (the root or any folder), **when** I open a document row's ⋯ menu, **then** I see "Delete" after "Archive".
2. **Given** I choose Delete on a document, **when** it succeeds, **then** the row leaves the list, the document is in the Trash and I see "Moved “<name>” to Trash" with "Undo", which restores it to its place.
3. **Given** I choose Delete on a folder card, **when** it succeeds, **then** the folder goes to the Trash with its contents (PA-13 c2) and I see "Moved “<name>” to Trash" with "Undo".
4. **Given** I am a viewer, **when** I look at Resources, **then** no row has a ⋯ menu, so there is no Delete.
5. **Given** the server refuses, **when** the error returns, **then** the row comes back and a toast names the reason.

**Platform:** both · **Priority:** Must
**Notes:** Decision 65. No API change (`DELETE /api/documents|folders/:id`, `POST …/restore`). Resources has no multi-select yet; when it gets one, Delete joins it.
**Web status:** done (2026-12-29): c1–c5; a folder goes at once with Undo like elsewhere (PA-13 c2 confirmation still open).

### PA-20 Delete from the Archive
**As an** editor or owner, **I want** to delete an archived entry from the Archive, **so that** things I no longer want to keep go to the Trash.

**Acceptance criteria**
1. **Given** I am an editor or owner in the Archive, **when** it lists entries, **then** every entry (project, area, folder, document, task, event, Inbox entry) has "Delete" next to "Unarchive".
2. **Given** I delete an entry, **when** it succeeds, **then** it leaves the Archive, is in the Trash and I see "Moved “<name>” to Trash" with "Undo", which brings it back to the Archive.
3. **Given** I restore the deleted entry from the Trash, **when** it succeeds, **then** it is still archived and shows in the Archive again (ADR-021).
4. **Given** I delete a folder, project or area, **when** I choose Delete, **then** the same confirmation applies as for deleting it elsewhere (PA-13 c1, c2).
5. **Given** I am a viewer, **when** I look at the Archive, **then** I see neither Unarchive nor Delete.

**Platform:** both · **Priority:** Must
**Notes:** Decision 66. No API change: the database allows trashing an archived row (`t1_archived` exempts `deleted_at`), the restore keeps `archived_at`, the Archive list leaves out trashed rows.
**Web status:** done (2026-12-29): c1–c3, c5; c4 follows PA-13: the app has no delete confirmation yet (deleted at once with Undo), so neither has the Archive.

### Could
- PA-14 Starter structure template for new spaces (example projects/areas/folders).
- PA-15 *(Moved to Won't, decision 44.)*
- PA-16 Project owner (responsible member).

### Won't (v1)
- Moving items between spaces.
- Folders inside projects or areas.
- Progress indicators for projects or areas (bars, "7/12 done"; was PA-15, decision 44).

---

## Epic: Capture & classify (decisions 57–64)

Design: `docs/architecture/capture-classify.md` (ADR-029 to ADR-039). Story ids CC-01 onwards.

### CC-01 Capture without choosing a type
**As an** editor or owner, **I want** to write down anything at once without deciding what it is, **so that** capturing never slows me down.

**Acceptance criteria**
1. **Given** I am an editor or owner, **when** I choose "Capture" (web: first entry of "New", shortcut `N`; mobile: first entry of the Add tab) or type in the quick-add row at the top of the Inbox, **then** a small form opens with Title and Text (plain text, no attachments) and focus in Title.
2. **Given** I typed a title or text, **when** I press Enter in the title (web) or "Save", **then** an Inbox entry is created in the active space's Inbox, appears at the top of the Inbox for everyone live, and the Inbox count grows.
3. **Given** both fields are empty or whitespace only, **when** I save, **then** nothing is created.
4. **Given** the text is longer than 10 000 characters, **when** I type or paste, **then** input stops at the limit and I see "Text is limited to 10 000 characters".
5. **Given** the entry has no title, **when** it is listed, **then** it shows the first line of its text, else "Untitled".
6. **Given** I am a viewer, **when** I look at the shell, **then** "Capture" is disabled like "New" (decision 55).
7. **Given** creation fails or I am offline, **when** I save, **then** my text stays in the form and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Backend change: kind `inbox` (`inbox_entries`, `POST /api/inbox-entries`). The quick-add shortcuts of the Inbox (`/doc`, `/event`) still create typed, unsent items.
*Shipped (web, 2026-12-29, PR 12):* "New → Capture" (`N`) opens a centred dialog (Title, optional Text, "Save · Enter"). The Inbox quick-add row does not open the form: Enter saves its text at once as a neutral entry (Shift+Enter also opens it); `/task`, `/event`, `/doc` still create typed, unsent items.

### CC-02 Share to Organizer as an Inbox entry
**As a** mobile user, **I want** to share a page or text into my Inbox without choosing a type, **so that** I keep it in two taps.

**Acceptance criteria**
1. **Given** I share a URL from another app, **when** I choose Organizer, **then** the sheet shows Title (prefilled with the page title, else the URL's host), Text (the shared text with the link on its own line) and Space (default: last used; spaces where I am a viewer are not offered).
2. **Given** I tap "Save", **when** it succeeds, **then** an Inbox entry is created with that title and text and the sheet closes with "Saved to Inbox".
3. **Given** I share plain text without a link, **when** the sheet opens, **then** Title is the first line (up to 200 characters) and Text the whole text (up to 10 000).
4. **Given** I am signed out, offline, or saving fails, **when** I tap "Save", **then** I see the messages of MB-07 (c4, c5) and the content stays while the sheet is open.

**Platform:** mobile · **Priority:** Should
**Notes:** Replaces the type choice of MB-07 (decision 57).

### CC-03 Set the type of an Inbox item
**As an** editor or owner, **I want** to turn an Inbox item into a document, task or event and fill in its fields while it stays in the Inbox, **so that** I can prepare it before filing it.

**Acceptance criteria**
1. **Given** an Inbox item, **when** I choose "Set type" (web: row menu or `T`; mobile: swipe or long-press), **then** I can pick Document, Task or Event (and Inbox entry for an item that has another type).
2. **Given** I pick a type the item never had, **when** it changes, **then** the title and text are carried over (Inbox entry text → description; description → document paragraphs), a task's due date becomes the date of an all-day event and an event's start date becomes a task's due date (decision 60), and the item's form opens in the Inbox.
3. **Given** the text is longer than 10 000 characters and becomes a description, **when** the type changes, **then** I see "The text was cut to 10 000 characters" and the full text stays in the earlier type.
4. **Given** I pick a type the item had before, **when** it changes, **then** its earlier values for that type come back unchanged (nothing is carried over).
5. **Given** a configured event, or a configured task with a due date, **when** I open Tasks, Agenda or the Calendar, **then** it is listed there with an "In Inbox" marker that opens the Inbox at the item, and it counts in the task counts; a configured task without a due date stays only in the Inbox.
6. **Given** someone changed the item since I opened it, **when** I set the type, **then** I see the conflict message and the type is not changed.
7. **Given** the item is archived, **when** I open its menu, **then** "Set type" is not offered.
8. **Given** I am a viewer, **when** I open an Inbox item, **then** no type actions are shown.
9. **Given** I make an item an event and it has no date to carry over, **when** the type changes, **then** it becomes an all-day event on today (my device's zone) with the "In Inbox" marker; an empty title becomes the first line of the text, else "Untitled" (ADR-038, as CC-05 c6).

**Platform:** both · **Priority:** Must
**Notes:** Backend change: `POST /api/items/:id/kind`, live message `entity.kind_changed`.
*Shipped (web, 2026-12-29, PR 12):* "Set type" is the row button "Type ▾" (Task · T, Event · E, Document · D; Inbox entry for a typed item); in the Inbox panel the type is a row of tabs (Inbox entry · Task · Event · Document), choosing a tab is the type change. Several items: the selection bar's "Type" (`POST /api/items/kind-batch`, mixed kinds allowed; failures stay selected with their reason, one Undo for the rest). Not yet: the "In Inbox" markers (c5) and the type change outside the Inbox (PR 13).

### CC-04 Send an item to its home
**As an** editor or owner, **I want** to send a configured item to where it belongs, **so that** my Inbox empties as I decide.

**Acceptance criteria**
1. **Given** a configured item in the Inbox, **when** I choose "Send", **then** a task goes to Tasks, an event to the Calendar, and for a document I pick the Resources root (default) or a folder; the item leaves the Inbox, the count drops and I see "Sent to <place>" with "Undo" (back to the Inbox).
2. **Given** an Inbox entry without a type, **when** I look at its actions, **then** "Send" is disabled with "Set a type first".
3. **Given** I select several configured items, **when** I choose "Send", **then** each goes to its home; items that cannot be sent stay with the reason, the others are sent, and one "Undo" covers them.
4. **Given** the chosen folder was archived or deleted meanwhile, **when** I send, **then** I see "That folder is no longer available" and the document stays in the Inbox.
5. **Given** someone else sent or changed the type of the item, **when** the live update arrives, **then** my Inbox updates.

**Platform:** both · **Priority:** Must
**Notes:** Backend change: `POST /api/items/:id/send` and a batch route.
*Shipped (web, 2026-12-29, PR 12):* "Send" is the row button "Ready": a task or an event is filed at once with "Moved “…” to Tasks|Calendar" and Undo; a document's "Ready ▾" opens the place picker; an entry without a type has Ready disabled with "Choose a type first". The header's "File all ready · N" files every typed item (with documents: a dialog, "Same place for all" or one place per document); the selection bar's "Ready N" does the same for the selection.

### CC-05 Change the type of a filed item
**As an** editor or owner, **I want** to change a task into an event (or any type into another) after it was filed, **so that** I can fix a wrong choice without retyping.

**Acceptance criteria**
1. **Given** a document, task or event outside the Inbox, **when** I choose "Change type" in its menu, **then** I see "It will move back to the Inbox" and can pick the new type.
2. **Given** I confirm, **when** the change succeeds, **then** the item moves to the Inbox with its new type, its links, id and link URL stay the same, and I see "Moved to Inbox" with "Undo" (Undo changes the type back; the item stays in the Inbox until I send it again).
3. **Given** I have the item open (panel or document page), **when** anyone changes its type, **then** the screen switches to the new type in place; a document open in the editor closes its editing session after saving my last edits.
4. **Given** a task with a repeat rule or an event with exceptions changes type, **when** I change it back later, **then** the rule and exceptions are back.
5. **Given** the item is archived or in the trash, **when** I open its menu, **then** "Change type" is not offered.
6. **Given** I change an item to an event and it has no date, **when** the change succeeds, **then** it becomes an all-day event today (my device's time zone) and shows in the Calendar and Agenda marked "In Inbox" (ADR-038); an empty title becomes the first line of the text, else "Untitled".

**Platform:** both · **Priority:** Must
**Notes:** Activity: the Activity epic is not on this branch (it lives on `feat/activity`); when that branch merges, the Activity epic gets a "Type changed" entry (from → to) with Undo, offered only for the item's latest type change and only while the item is unchanged since; Undo changes the type back and the item stays in the Inbox (ADR-039, the same rule as completions).
*Shipped (web, 2026-12-29, PR 13):* the ⋯ menu of a filed task, event or document (list rows, panels, the document page) has "Change type ›" with "It will move back to the Inbox" and the other kinds (an event without a date shows "all-day <today>"; sends `today`); hidden for viewers and archived or trashed items. The toast "“…” is a <kind> now and moved to the Inbox" has Undo (only the old kind back; the item stays in the Inbox until it is sent, c2) and Open (its Inbox panel). An open panel or document page switches to the new kind in place, same URL; the document page first waits until collab saved the last edits (a change made there is not sent if they are not saved within 10 s: "Couldn’t save your last edits, so the type was not changed"). The list rows' ⋯ menus (Tasks view, project and area pages, Resources) have it too, first in the menu. Every toast that reports a move (also PR 12's Ready, File all ready, batch Ready, Link & file, Move to… and a drop onto a folder) has Undo and Open; batch toasts have Open only when every item went to one place. Configured, unsent items carry an "In Inbox" pill in Tasks, Agenda, Calendar and the project and area pages that opens their Inbox panel. The Activity entry is PR 14.

### CC-06 One link for an item whatever its type
**As a** member, **I want** links to an item to keep working when its type changes, **so that** nothing I shared breaks.

**Acceptance criteria**
1. **Given** a copied link to an item, **when** its type changed since, **then** opening the link shows the item in its current type.
2. **Given** a document links to the item (`[[…]]`), **when** its type changed, **then** the chip shows the new type icon and title.
3. **Given** the item is linked to projects and areas, **when** its type changes, **then** the links stay.
4. **Given** a document linked from a folder becomes a task, **when** I open that folder, **then** the link is not shown (a folder links documents only); it shows again if the item becomes a document in Resources again.
5. **Given** an item linked to a project or area becomes an Inbox entry, **when** I open that project or area, **then** it is listed in the group "Inbox", marked "In Inbox", and the marker opens the Inbox at the item (decision 63): on a project under the "Inbox" filter (and All), on an area in the "Inbox · N" strip (decision 64). *Amended 2026-12-29 (decision 68):* inside that strip or group the rows carry no marker and open the Inbox panel on a tap anywhere.

**Platform:** both · **Priority:** Must
**Notes:** Criterion 4 follows ADR-036; criterion 5 is decisions 63 and 64 (UI decisions, not part of ADR-036).
*Shipped (web, 2026-12-29, PR 13):* `/s/:spaceId/items/:id` opens any kind (resolved with `POST /api/items/resolve`) and an old kind URL redirects when the kind differs; the project page filters All / Inbox / Tasks / Documents / Events with counts, the area page shows an "Inbox · N" strip (only when N > 0, can be hidden). Not yet: the `[[…]]` chip (c2), since the web has no `[[…]]` links yet (DC-11).

### CC-07 Create a project or area from an item
**As an** editor or owner, **I want** to turn an idea into a new project or area, **so that** the work can grow from it.

**Acceptance criteria**
1. **Given** any item, **when** I choose "Create project from this" or "Create area from this", **then** the project or area form opens with the item's title.
2. **Given** I confirm, **when** it is created, **then** the new project or area is linked to the item, its page opens, and the item keeps its type, place and content.
3. **Given** the item is an Inbox entry, **when** I confirm, **then** it first becomes a document (carry-over, decision 60) and stays in the Inbox.
4. **Given** I later delete the project or area, **when** it goes to the trash, **then** the item stays and only the link is hidden.
5. **Given** creation fails, **when** the server returns an error, **then** nothing is created and I see "Couldn't create the project. Try again."

**Platform:** both · **Priority:** Must
*Shipped (web, 2026-12-29, PR 13):* "Create project from this…" and "Create area from this…" in the ⋯ menu of every item (Inbox rows and panels included): a dialog with Title, Description, and for a project Deadline and Areas (the shared multi-select picker: chips with ✕, a search field, a checklist that stays open); then the new page opens with "Created project “…”" and Open (no Undo). An untitled inbox entry's form starts with its first line. A failure keeps the dialog: "Couldn’t create the project. Try again." (or area).

### CC-08 History across types
**As a** member, **I want** an item's history to show every type it had, **so that** I can go back to an earlier form.

**Acceptance criteria**
1. **Given** an item that changed type, **when** I open Version history, **then** every version shows its type, and the change shows as "Type: Task → Event".
2. **Given** I restore a version of another type (editor or owner), **when** I confirm, **then** the item gets that type and those values and moves to the Inbox, with "Restored as <type> in the Inbox".
3. **Given** I restore a version of the same type, **when** I confirm, **then** it behaves as VH-03.
4. **Given** versions of different types, **when** I read the list, **then** they are numbered in one sequence for the item (ADR-035).

**Platform:** both · **Priority:** Must
**Notes:** A cross-type restore is one version with "Restored from version N"; in Activity (after `feat/activity` merges) it appears as "Type changed" (ADR-039).
*Shipped (web, 2026-12-29, PR 13):* task, event, document and Inbox entry history (`GET /api/items/:id/revisions`) lists every kind in one numbering ("Version N · <kind>" with its icon); a type change reads "Type: Task → Event"; a version of another kind offers "Restore as <kind>" (confirm "Restores as <kind> and moves it to the Inbox"), then "Restored as <kind> in the Inbox" with Open.

---

## Epic: Documents & co-editing

### DC-01 Open a document
**As a** member, **I want** to open a document and see its content quickly, **so that** I can read or edit it.

**Acceptance criteria**
1. **Given** I open a document (tree, area page, search, link), **when** it loads, **then** I see breadcrumbs, the title, presence avatars, the save status and the editor with the latest content.
2. **Given** the content is still loading, **when** I wait, **then** I see a skeleton in place of the editor and cannot type yet.
3. **Given** the document fails to load (API or collab server unavailable), **when** loading fails, **then** I see "Couldn't open this document" with "Retry".
4. **Given** the document is in trash, I have no access, or it no longer exists, **when** I open it, **then** I see the matching screen from NV-07.
5. **Given** the document is empty, **when** it opens, **then** the editor shows the placeholder "Type '/' for commands" (editors and owners) or "This document is empty" (viewers).

**Platform:** both · **Priority:** Must
**Web status:** not done: the document page (`/s/:spaceId/documents/:id`) with breadcrumb, title, presence avatars, connection indicator and the editor; "Couldn’t open this document" with Retry; the placeholders "Type '/' for commands" / "This document is empty"; the ON-05 screens (2026-12-25); open: the skeleton (the editor waits for the first sync without one), opening from search and the tree (step 7).

### DC-02 Edit the document title
**As an** editor or owner, **I want** to change a document's title, **so that** it is easy to find.

**Acceptance criteria**
1. **Given** I am an editor or owner, **when** I click the title, **then** I can edit it; Enter moves the cursor into the first block.
2. **Given** I leave the title empty, **when** I save, **then** it is saved empty and shown as "Untitled" (greyed) in the title, tree, breadcrumbs and search.
3. **Given** I type more than 200 characters, **when** I type, **then** input stops at the limit.
4. **Given** I change the title, **when** the save succeeds, **then** all members see the new title live in the tree, breadcrumbs and in other open copies of the document.
5. **Given** another member changed the title after I started editing, **when** I save, **then** I see the conflict choice "Keep theirs / Use mine".
6. **Given** I am a viewer, **when** I click the title, **then** it is not editable.
7. **Given** the save fails, **when** the server returns an error, **then** my text stays and I see "Couldn't save the title. Try again."

**Platform:** both · **Priority:** Must
**Notes:** The title is document metadata (versioned, field-level conflicts), not part of the co-edited text.
**Web status:** not done: title saved on blur or Enter (Esc reverts), empty saved and shown as "Untitled", 200-character limit, viewers read only, "Couldn’t save the title. Try again." (2026-12-25); open: Enter moving into the first block, c5 "Keep theirs / Use mine" (a 409 shows a toast and the current title).

### DC-03 Block editing
**As an** editor or owner, **I want** to write with blocks, **so that** I can structure notes with headings, lists and toggles.

**Acceptance criteria**
1. **Given** I am in the editor, **when** I type "/", **then** a menu offers: Paragraph, Heading 1–3, Bulleted list, Numbered list, Checklist, Toggle, Quote, Code, Divider, Image (by URL), Link to item; typing filters the menu, Enter inserts, Esc closes.
2. **Given** I type a markdown shortcut ("# ", "## ", "- ", "1. ", "[] ", "> ", "```"), **when** I press space or Enter, **then** the block converts to the matching type.
3. **Given** I select text, **when** the formatting toolbar appears, **then** I can apply bold, italic, underline, strikethrough, inline code and a web link.
4. **Given** I drag a block by its handle, **when** I drop it, **then** it moves to the new position (nested blocks move with it).
5. **Given** I click a toggle's arrow, **when** it opens or closes, **then** its children show or hide; the open state is mine only, not shared.
6. **Given** I tick a checklist item, **when** it is checked, **then** it is struck through, and others see it live.
7. **Given** I insert an image by URL, **when** the URL loads, **then** the image shows; if it fails to load, a placeholder "Image couldn't be loaded" with the URL is shown. There is no file upload.
8. **Given** I press Undo / Redo (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z or toolbar), **when** others also edited, **then** only my own changes are undone or redone.
9. **Given** I paste rich text or markdown, **when** it is pasted, **then** headings, lists, links and formatting are kept as blocks.

**Platform:** both · **Priority:** Must
**Notes:** Decided: no image/file upload in v1 (images by external URL only). Mobile toolbar details in Mobile specifics.
**Web status:** not done: slash menu with Paragraph, Heading 1–3, Bullet, Numbered and Check lists, Quote, Code block, Table, Divider; markdown shortcuts, formatting toolbar (bold, italic, strikethrough, inline code, link, text colour), drag handle, own-change undo (Yjs), rich paste (2026-12-25); decided for step 6: no Toggle, no underline, no images (pasting or dropping a file shows "Images are coming later"); open: Toggle, Image by URL, Link to item.

### DC-04 Real-time co-editing
**As a** member, **I want** to edit a document together with others at the same time, **so that** we don't overwrite each other.

**Acceptance criteria**
1. **Given** two editors have the same document open, **when** one types, **then** the other sees the change within about a second, without reloading.
2. **Given** two editors change the same paragraph at the same time, **when** both edits arrive, **then** both are merged and nobody sees a conflict dialog.
3. **Given** I open a document others are editing, **when** it loads, **then** I see their latest changes, including ones not yet in a checkpoint.
4. **Given** I have the same document open in two of my own tabs or devices, **when** I type in one, **then** the other updates live.
5. **Given** someone deletes a block I am typing in, **when** both changes merge, **then** the editor stays usable and my cursor moves to a nearby block.

**Platform:** both · **Priority:** Must
**Web status:** done (2026-12-25): Yjs over Hocuspocus; two editors against a real local collab server converge (integration test).

### DC-05 Presence and remote cursors
**As a** member, **I want** to see who else is in the document and where they are working, **so that** we don't get in each other's way.

**Acceptance criteria**
1. **Given** other people have the document open, **when** I look at the header, **then** I see their avatars (up to 5, then "+N"); hovering or tapping an avatar shows the name and role.
2. **Given** another person's cursor is in the text, **when** I look at the editor, **then** I see their caret and selection in their colour; each person keeps the same colour in this document.
3. **Given** a remote cursor is still, **when** it doesn't move, **then** only the coloured caret shows; the name label appears while that person moves or types, and when I hover the caret, then fades out.
4. **Given** a person closes the document or loses connection, **when** the presence updates, **then** their avatar and cursor disappear within a few seconds.
5. **Given** a viewer has the document open, **when** I look at the header, **then** I see their avatar too; viewers have no caret in the text.
6. **Given** I open the document in two tabs, **when** others look at the header, **then** they see my avatar once.

**Platform:** both · **Priority:** Must
**Web status:** not done: avatars (5, then "+N", once per user), carets and selections in the member's colour, the name label on move and hover only (2026-12-25); open: the role in the avatar tooltip.

### DC-06 View-only mode for viewers
**As a** viewer, **I want** to read a document and follow live edits, **so that** I stay up to date without being able to change it.

**Acceptance criteria**
1. **Given** I am a viewer, **when** I open a document, **then** I see a "View only" badge in the header, and the editor shows no "/" menu, formatting toolbar or drag handles.
2. **Given** I try to type, paste or drop content, **when** I do it, **then** nothing changes.
3. **Given** others edit the document, **when** their changes arrive, **then** I see them live.
4. **Given** I select text, **when** I copy, **then** copying works.
5. **Given** I toggle a toggle block or a checklist, **when** I click it, **then** toggles open or close for me only; checklists don't change.

**Platform:** both · **Priority:** Must
**Web status:** done (2026-12-25): "View only" badge, read-only editor without slash menu, toolbar or handle, live updates.

### DC-07 Save status
**As an** editor, **I want** to see whether my changes are saved, **so that** I can trust the document and don't lose work.

**Acceptance criteria**
1. **Given** I type, **when** my changes are being sent, **then** the header shows "Saving…".
2. **Given** the server has my changes, **when** sending finishes, **then** the header shows "Saved".
3. **Given** the connection to the collab server is lost, **when** I keep typing, **then** the header shows "Not saved — reconnecting", my changes stay in the editor, and they are sent automatically after reconnecting.
4. **Given** I have unsent changes, **when** I close the tab, reload or navigate away (web), **then** the browser asks me to confirm leaving.
5. **Given** I have unsent changes on mobile, **when** I go back from the document, **then** I see "Your latest changes aren't saved yet. Leave anyway?".
6. **Given** reconnecting fails for longer than 30 seconds, **when** I look at the header, **then** I see "Offline — changes will be saved when you're back online" (see Connection & errors).

**Platform:** both · **Priority:** Must
**Notes:** Offline editing is not a v1 goal; unsent changes live only in the open editor and are lost if the tab is closed.
**Web status:** not done: the connection indicator (Connected / Reconnecting / Offline after 30 s or no network; edits stay in the local Yjs document and are sent on reconnect) (2026-12-25); "Saving…" / "Saved" in the header (a title save or edits the server has not confirmed) (2026-12-25, step 7); the leave confirmation ("You have unsent changes. Leave anyway?" inside the app, `beforeunload` for the tab) while a title save or editor changes are unconfirmed (2026-12-25, B3).

### DC-08 Access changes while a document is open
**As a** member, **I want** the open document to follow changes to my access or to the document itself, **so that** I never edit something I'm no longer allowed to.

**Acceptance criteria**
1. **Given** my role changes from editor to viewer, **when** the change arrives, **then** the editor switches to view-only mode at once and I see "Your role changed to Viewer"; unsent changes are discarded with a warning.
2. **Given** my role changes from viewer to editor, **when** the change arrives, **then** I can start editing without reloading.
3. **Given** I am removed from the space or the space is deleted, **when** it happens, **then** the document closes and I see the screen from SP-07 / NV-02.
4. **Given** the document or its parent area is moved to trash, **when** it happens, **then** the editing session ends and I see "This item is in the trash".
5. **Given** the document is moved to another area, **when** it happens, **then** the breadcrumbs update and editing continues.
6. **Given** I have the document open, **when** another user tries to restore an older version of its text, **then** their restore is blocked (Version history) and my editing is not interrupted.

**Platform:** both · **Priority:** Must
**Notes:** Depends on Live updates (access_revoked) and the collab server closing connections on access revoke.
**Web status:** not done: a viewer downgrade or an archive makes the editor read only; access loss closes the session and shows the no-access screen; a restore by someone else is refused while I am connected (2026-12-25); open: the "Your role changed" texts, the in-trash screen on a live trash (the no-access screen is shown).

### DC-09 Document menu and "Save version"
**As a** member, **I want** a menu with the actions for a document, **so that** I can manage it from one place.

**Acceptance criteria**
1. **Given** I am an editor or owner, **when** I open the "…" menu, **then** I see Move to…, Copy link, Save version, Version history, Delete.
2. **Given** I am a viewer, **when** I open the menu, **then** I see only Copy link and Version history.
3. **Given** I choose "Save version", **when** a checkpoint is created, **then** I see "Version saved".
4. **Given** nothing changed since the last checkpoint, **when** I choose "Save version", **then** I see "No changes since the last version" and no new version is created.
5. **Given** saving a version fails, **when** the server returns an error, **then** I see "Couldn't save a version. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Move to… is PA-08; Version history is its own epic.
**Web status:** not done: menu Version history, Save version, Copy link, Archive, Delete (viewers: Copy link and Version history); "Version saved", "No changes since the last version", "Couldn’t save a version. Try again." (2026-12-25); open: Move to….

### DC-10 Delete a document
**As an** editor or owner, **I want** to delete a document, **so that** it goes away, with a chance to undo.

**Acceptance criteria**
1. **Given** I choose "Delete", **when** I confirm "Move <title> to trash? It can be restored for 30 days.", **then** the document goes to trash, I return to its area, and I see "<title> moved to trash" with "Undo".
2. **Given** I press "Undo", **when** the restore succeeds, **then** the document is back in its place and order.
3. **Given** others have the document open, **when** it is deleted, **then** they see "This item is in the trash" (DC-08).
4. **Given** I am a viewer, **when** I open the menu, **then** "Delete" is not shown.
5. **Given** deletion fails, **when** the server returns an error, **then** I stay in the document and see "Couldn't delete <title>."

**Platform:** both · **Priority:** Must
**Web status:** not done: Delete to the Trash with "Document moved to Trash" and Undo, back to where it was opened from; viewers have no Delete; "Couldn’t delete this document." (2026-12-25); open: the confirmation and the title in the texts.

### DC-11 Links to other documents and items
**As an** editor or owner, **I want** to link to other documents, tasks, events and areas inside a document, **so that** related notes are connected.

**Acceptance criteria**
1. **Given** I type "[[" or choose "Link to item" in the "/" menu, **when** I type at least 1 character, **then** I see suggestions from my spaces (titles of documents, areas, tasks, events) with type icon and area path; the current space is listed first.
2. **Given** I choose a suggestion, **when** it is inserted, **then** an inline link chip shows the item's type icon and current title.
3. **Given** I click the link chip, **when** I have access, **then** the item opens (switching space if needed).
4. **Given** the linked item is renamed, **when** I or anyone views the document, **then** the chip shows the new title.
5. **Given** the linked item is in trash, **when** the document is shown, **then** the chip is struck through with the tooltip "In trash"; clicking it shows the in-trash screen.
6. **Given** the linked item was purged, **when** the document is shown, **then** the chip shows "Deleted item" and is not clickable.
7. **Given** the reader has no access to the linked item's space, **when** the document is shown, **then** the chip shows "No access" without the title.
8. **Given** no suggestions match, **when** I type, **then** I see "No matching items"; Esc cancels and leaves the typed text.
9. **Given** I am a viewer, **when** I see a link chip, **then** I can click it but not insert or remove links.

**Platform:** both · **Priority:** Must
**Notes:** Decided: Must in v1. Suggestions use the new search route (decision 9). **Backend need:** a way to resolve many item ids to current title / type / status (trashed, purged, no access) in one request; to check against the API.
**Web status:** not done: open (no link chips or `[[` yet; the document's project and area links use the link editor).

### Could
- DC-12 Comments on blocks.
- DC-13 @mentions of members.
- DC-14 Export to Markdown or PDF.
- DC-15 Table of contents from headings.
- DC-16 Document templates.
- DC-17 Image upload (own file storage).

### Won't (v1)
- Image and file upload (images by external URL only).
- Offline editing.

---

## Epic: Tasks

### TK-01 Quick add a task
**As an** editor or owner, **I want** to add tasks quickly by typing a title, **so that** I can capture to-dos without filling in a form.

**Acceptance criteria**
1. **Given** I am an editor or owner, **when** I click "Add task" at the end of Inbox, a folder, a project or area page, or the "Tasks" view, **then** an input appears with focus.
2. **Given** I type a title and press Enter, **when** the task is created, **then** it appears at the end of the list with status To do, no assignee and no due date, and the input stays open for the next task.
3. **Given** I add a task from the "Tasks" view, **when** it is created, **then** its home is Inbox; if exactly one project or area is selected in the filter, it is created in the Resources root and linked to it.
   *Superseded 2026-12-28 (decision 58):* a task added from the Tasks view goes to Tasks (linked when one project or area is selected); "Add task" at the end of the Inbox creates a configured, unsent task; folders have no "Add task".
4. **Given** the input is empty or whitespace only, **when** I press Enter, **then** nothing is created; Esc or clicking away closes the input.
5. **Given** I type more than 200 characters, **when** I type, **then** input stops at the limit.
6. **Given** a quick filter is active (e.g. "Assigned to me" or "Today"), **when** I add a task, **then** it gets the matching value (assignee = me, due date = today) so it stays visible.
7. **Given** the folder, project or area was archived or deleted meanwhile, **when** I press Enter, **then** I see "<name> is no longer available" and nothing is created.
8. **Given** creation fails or I am offline, **when** I press Enter, **then** my text stays in the input and I see "Couldn't add the task. Try again."
9. **Given** I am a viewer, **when** I look at a list, **then** "Add task" is not shown.

**Platform:** both · **Priority:** Must
**Notes:** NV-06 "New → Task" opens the same input; placement follows NV-06 criterion 2.

**Web status:** not done: the shared "+ Add task" row on Tasks and the project and area pages (Enter creates and keeps the row, Shift+Enter or "Open" opens the panel, optimistic with rollback; project/area: Resources and linked; Tasks with Today: due today) and New → Task / `N` (empty panel, created on the first title) (2026-12-25); open: the Inbox and folders, c3 with one project or area filter (no such filter yet), c6 "Assigned to me", c7 and c8 texts (the generic "Couldn’t update. Try again"), a new task is shown at the top until the refetch.

### TK-02 Task details
**As a** member, **I want** to open a task and see all its details, **so that** I can understand and update it.

**Acceptance criteria**
1. **Given** I click a task in any list, **when** it opens, **then** on the web an overlay sheet shows it over the list (the list stays visible); on mobile a full screen opens without the tab bar (NV-08).
2. **Given** the task is open, **when** it loads, **then** I see title, status, assignee, due date, repeat (TK-09), description, home (breadcrumbs), "Linked to" with every linked project (▸) and area (◆) and "+ Link" (PA-07, PA-09), "Created by <name> on <date>" and "Updated <relative time>", and a "…" menu with Move to…, Copy link, Version history, Delete.
3. **Given** I am a viewer, **when** I open a task, **then** all fields are read only and the menu shows only Copy link and Version history.
4. **Given** someone else changes a field, **when** the live update arrives, **then** the field updates in the open panel unless I am editing that field right now (then Live updates & conflicts applies).
5. **Given** the task's URL is opened directly, **when** it loads on the web, **then** its area list (or the "Tasks" view) opens with the panel for the task.
6. **Given** the task fails to load, **when** I open it, **then** I see "Couldn't load this task" with "Retry"; trash / no access / not found use NV-07.
7. **Given** the panel is open on the web, **when** I press Esc or the close button, **then** it closes and the list keeps its scroll position.

**Platform:** both · **Priority:** Must

**Web status:** not done: the panel beside the list (≥ 1024 px; full width with "‹ Back" below), own URL under Tasks / project / area, direct link, Esc and close, title, status, assignee, due date, repeat, description, linked projects and areas, created / updated, menu Copy link / Archive / Delete, viewers read only, live updates that spare a focused field, not found / no access / in trash texts (2026-12-25); open: home breadcrumbs, Move to…, Version history, relative "Updated" time.

### TK-03 Change task status
**As an** editor or owner, **I want** to change a task's status quickly, **so that** everyone sees progress.

**Acceptance criteria**
1. **Given** a task in To do or In progress, **when** I click its checkbox in a list, **then** it becomes Done and its title is struck through.
2. **Given** a Done task, **when** I click its checkbox, **then** it goes back to To do.
3. **Given** I open the status menu (list or details), **when** I choose To do, In progress or Done, **then** the status changes; In progress shows a distinct half-filled icon.
4. **Given** "Hide done" is on, **when** I mark a task Done, **then** it stays visible for about 3 seconds with "Undo", then disappears from the list.
5. **Given** the change is saved, **when** other members look at the task, **then** they see the new status live.
6. **Given** someone else changed the status a moment before me, **when** my change arrives, **then** I see the conflict choice (Live updates & conflicts).
7. **Given** saving fails, **when** the server returns an error, **then** the previous status comes back and I see "Couldn't update the status."
8. **Given** I am a viewer, **when** I click the checkbox, **then** nothing changes.

**Platform:** both · **Priority:** Must

**Web status:** not done: the checkbox (done / not done, optimistic, Undo 5 s), also on linked tasks of project and area pages; In progress from the panel's status menu and the row menu (2026-12-25); open: the half-filled In progress icon, c4 (3 s stay with Hide done), c6 conflict choice (a 409 shows the toast instead).

### TK-04 Assign a task
**As an** editor or owner, **I want** to assign a task to a member or leave it unassigned, **so that** it is clear who does it.

**Acceptance criteria**
1. **Given** I open the assignee picker, **when** it opens, **then** I see "Unassigned", me first ("Me"), then the other members alphabetically with avatars, and a search field.
2. **Given** I choose a member, **when** the change is saved, **then** their avatar shows on the task in lists and details for everyone.
3. **Given** I choose "Unassigned", **when** saved, **then** the task shows no avatar.
4. **Given** the assignee has left or was removed from the space, **when** I look at the task, **then** I see their name greyed with "(former member)", and they are not offered in the picker.
5. **Given** the space is my personal space, **when** I open the picker, **then** it offers only "Me" and "Unassigned".
6. **Given** the member I picked is removed at the same moment, **when** the server rejects the change, **then** I see "<name> is no longer a member" and the old assignee stays.
7. **Given** someone else changed the assignee a moment before me, **when** my change arrives, **then** I see the conflict choice.
8. **Given** I am a viewer, **when** I look at the assignee, **then** I can't open the picker.

**Platform:** both · **Priority:** Must

**Web status:** not done: assignee select in the panel (Unassigned and the members; a former member shown as "Former member") (2026-12-25); open: "Me" first, avatars and search, c6 text.

### TK-05 Due date
**As an** editor or owner, **I want** to give a task a due date, **so that** I know what's urgent.

**Acceptance criteria**
1. **Given** I open the due date picker, **when** it opens, **then** I see shortcuts Today, Tomorrow, Next week, a calendar, and "Clear".
2. **Given** I choose a date, **when** saved, **then** the task shows the date ("Today", "Tomorrow", weekday names for the next 6 days, otherwise e.g. "12 Jan"; with the year if not this year).
3. **Given** a task is not Done and its due date is before today (in my time zone), **when** I look at it, **then** the date is shown in red as overdue.
4. **Given** a task is not Done and due today, **when** I look at it, **then** the date is highlighted as "Today".
5. **Given** a task is Done, **when** I look at it, **then** its date has no overdue or today highlight.
6. **Given** I choose "Clear", **when** saved, **then** the task has no due date.
7. **Given** someone else changed the due date a moment before me, **when** my change arrives, **then** I see the conflict choice.
8. **Given** I am a viewer, **when** I look at the date, **then** I can't open the picker.

**Platform:** both · **Priority:** Must
**Notes:** Decided: due date is a date only, no time. Overdue starts the day after the due date in the viewer's time zone. To verify: the backend stores a date (not a timestamp).

**Web status:** not done: a date field in the panel, saved at once, empty clears (2026-12-25); open: the shortcuts (Today, Tomorrow, Next week) and the Today highlight in the panel.

**Note (2026-12-30, overdue reschedule; c1 on the web):** the task date picker has the quick choices on top: Today, Tomorrow, Next week (the next Week start day strictly after today; on that day itself a week later), each with its date, then the calendar, then "No date" (c1's "Clear"). The red "overdue" next to the Due field of the task panel is a button ("Overdue since Tue 29 Dec, reschedule") that opens that picker; the Agenda's Overdue rows (the date) and the Tasks rows ("Overdue", then the date) have the same button with the picker as a popover (editors and owners; viewers see the text). A choice from the picker saves at once (PATCH `dueDate` with `baseVersion`, conflicts as usual) with the toast "Moved to Tomorrow" ("Moved to Today", "Moved to Mon 4 Jan", "Due date removed") whose Undo PATCHes the previous date with the version the move produced; a date typed into the field saves quietly as before. A routine's due date moves the same way: only `dueDate` is sent, its rule and start are untouched. No API change.

### TK-06 Edit task title and description
**As an** editor or owner, **I want** to edit a task's title and description, **so that** the task says exactly what to do.

**Acceptance criteria**
1. **Given** I click the title in the details (or double-click it in a list on the web), **when** I edit and confirm with Enter or by clicking away, **then** the new title is saved and shown everywhere live.
2. **Given** I clear the title, **when** I confirm, **then** the old title comes back with "Title can't be empty".
3. **Given** I click the description, **when** I type multi-line plain text and click away, **then** it is saved; links in it are clickable.
4. **Given** the description is empty, **when** I look at the details, **then** I see the placeholder "Add a description" (editors and owners) or nothing (viewers).
5. **Given** another member edits the description while I edit the title, **when** both are saved, **then** both changes are kept (different fields merge).
6. **Given** another member saved the same field after I started editing it, **when** I save, **then** I see the conflict choice "Keep theirs / Use mine" with both texts.
7. **Given** saving fails, **when** the server returns an error, **then** my text stays and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Notes:** The description is not co-edited in real time (only documents are). Description: plain text, at most 10 000 characters (answered: para-model.md b.2).

**Web status:** not done: title saved on blur or Enter (Esc reverts, empty refused with "A title is required"), description autosaved 1 s after typing and on blur with "Saving…" / "Saved", URLs clickable, placeholder "Add a description" (2026-12-25); a failed or conflicting title or description save keeps the typed text with "Not saved — Retry" and "Use theirs" (2026-12-25, B4); open: double-click edit in lists, the full c6 "Keep theirs / Use mine" dialog.

### TK-07 Space-wide "Tasks" view
**As a** member, **I want** to see all tasks of the space in one list with filters, **so that** I can plan my work across areas.

**Acceptance criteria**
1. **Given** I open "Tasks", **when** it loads, **then** I see all tasks of the active space (not in trash), grouped by status (To do, In progress, Done), each with checkbox, title, home path, assignee and due date, sorted by due date inside each group (earliest first, tasks without a date last).
2. **Given** I use the quick filters "Overdue", "Today" or "Assigned to me", **when** one is selected, **then** the list shows only matching tasks; I can combine one quick filter with the other filters.
3. **Given** I open "Filters", **when** I set status (multi-select), assignee (members, Unassigned, former members), due date (overdue / today / this week / no date / range) and project / area (linked tasks) or folder (including subfolders), **then** the list updates and the active filters show as removable chips with "Clear all".
4. **Given** "Hide done" is on (the default), **when** the list shows, **then** the Done group is hidden; turning it off shows the Done group.
5. **Given** I open the sort menu, **when** I choose Due date (default), Title, Recently updated or Date created, **then** the tasks are reordered inside each status group (the server sorts by status first, then by the chosen sort); a direction toggle (Soonest / Latest, A–Z / Z–A, Newest / Oldest) is shown; tasks without a due date are last in both Due date directions; manual drag-and-drop is not available in this view.
6. **Given** the list is long, **when** I scroll to the end, **then** the next 100 tasks load.
7. **Given** there are no tasks at all, **when** the view loads, **then** I see "No tasks yet" with "Add task" (editors and owners).
8. **Given** filters match nothing, **when** the view loads, **then** I see "No tasks match these filters" with "Clear filters".
9. **Given** tasks change elsewhere, **when** live updates arrive, **then** the list updates (a task that no longer matches the filters leaves the list).
10. **Given** I come back to "Tasks" in this space on this device, **when** it opens, **then** my last filters, sort and "Hide done" are restored.
11. **Given** the view fails to load, **when** I open it, **then** I see "Couldn't load tasks" with "Retry".
12. **Given** I choose the view Compact or With descriptions, **when** it applies, **then** Compact shows one line per task and With descriptions adds up to 2 lines of the description under the title (cut with an ellipsis); the view is restored with the other settings (c10).

**Platform:** both · **Priority:** Must
**Notes:** Filters and sorting must be supported by the tasks list API (check: filter by status, assignee, due range, area subtree; sort; cursor pagination). Decisions 47, 51: no Manual sort (decision 20; manual order lives in folders, projects and areas). Backend change (items 15, 18): `sort=updated`, status as the first sort key and in the cursor.

**Web status:** not done: status groups (also across pages), sort and direction, Overdue / Today / Assigned to me, Hide done, Compact / With descriptions; rows show the linked project and area chips (the home only when none) and "With descriptions" up to 2 lines of the description (2026-12-25: `description` and `links` added to the list entry); rows open the task panel and have the To do / In progress menu (2026-12-25); open: the Filters panel (c3), c7–c8 texts.

### TK-08 Delete a task
**As an** editor or owner, **I want** to delete a task, **so that** lists stay clean, with a chance to undo.

**Acceptance criteria**
1. **Given** I choose "Delete" (task menu, or Delete/Backspace on a selected task on the web), **when** I do it, **then** the task goes to trash without a confirmation and I see "Task moved to trash" with "Undo".
2. **Given** I press "Undo", **when** the restore succeeds, **then** the task is back in its place and order.
3. **Given** someone else has the task open, **when** it is deleted, **then** their panel shows "This item is in the trash".
4. **Given** I am a viewer, **when** I open the menu, **then** "Delete" is not shown.
5. **Given** deletion fails, **when** the server returns an error, **then** the task stays and I see "Couldn't delete the task."

**Platform:** both · **Priority:** Must

**Web status:** not done: Delete in the panel's menu (to the Trash, "Task moved to Trash" with Undo) (2026-12-25); open: Delete/Backspace on a selected row, c5 text.

### TK-09 Create a routine (repeating task)
**As an** editor or owner, **I want** to give a task a repeat rule, **so that** recurring work comes back by itself.

**Acceptance criteria**
1. **Given** I choose "Repeat" in task details, **when** the repeat editor opens (mobile: a pushed screen without the tab bar; web: a popover), **then** I can set Frequency: None / Daily / Weekly (choose weekdays) / Monthly ("On day N" or "On the Nth <weekday>", 1st–4th or last) / Yearly (date) / Custom (every N days, weeks, months or years); Ends: Never / On date / After N times; and "After you mark it Done, next due date": By schedule (default) / From completion / Ask me.
2. **Given** I change any option, **when** the editor updates, **then** a summary line shows the rule and the next due date (e.g. "Every Mon, Wed · next Wed 24 Dec").
3. **Given** a repeat rule is set, **when** I save, **then** the task shows a repeat icon and a short rule text (e.g. "Every Mon, Wed") and is listed in Resources › Routines (all tasks with a repeat rule).
4. **Given** a repeat rule needs a first due date, **when** none is set, **then** the first date by the rule from today is used.
5. **Given** I choose Frequency "None" (Stop repeating), **when** I save, **then** the task becomes a normal task keeping its current due date.
6. **Given** "After N times" with N < 1, "On date" before the first due date, Custom with N < 1, or Weekly with no weekday, **when** I try to save, **then** saving is blocked with a clear message.
7. **Given** another member changed the rule at the same time, **when** my change arrives, **then** I see the conflict choice.
8. **Given** I am a viewer, **when** I look at the task, **then** I see the rule but can't change it.
9. **Given** saving fails, **when** the server returns an error, **then** the editor keeps my choices and shows "Couldn't save the repeat rule."

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 21: routines). Editor per decisions 48 and 54: one editor for events and routines, no backend change; "On the Nth <weekday>" is supported for routines by `@organizer/rules` (`byNthDay`) and `is_valid_rrule`.

**Web status:** not done: the repeat editor inside the panel (None, Daily, Weekly with weekdays, Monthly on day N / on the Nth weekday, Yearly, Custom; By schedule / From completion / Ask me; Never / On date / After N times; the next 3 due dates), applied in one PATCH, Back discards; invalid choices disable Done (2026-12-25); open: Resources › Routines, c9 (an error shows the generic toast and the editor closes). Repeat preview by mode (2026-12-25): By schedule shows the schedule dates, From completion the dates counted as if completed today, Ask me the caption "You’ll pick each next date".

### TK-10 Complete a routine
**As an** editor or owner, **I want** completing a routine to schedule the next one, **so that** I don't recreate it by hand.

**Acceptance criteria**
1. **Given** a routine set to By schedule, **when** I mark it Done, **then** the completion is logged, the task returns to To do with the next due date after the previous one by the rule, and I see "Next: <date>" with "Undo".
2. **Given** a routine set to From completion date, **when** I mark it Done, **then** the next due date is counted from today (e.g. "every 7 days" → today + 7).
3. **Given** a routine set to Ask me, **when** I mark it Done, **then** a date picker opens with the scheduled date preselected and shortcuts Today+N and "No date"; closing it uses the scheduled date.
4. **Given** the rule's end is reached (on date / after N times), **when** I mark it Done, **then** the task stays Done and stops repeating.
5. **Given** I edit the next due date by hand, **when** I save, **then** later occurrences continue from the rule (By schedule) or from completion (From completion date).
6. **Given** I press "Undo" after completing, **when** it succeeds, **then** the log entry is removed and the previous due date and status return.
7. **Given** completion fails, **when** the server returns an error, **then** nothing changes and I see "Couldn't complete the task."

**Platform:** both · **Priority:** Must

**Web status:** done (2026-12-25): the checkbox completes a routine at once (By schedule, From completion) or after the date picker ("Ask me"); Undo undoes the completion.

### TK-11 Routine completion history
**As a** member, **I want** to see when a routine was done, **so that** I can check consistency.

**Acceptance criteria**
1. **Given** I open a routine, **when** the details load, **then** I see "History" with the last completions (date, completed by), newest first, and "Show more" for older ones.
2. **Given** the routine was never completed, **when** I open History, **then** I see "Not completed yet".
3. **Given** someone completes the routine, **when** the live update arrives, **then** the new entry appears.

**Platform:** both · **Priority:** Must
**Web status:** not done: open: 1–3 (no completion history in the panel; the API route `GET /api/tasks/:id/completions` exists) (2026-12-25, `docs/web-gaps.md`).
**Note (2026-12-30, "Ask me" choices; completes TK-10 c3 on the web):** completing an "Ask me" routine opens the "Next due date" sheet with a radio list, each choice with the date it gives: "By schedule · <date>" (default; `nextDueDate` omitted, the API's by_schedule date), "From completion · <date>" (one rule step from today's device date, `@organizer/rules` `nextFromCompletion`, sent as `nextDueDate`), "Pick a date" (the app date picker, decision 71, sent as `nextDueDate`) and "No date" (`nextDueDate: null`). Dates are computed on the client with the API's own functions (`nextAfter`, `nextFromCompletion`, `endsWithCompletion`); identical dates are both shown. When this completion ends the routine (COUNT reached or UNTIL passed) the hints say "ends the routine" and the API's routine-end applies whatever is chosen. No API change.

### Could
- TK-12 Subtasks.
- TK-13 Priority.
- TK-14 Labels.
- TK-15 Bulk actions (select several tasks, change status / assignee / due date).
- TK-16 Push reminders for due dates.

### Won't (v1)
- Custom statuses.
- Task dependencies.

---

## Epic: Events

### EV-01 Create an event
**As an** editor or owner, **I want** to create an event with a time, **so that** everyone knows when something happens.

**Acceptance criteria**
1. **Given** I choose "New event" (quick create, a project/area page, Inbox, a folder, or the calendar), **when** the form opens, **then** I see Title (required, max 200), Start date/time, End date/time, "All day", Time zone (default: my device's zone), Repeat (default: Does not repeat), Location (optional, plain text, max 200), Description, and Link to project/area.
   *Superseded 2026-12-28 (decision 58):* "New event" is offered in quick create, a project/area page, the Inbox and the calendar, not in a folder.
2. **Given** I set Start, **when** End is empty or earlier, **then** End is set to Start + 1 hour (or the same date for all-day).
3. **Given** End is before Start, **when** I try to save, **then** saving is blocked with "End must be after start".
4. **Given** a valid form, **when** I press "Create", **then** the event is created (home per NV-06 criterion 2; linked if created on a project/area page), appears in the calendar for everyone live, and I see "Event created".
   *Superseded 2026-12-28 (decision 58):* the event's home is the Calendar when created in the Calendar or on a project/area page, the Inbox (configured but unsent) when created there; from quick create elsewhere it goes to the Calendar (ADR-037).
5. **Given** the place I create in was archived or deleted meanwhile, **when** I save, **then** I see "<name> is no longer available" and nothing is created.
6. **Given** creation fails or I am offline, **when** I save, **then** the form keeps my input and shows "Couldn't create the event. Try again."
7. **Given** I am a viewer, **when** I look at the calendar or lists, **then** create actions are not shown.

**Platform:** both · **Priority:** Must

**Web status:** not done: New → Event, "New event" on Agenda and Calendar, "Add event" on project and area pages (linked) and Calendar drag or tap open an empty panel with the times (default the next full hour, one hour long; device zone), created on the first title; an end before the start is refused (2026-12-25); open: the time zone picker, the "Event created" toast, c5 and c6 texts (generic toast).

### EV-02 Event details and editing
**As a** member, **I want** to open an event and change it, **so that** its details stay correct.

**Acceptance criteria**
1. **Given** I open an event, **when** it loads (web: overlay sheet; mobile: full screen), **then** I see title, date and time (in my zone, with the event's zone if different), repeat rule text, location (if set), description, home breadcrumbs, linked projects/areas (PA-09), "Created by" / "Updated", and a "…" menu (Move to…, Link to project/area, Copy link, Archive, Version history, Delete).
2. **Given** I am an editor or owner, **when** I edit a field and confirm, **then** it is saved and shown to everyone live.
3. **Given** another member changed a different field at the same time, **when** both are saved, **then** both changes are kept.
4. **Given** another member saved the same field after I started editing it, **when** I save, **then** I see the conflict choice "Keep theirs / Use mine".
5. **Given** I am a viewer, **when** I open an event, **then** all fields are read only and the menu shows only Copy link and Version history.
6. **Given** the event fails to load, **when** I open it, **then** I see "Couldn't load this event" with "Retry"; trash / no access / not found use NV-07.

**Platform:** both · **Priority:** Must
**Notes:** Editing a recurring event follows EV-06.

**Web status:** not done: the event panel under Calendar, Agenda and project/area pages (`…/events/:id`): title, start/end, all day, multi-day, repeat, location, description (links), linked projects and areas, created / updated, menu Copy link / Archive / Delete, autosave per field with `baseVersion`, a failed or conflicting title, description or location save keeps the typed text with "Not saved — Retry" and "Use theirs" (2026-12-25, B4), viewers read only, not found / no access / in trash texts (2026-12-25); open: the event's own zone note, home breadcrumbs, Move to…, Version history, the conflict choice; participants are not built (no schema).

### EV-03 All-day and multi-day events
**As a** member, **I want** all-day and multi-day events, **so that** holidays, trips and deadlines without a time are shown properly.

**Acceptance criteria**
1. **Given** I tick "All day", **when** the form updates, **then** time fields and the time zone are hidden, and Start/End are dates.
2. **Given** an all-day event, **when** viewers in different time zones look at it, **then** everyone sees it on the same calendar dates.
3. **Given** an event spans several days, **when** it is shown in month and week views, **then** it is drawn as one bar across those days; in day view it shows in the all-day strip on every day it covers.
4. **Given** a timed event crosses midnight, **when** it is shown in week or day view, **then** it continues into the next day's column.
5. **Given** I untick "All day", **when** the form updates, **then** times default to 09:00–10:00 in my time zone.

**Platform:** both · **Priority:** Must

**Web status:** not done: All day and Multi-day in the panel, all-day and multi-day events in the Calendar's top band and the Agenda (2026-12-25); open: a timed event crossing midnight is drawn in the top band, not continued in the next column.

**Note (2026-12-30, event panel, Same day and Duration):** "Multi-day" is replaced by its inverse "Same day": ticked, the end date is hidden and equals the start date (start date, start time, end time); unticked, an Ends date shows. A new event opens with Same day ticked, an existing event over several days with it unticked; an end time before the start time with Same day ticked is the inline error "The end is before the start." (not "ends next day"). Values hidden by All day or Same day are kept while the panel is open and come back when the box is switched back (moved with the start date if it changed meanwhile); the API still stores only the chosen kind's fields; closing the panel forgets them. "Duration" under Ends: timed presets 15 min, 30 min, 45 min, 1 h, 1 h 30, 2 h, 3 h, 4 h and "Custom…" (hours and minutes); all-day 1, 2, 3, 4, 5, 7, 14 days and "Custom…" (days). A duration sets end = start + duration (over midnight it unticks Same day and shows the end date); a new start keeps the duration; a new end shows the resulting value ("6 h 45", "3 days"); client only. The Calendar's draft frame follows. A new event's title has no frame or focus ring at rest (the ring only on keyboard focus) and one message under it: "Enter a title to create the event.", replaced by "A title is required" only after Enter on an empty title or after it was typed in and left empty.

**Note (2026-12-30, decision 72, c3 and c4):** a timed event that crosses midnight is continued in the next day's column (one segment per covered day, with "↦ ends …" / "from …"), never in the All day row; in Month it is an entry on each covered day; all-day multi-day events are one bar across their days in Week and Month (Month: continued on the next week row). The Agenda is unchanged.

### EV-04 Time zones
**As a** member working across time zones, **I want** event times shown correctly for me, **so that** I don't miss meetings.

**Acceptance criteria**
1. **Given** an event in Europe/Amsterdam at 09:00, **when** a member in Europe/London views it, **then** they see 08:00 and the note "09:00 Europe/Amsterdam".
2. **Given** the event's zone equals my zone, **when** I view it, **then** no extra zone note is shown.
3. **Given** I change the event's time zone in the form, **when** I save, **then** the wall-clock time stays as entered in the new zone (e.g. 09:00 stays 09:00) and the instant changes.
4. **Given** a weekly event at 09:00 Europe/Amsterdam, **when** daylight saving time changes, **then** it stays at 09:00 Amsterdam time.
5. **Given** my device's time zone changes (travel), **when** I open the calendar, **then** times are shown in the new zone.
6. **Given** I open the time zone picker, **when** I type, **then** I can search zones by city or name.

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 7): event `timezone` field.

**Web status:** not done: every time is shown and entered in the device zone (instants converted with `@organizer/rules`; a DST week is tested) (2026-12-25); open: the event's zone note and the zone picker.

### EV-05 Repeat an event
**As an** editor or owner, **I want** an event to repeat, **so that** I don't create the same meeting again and again.

**Acceptance criteria**
1. **Given** I open "Repeat", **when** the options show, **then** I can choose Does not repeat, Daily, Weekly (with weekday checkboxes, default the start's weekday), Monthly (on day N, or on the Nth weekday), Yearly, "Every N <unit>", and End: Never / On date / After N times.
2. **Given** I save a repeat rule, **when** the event shows, **then** its card displays the rule as text (e.g. "Every 2 weeks on Tue, Thu, until 30 Jun") and every occurrence appears in the calendar.
3. **Given** monthly on day 31, **when** a month has fewer days, **then** that month has no occurrence (rule text says "on day 31").
4. **Given** "End after N times" with N < 1, or "End on date" before the start, **when** I try to save, **then** saving is blocked with a clear message.
5. **Given** another member changed the rule at the same time, **when** my change arrives, **then** I see the conflict choice.

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 6): rule storage and expansion of occurrences for a date range. The same repeat editor as routines (TK-09, decision 54).

**Web status:** not done: the repeat editor with event semantics (no completion modes, a timed end date as `…T235959`), rule text in the panel (2026-12-25); open: the c4 messages (invalid choices disable Done), c5 conflict choice.

### EV-06 Edit or delete a recurring event
**As an** editor or owner, **I want** to choose which occurrences a change applies to, **so that** I can move one meeting without breaking the series.

**Acceptance criteria**
1. **Given** I edit any field of a recurring occurrence, **when** I save, **then** I am asked "Only this event / This and following / All events" (Cancel keeps nothing).
2. **Given** I choose "Only this event", **when** saved, **then** only that occurrence changes and shows a "modified" mark; the rest of the series is unchanged.
3. **Given** I choose "This and following", **when** saved, **then** the series ends before this occurrence and a new series starts from it with the change; earlier occurrences are unchanged.
4. **Given** I choose "All events", **when** saved, **then** the whole series changes; occurrences changed with "Only this event" keep their own changes except for fields I changed now.
5. **Given** I change the repeat rule itself, **when** I save, **then** only "This and following" and "All events" are offered.
6. **Given** I delete an occurrence, **when** I choose a scope, **then** "Only this event" skips that date, "This and following" ends the series before it, "All events" moves the whole series to trash; I see "Undo".
7. **Given** someone changed the series after I opened it, **when** I save, **then** I see the conflict choice with the current values.
8. **Given** the first occurrence is chosen with "This and following", **when** saved, **then** it behaves like "All events".

**Platform:** both · **Priority:** Must

**Web status:** not done: moving or resizing a recurring occurrence in the Calendar asks "Only this event / This and following / All events" (Cancel keeps it), the occurrence routes with the scope (2026-12-25); field edits in the event panel ask the same three choices (the title on blur or Enter; location, repeat and the all-day switch only "This and following" / "All events"), Undo except for "This and following" (2026-12-25); an Undo after someone else changed the event restores nothing and says "Changed by <name> since — can’t undo" (2026-12-25, step 7); open: the "modified" mark.

### EV-07 Calendar month view
**As a** member, **I want** a month calendar, **so that** I can see what's coming.

**Acceptance criteria**
1. **Given** I open "Calendar", **when** it loads, **then** I see the current month (week starts Monday by default), today highlighted, and events, tasks with a due date and project deadlines of the active space.
2. **Given** a day has more entries than fit, **when** the month shows, **then** I see up to 3 and "+N more", which opens the full list for that day.
3. **Given** I press "Today", "‹" or "›", **when** the view changes, **then** the month changes and entries load for it.
4. **Given** I use the type filter (Events / Tasks / Project deadlines), **when** I untick a type, **then** it is hidden; the choice is remembered per space on this device.
5. **Given** a task is shown, **when** I click its checkbox (editors and owners), **then** it is marked Done (TK-03) and shown struck through; "Hide done tasks" can hide it.
6. **Given** a project deadline is shown, **when** I click it, **then** the project opens; overdue Active projects are red.
7. **Given** I click an event, **when** it opens, **then** I see its details (EV-02).
8. **Given** the month has no entries, **when** it loads, **then** the grid shows with "Nothing scheduled this month".
9. **Given** entries change elsewhere, **when** live updates arrive, **then** the calendar updates.
10. **Given** loading fails, **when** I open the month, **then** I see "Couldn't load the calendar" with "Retry".

**Platform:** both · **Priority:** Must
**Notes:** Decided: calendar shows events, tasks with due dates and project deadlines, each type can be hidden. Archived and trashed entries are not shown. Decided: first day of week is a user setting (Settings epic).

**Web status:** not done: Month view (six weeks, today highlighted, events, task chips with done struck through, chips dragged to another day), Today / ‹ / ›, live updates, "Couldn’t load the calendar" with Retry (2026-12-25); open: "+N more", the type filter, task checkboxes, project deadlines, the empty text.

**Note (2026-12-30, decision 72):** Month is interactive: a click or tap on a day creates an all-day event there, a drag over days one over the range (a draft bar follows the panel); bars and entries move by days (a timed event keeps its times), a bar's start or end edge resizes it; recurring events ask for the scope; on touch a long-press starts the move (closes "no long-press move in Month"). Month only exists from 768 px.

### EV-08 Calendar week and day views
**As a** member, **I want** week and day views, **so that** I can see my schedule hour by hour.

**Acceptance criteria**
1. **Given** I switch to Week or Day, **when** the view loads, **then** I see a time grid (00:00–24:00, scrolled to 08:00 or to now), an all-day strip on top with all-day events, tasks due that day and project deadlines.
2. **Given** today is shown, **when** I look at the grid, **then** a line marks the current time and moves as time passes.
3. **Given** events overlap, **when** they are drawn, **then** they are placed side by side, narrower, without hiding each other.
4. **Given** I press "Today", "‹" or "›", **when** the view changes, **then** it moves by a week or a day.
5. **Given** I am on mobile, **when** I swipe left or right, **then** the view moves to the next or previous week/day.
6. **Given** the view (Month / Week / Day) is chosen, **when** I come back later on this device, **then** the same view opens.

**Platform:** both · **Priority:** Must

**Web status:** not done: Week and Day views with the time grid (scrolled to 07:00), all-day band with task chips, the current-time line, overlaps side by side, Today / ‹ / ›, view and date in the URL, the last view stored per device; week start from Settings → Week starts on (profile); below 768 px Day and a list by day (2026-12-25); open: project deadlines in the band, swipe to the next / previous week or day (mobile).

**Touch model (web, 2026-12-29, Day / Week / Month):** a swipe always scrolls (native, `touch-action: pan-x pan-y`); a tap on an event opens it; a tap on empty time does nothing; a long-press (400 ms, a short vibration where available) on empty time starts a draft that a drag extends and the release opens as the new event form; a long-press on an event lifts it: drag to move, the bottom handle to resize, saved as a mouse drag (recurring scope dialog); a finger that moves before the long-press scrolls instead; a lift released in place stays lifted until a touch elsewhere, a scroll or 4 s idle; near the grid's edges a drag auto-scrolls; mouse unchanged; the event panel's time fields stay the non-drag way. EV-09 c1 on touch: a long-press, not a tap.

**Note (2026-12-30, decision 72):** from ~1024 px the Calendar's event panel (create and edit) is docked on the right, the calendar beside it stays usable (another event or a new draft can be opened from it); opening scrolls the draft or event into view; below ~1024 px it is the bottom sheet and the grid scrolls the draft above the sheet's top edge. No text is selected while dragging anywhere in the calendar.

### EV-09 Create an event from the calendar
**As an** editor or owner, **I want** to create an event by clicking the calendar, **so that** the time is filled in for me.

**Acceptance criteria**
1. **Given** I click an empty time slot in week/day view (mobile: tap), **when** the form opens, **then** Start is that slot and End is one hour later.
2. **Given** I click an empty day in month view or in the all-day strip, **when** the form opens, **then** it is an all-day event on that date.
3. **Given** I drag across several slots on the web, **when** I release, **then** the form opens with that time range.
4. **Given** I create it, **when** saved, **then** its home is Inbox (or linked as in EV-01 if a project/area filter is active) and it appears at once.
5. **Given** I am a viewer, **when** I click an empty slot, **then** nothing opens.

**Platform:** both (drag-select: web) · **Priority:** Must

**Web status:** not done: a click or tap on empty time in Week / Day opens a one-hour event, a drag opens it with that range; the list view's + opens an all-day event; viewers get nothing (2026-12-25); open: empty days in Month and the all-day strip.

**Note (2026-12-30, decision 72, c2 done on the web):** a click (tap) on a day in the All day row or in Month opens an all-day event on that day, a drag over days one over the range; the draft frame (the time grid, the All day row, Month) stays while the create panel is open and follows its times, dates and All day; it is removed on close and replaced by the event on create.

### EV-10 Delete an event
**As an** editor or owner, **I want** to delete an event, **so that** cancelled things disappear, with a chance to undo.

**Acceptance criteria**
1. **Given** I choose "Delete" on a single event, **when** I do it, **then** it goes to trash without a confirmation and I see "Event moved to trash" with "Undo".
2. **Given** the event repeats, **when** I choose "Delete", **then** the scope choice from EV-06 appears first.
3. **Given** I press "Undo", **when** the restore succeeds, **then** the event (or the skipped occurrence) is back.
4. **Given** someone else has the event open, **when** it is deleted, **then** they see "This item is in the trash".
5. **Given** I am a viewer, **when** I open the menu, **then** "Delete" is not shown.
6. **Given** deletion fails, **when** the server returns an error, **then** the event stays and I see "Couldn't delete the event."

**Platform:** both · **Priority:** Must

**Web status:** not done: Delete in the panel's menu (to the Trash with Undo); viewers have no Delete (2026-12-25); a recurring event asks "Only this event / This and following / All events" (Undo except for "This and following") (2026-12-25); open: c6 text.

### EV-11 Drag to move or resize events
**As an** editor or owner on the web, **I want** to drag events in the calendar, **so that** rescheduling is quick.

**Acceptance criteria**
1. **Given** I drag an event to another slot or day, **when** I drop it, **then** its start and end move by the same amount and it is saved.
2. **Given** I drag the bottom edge of an event in week/day view, **when** I release, **then** its end changes (minimum 15 minutes).
3. **Given** the event repeats, **when** I drop it, **then** I get the EV-06 scope choice; Cancel puts it back.
4. **Given** I drag a task in the calendar to another day, **when** I drop it, **then** its due date changes.
5. **Given** saving fails or a conflict occurs, **when** the server answers, **then** the entry returns to its old place with the error or conflict message.
6. **Given** I am a viewer, **when** I try to drag, **then** nothing moves.

**Platform:** web · **Priority:** Should

**Web status:** done (2026-12-25): drag to move (15-minute snap, across days) and resize by the bottom edge, keyboard (arrows 15 min / 1 day, Shift+arrows resize), task chips dragged to another day, recurring scope choice, optimistic with rollback and the toast, "Event moved" / "Due date changed" with Undo (none for "This and following"), all-day and multi-day items moved by days (drag, ←/→), a weekly or monthly rule follows a cross-day "All events" / "This and following" move, a change by someone else since the calendar was drawn rolls back with "Updated by … — your change was not applied", viewers cannot drag.

**Note (2026-12-30, decision 72):** a multi-day timed event moves as a whole from any of its day segments; its last segment's bottom edge resizes its end (the first segment has no start handle). The All day row and Month move bars by days and resize them by their start or end edge (recurring: the scope dialog); Month moves timed events by days with their times kept. While the panel is open the edited event's block follows its time fields (each change saves at once, as before).

### Could
- EV-12 Location field.
- EV-13 Attendees.
- EV-14 Push reminders.
- EV-15 iCal export / calendar subscription.
- EV-16 Event colour.

### Won't (v1)
- Two-way sync with Google Calendar or Outlook.

---

## Epic: Trash

### TR-01 Trash section
**As a** member, **I want** to see what was deleted in the space, **so that** I can find and bring things back.

**Acceptance criteria**
1. **Given** I open Trash, **when** it loads, **then** I see tabs Inbox, Projects, Areas, Resources; each lists deleted entries with title, type icon, deleted by, deleted on, and "Deleted forever in N days", newest first.
2. **Given** a folder was deleted with its contents, **when** I look at Resources, **then** I see the folder as one entry with "N items inside"; opening it lists them.
3. **Given** I type in the Trash search field, **when** results show, **then** only entries whose title matches are listed.
4. **Given** the list is long, **when** I scroll to the end, **then** the next 100 load.
5. **Given** Trash is empty, **when** it loads, **then** I see "Trash is empty. Deleted items stay here for 30 days."
6. **Given** I am a viewer, **when** I open Trash, **then** I see the entries without Restore or Delete forever.
7. **Given** someone deletes or restores something, **when** the live update arrives, **then** the list updates.
8. **Given** loading fails, **when** I open Trash, **then** I see "Couldn't load the trash" with "Retry".

**Platform:** both · **Priority:** Must
**Notes:** Decided: viewers see the trash read only.
**Web status:** not done: the Trash screen newest first with type icon, "Deleted by <name> · <when> · N days left", folders with "N items inside", viewers read only, "Trash is empty.", "Couldn’t load the Trash" with Retry, live updates, Load more (2026-12-25, step 7); open: the section tabs, search, opening a folder's contents, the c5 text.

### TR-02 Preview a deleted item
**As a** member, **I want** to open a deleted item, **so that** I can check it before restoring.

**Acceptance criteria**
1. **Given** I open an entry in Trash, **when** it shows, **then** I see its content read only with the banner "In trash — deleted on <date> by <name>. Deleted forever in N days." and, for editors and owners, "Restore".
2. **Given** it is a document, **when** it opens, **then** the editor is read only and there is no live session or presence.
3. **Given** it is a project or area, **when** it opens, **then** I see its fields and its links (linked items that still exist are listed; they open normally).
4. **Given** the item is restored by someone else while I view it, **when** the live update arrives, **then** the banner disappears and it opens normally.

**Platform:** both · **Priority:** Must
**Web status:** not done: open: 1–4 (Trash rows do not open; `GET /api/trash/<kind>/:id` exists) (2026-12-25, `docs/web-gaps.md`).

### TR-03 Restore from trash
**As an** editor or owner, **I want** to restore deleted things, **so that** mistakes can be undone within 30 days.

**Acceptance criteria**
1. **Given** I choose "Restore" on an entry, **when** it succeeds, **then** it returns to its former place (home, position, links) and I see "<title> restored" with "Open".
2. **Given** the item's home folder is also in trash, **when** I restore the item, **then** I am asked "Restore folder '<name>' too" / "Restore to Inbox".
3. **Given** the item's home folder no longer exists (purged), **when** I restore, **then** the item goes to Inbox and I see "Restored to Inbox".
4. **Given** I restore a folder, **when** it succeeds, **then** the items deleted together with it come back inside it; items deleted separately before stay in trash.
5. **Given** I restore a project or area, **when** it succeeds, **then** its links to existing items come back; links to items still in trash come back when those items are restored.
6. **Given** someone else restored or the entry was purged a moment earlier, **when** my restore arrives, **then** I see the current state ("Already restored" or "This item no longer exists").
7. **Given** restore fails, **when** the server returns an error, **then** the entry stays and I see "Couldn't restore <title>."

**Platform:** both · **Priority:** Must
**Notes:** Restore creates a new version (Version history).
**Web status:** not done: Restore with "<title> restored"; an item under a trashed folder asks to restore it to the Inbox (`toInbox`) and says "restored to Inbox"; a folder under a trashed folder says to restore that folder first (2026-12-25, step 7); open: "Restore folder too", "Open" in the toast, the c6 texts.

### TR-04 Deleted spaces
**As an** owner, **I want** to restore a space I deleted, **so that** a mistaken deletion is not final for 30 days.

**Acceptance criteria**
1. **Given** I am an owner of a deleted space, **when** I open the space switcher, **then** I see "Deleted spaces (N)" at the bottom; it lists the spaces with "Deleted forever in N days" and "Restore".
2. **Given** I choose "Restore", **when** it succeeds, **then** the space comes back with all members, roles and content, appears in everyone's switcher, and opens for me.
3. **Given** I am not an owner of a deleted space, **when** I open the switcher, **then** that space is not listed.
4. **Given** the space was purged meanwhile, **when** I restore, **then** I see "This space no longer exists".
5. **Given** restore fails, **when** the server returns an error, **then** I see "Couldn't restore the space."
6. **Given** I am an owner of a deleted space, **when** I choose "Delete forever", **then** a dialog asks me to type the space name; the "Delete forever" button stays disabled until the typed text matches the name exactly.
7. **Given** I typed the name and confirm, **when** it succeeds, **then** the space, its content and its history are removed at once (not undoable) and it disappears from Deleted spaces for every owner.
8. **Given** I am not an owner of the space, **when** I see it anywhere, **then** "Delete forever" is not offered.
9. **Given** delete forever fails, **when** the server returns an error, **then** I see "Couldn't delete the space." and the space stays in Deleted spaces.

**Platform:** both · **Priority:** Must
**Notes:** Needs a route listing deleted spaces for their owners (was a leftover in the backend plan). Delete forever: decision 39, backend change (`POST /api/spaces/:id/delete-forever`, para-model.md d.3).
**Web status:** not done: "Deleted spaces" in the switcher opens `/spaces/deleted` with the purge date and Restore, owners only (2, 3) (2026-12-25, `docs/web-gaps.md`); open: the list inside the switcher with "(N)" (1), c4 and c5 texts, Delete forever (6–9).

### TR-05 Automatic purge after 30 days
**As a** member, **I want** to know when deleted things disappear for good, **so that** nothing vanishes by surprise.

**Acceptance criteria**
1. **Given** an entry has 3 days or less left, **when** I look at Trash, **then** its "Deleted forever in N days" label is highlighted.
2. **Given** an entry passes 30 days, **when** the purge runs, **then** it disappears from Trash for everyone and can't be restored.
3. **Given** I am viewing an entry when it is purged, **when** the live update arrives, **then** I see "This item no longer exists".
4. **Given** a purged item was linked from a document, **when** the document is shown, **then** the link chip shows "Deleted item" (DC-11).

**Platform:** both · **Priority:** Must
**Notes:** Purge job is queued in plan item 7 (Deploy).
**Web status:** not done: Trash shows "N days left" (2026-12-25, `docs/web-gaps.md`); open: the highlight at 3 days or less (1), 3, 4; 2 needs the scheduled `purge_trash` on the server (deploy).

### TR-06 Delete forever and empty trash
**As an** owner, **I want** to delete things permanently right away, **so that** sensitive content doesn't stay for 30 days.

**Acceptance criteria**
1. **Given** I am an owner (or the user of my personal space), **when** I open an entry's menu in Trash, **then** I see "Delete forever"; editors and viewers don't.
2. **Given** I choose "Delete forever", **when** I confirm "Delete <title> forever? This can't be undone.", **then** it is removed for everyone and I see "Deleted forever".
3. **Given** I choose "Empty trash", **when** I confirm "Delete all N items in the trash forever? This can't be undone.", **then** Trash becomes empty for everyone.
4. **Given** I delete a folder forever, **when** it succeeds, **then** the items deleted with it are deleted forever too.
5. **Given** someone restores an entry while my request is in progress, **when** the server answers, **then** that entry is kept and I see "<title> was restored by someone else".
6. **Given** it fails, **when** the server returns an error, **then** nothing is removed and I see "Couldn't delete forever."

**Platform:** both · **Priority:** Must
**Notes:** **Backend change:** manual permanent delete, owner only (decision 30). Version history of a permanently deleted item is removed with it (decision 31).
**Web status:** not done: Delete forever (owners) with "Delete <title> forever?" / "This can’t be undone.", Empty trash (owners) confirmed, entries restored meanwhile reported (2026-12-25, step 7); open: the N in the Empty trash question, the c5 per-entry text.

### Could
- TR-07 Restore several selected entries at once.

### Won't (v1)
- Changing the 30-day retention period.

---

## Epic: Version history

### VH-01 Version list
**As a** member, **I want** to see the history of a project, area, folder, task, event or document's details, **so that** I know who changed what and when.

**Acceptance criteria**
1. **Given** I choose "Version history" in an item's menu, **when** it opens (web: side panel; mobile: full screen), **then** I see versions newest first, each with author (avatar, name), time, and the changed fields (e.g. "Title, Due date"); the top entry is marked "Current".
2. **Given** a version was created by a restore, **when** it is listed, **then** it says "Restored from <date time>".
3. **Given** a version was made by a member who left, **when** it is listed, **then** the author shows "(former member)".
4. **Given** the list is long, **when** I scroll to the end, **then** the next 100 versions load.
5. **Given** the item has only its first version, **when** the list shows, **then** I see one entry "Created by <name>".
6. **Given** someone changes the item while the list is open, **when** the live update arrives, **then** a new "Current" entry appears on top.
7. **Given** loading fails, **when** I open history, **then** I see "Couldn't load version history" with "Retry".

**Platform:** both · **Priority:** Must
**Notes:** History is kept forever in v1 and removed only when the item is deleted forever (decision 31).
**Web status:** not done: documents: the side panel (full width below 1024 px), newest first, time, contributors, a "manual" mark, "Current", Load more, "Couldn’t load version history" with Retry (2026-12-25); open: the other kinds, "Restored from", "(former member)" marks, live update of the open list.

### VH-02 View a version
**As a** member, **I want** to open an old version, **so that** I can see what it looked like.

**Acceptance criteria**
1. **Given** I select a version, **when** it opens, **then** I see all fields as they were in that version (read only); fields that differ from the current version are highlighted with the current value shown next to them.
2. **Given** a field was empty in that version, **when** I view it, **then** it shows "Empty".
3. **Given** I select "Current", **when** it opens, **then** nothing is highlighted.
4. **Given** I use the arrow keys (web) or swipe (mobile), **when** a version is open, **then** I move to the previous or next version.

**Platform:** both · **Priority:** Must
**Web status:** not done: documents: a revision opens a read-only preview of its text in place of the editor with "Back to current" (2026-12-25); open: the field comparison, arrow keys.

### VH-03 Restore a version
**As an** editor or owner, **I want** to restore an old version, **so that** I can undo unwanted changes.

**Acceptance criteria**
1. **Given** I view an older version, **when** I choose "Restore this version" and confirm, **then** its fields become current as a new version "Restored from <date time>", everyone sees the change live, and I see "Version restored".
2. **Given** the item is a project or area, **when** I restore, **then** only its fields (title, description, deadline, status) are restored; its links stay as they are now (decision 32).
3. **Given** someone changed the item after I opened the version, **when** I restore, **then** I see "This item changed since you opened history" with "Restore anyway" / "Cancel".
4. **Given** the item is archived, **when** I look at a version, **then** "Restore this version" is disabled with "Unarchive the item first".
5. **Given** the item is in trash, **when** I open its history from the trash preview, **then** I can view versions but not restore them until the item is restored.
6. **Given** I am a viewer, **when** I view a version, **then** there is no restore action.
7. **Given** restore fails, **when** the server returns an error, **then** nothing changes and I see "Couldn't restore this version."

**Platform:** both · **Priority:** Must
**Web status:** not done: open for metadata (document text restore: VH-05).

### VH-04 Document text checkpoints
**As a** member, **I want** to see saved versions of a document's text, **so that** I can find an earlier state.

**Acceptance criteria**
1. **Given** I open "Version history" on a document, **when** it loads, **then** I see two tabs: "Text" (checkpoints) and "Details" (title and other metadata, as in VH-01).
2. **Given** I am on "Text", **when** the list shows, **then** each checkpoint has its time, contributors' avatars and reason: "Saved manually by <name>", "Auto-saved", "Saved when everyone left", "Saved on server restart".
3. **Given** I select a checkpoint, **when** it opens, **then** I see the document text as it was, rendered read only (blocks, formatting, link chips).
4. **Given** the document has never been checkpointed, **when** I open "Text", **then** I see "No saved versions yet" and, for editors and owners, "Save version now".
5. **Given** a new checkpoint is created while the list is open, **when** the live update arrives, **then** it appears on top.

**Platform:** both · **Priority:** Must
**Notes:** Checkpoints: when the last person leaves, every 10 minutes, on manual "Save version", on server shutdown; never empty.
**Web status:** not done: checkpoints listed with contributors and the "manual" mark; read-only preview (2026-12-25); open: the Text / Details tabs, the reason texts, "No saved versions yet".

### VH-05 Restore document text
**As an** editor or owner, **I want** to restore an earlier text of a document, **so that** I can recover from a bad edit.

**Acceptance criteria**
1. **Given** no other user has the document open, **when** I choose "Restore this version" on a checkpoint and confirm "Replace the current text with this version? A new version will be created.", **then** the text is replaced, a new checkpoint "Restored from <time>" is created, and I see "Text restored".
2. **Given** another user has the document open, **when** I look at a checkpoint, **then** "Restore this version" is disabled with "Can't restore while others are editing: <names>"; it becomes enabled as soon as they leave.
3. **Given** only my own other tabs have the document open, **when** I restore, **then** it is allowed and those tabs update to the restored text.
4. **Given** someone opens the document at the moment I restore, **when** the server refuses, **then** I see "Someone just opened this document. Try again when they leave."
5. **Given** I am a viewer, **when** I view a checkpoint, **then** there is no restore action.
6. **Given** restore fails, **when** the server returns an error, **then** the text is unchanged and I see "Couldn't restore the text."

**Platform:** both · **Priority:** Must
**Notes:** Decided and implemented: restore only with no other users' connections (own tabs ok).
**Web status:** not done: "Restore this version" through collab, disabled with "Others are editing — restore when you're alone" while another user is connected (own tabs allowed), "Version restored", "Couldn’t restore this version.", viewers have no restore (2026-12-25); the confirmation "Restore this version? The current text is kept as a version." (2026-12-25, step 7); open: names in the disabled text, the c4 text.

### VH-06 Link changes in project and area history
**As a** member, **I want** to see when items were linked or unlinked, **so that** I can understand and undo changes to a project's scope.

**Acceptance criteria**
1. **Given** I open the history of a project or area, **when** link changes happened, **then** they are listed as entries like "<name> linked '<item>'" / "<name> unlinked '<item>'" with time.
2. **Given** I am an editor or owner, **when** I choose "Undo" on an "unlinked" entry, **then** the link is added again if the item still exists and is not archived or in trash; otherwise I see why it can't.
3. **Given** I choose "Undo" on a "linked" entry, **when** the link still exists, **then** it is removed.
4. **Given** I restore an older version of the project or area (VH-03), **when** it succeeds, **then** links are not changed.

**Platform:** both · **Priority:** Must
**Notes:** Decided: version restore does not touch links (decision 32). Backend: link changes must be recorded in history.
**Web status:** not done: 4 is covered by the API (version restore never touches links); open: 1–3 (no project or area history screen yet) (2026-12-25, `docs/web-gaps.md`).

### Could
- VH-07 Highlight differences in document text between a checkpoint and the current text.
- VH-08 Named versions.
- VH-09 Compare any two versions.

### Won't (v1)
- History retention limits (history is kept forever in v1).

---

## Epic: Live updates & conflicts

### LU-01 Live updates
**As a** member, **I want** other people's changes to appear by themselves, **so that** I always see the current state without reloading.

**Acceptance criteria**
1. **Given** another member creates, changes, moves, archives or deletes something in the active space, **when** the change happens, **then** within a few seconds it appears in every open list, the sidebar, the calendar and any open details panel, without a reload.
2. **Given** a row changed because of someone else, **when** it updates, **then** it is briefly highlighted (about 2 seconds).
3. **Given** I am scrolling or have areas/folders expanded, **when** updates arrive, **then** my scroll position, expanded nodes and keyboard focus stay as they were; new rows above my viewport do not push what I am looking at.
4. **Given** an item I have open changes in fields I am not editing, **when** the update arrives, **then** those fields update in place.
5. **Given** I made the change myself in another tab or device, **when** it arrives, **then** this tab updates too, without highlight.
6. **Given** a change happens in a space other than the active one, **when** it arrives, **then** nothing in the current view changes (the switcher still updates names and roles).

**Platform:** both · **Priority:** Must
**Notes:** Implemented: one SSE stream per user, notification-only messages, client refetch; 30 s polling fallback (Connection & errors).

**Web status:** done (2026-12-25): SSE over fetch with the Bearer header, events refresh lists, pages and counts; own edits do not flicker.

### LU-02 Changes to different fields merge
**As a** member, **I want** edits to different fields to be combined, **so that** we don't block each other.

**Acceptance criteria**
1. **Given** I change a task's due date while someone changes its title, **when** both are saved, **then** the task has both changes and nobody sees a conflict.
2. **Given** two people set the same field to the same value at the same time, **when** both are saved, **then** there is no conflict.
3. **Given** two people add or remove different links of the same item, **when** both are saved, **then** both apply (PA-07).
4. **Given** two people reorder the same list, **when** both are saved, **then** both moves apply and everyone sees the same final order (no dialog).

**Platform:** both · **Priority:** Must

**Web status:** done (2026-12-25): edits send only the changed fields with `baseVersion`; the server merges.

### LU-03 Conflict on the same field
**As a** member, **I want** to choose what to keep when someone changed the same field as me, **so that** nobody's work is silently overwritten.

**Acceptance criteria**
1. **Given** I am editing a field and someone else saves a new value for it, **when** their change arrives, **then** a line appears under the field: "<name> just changed this field" with "See their version" (decision 33).
2. **Given** I save while the field changed after I started, **when** the server reports the conflict, **then** a dialog shows "<name> changed <field> <time ago>", their value and my value, with "Keep theirs" and "Use mine".
3. **Given** I choose "Keep theirs", **when** it applies, **then** the field shows their value and my edit is dropped.
4. **Given** I choose "Use mine", **when** it saves, **then** my value replaces theirs as a new version, and everyone sees it live.
5. **Given** the field is long text (descriptions), **when** the dialog opens, **then** both versions are shown in full and selectable, so I can copy parts before choosing.
6. **Given** another change to the same field arrives while the dialog is open, **when** it arrives, **then** the dialog updates to the newest value and says so.
7. **Given** I close the dialog (Esc), **when** it closes, **then** I am back in the field with my text, nothing saved.
8. **Given** the conflict is on a quick action (status checkbox, assignee, due date, drag to another day), **when** it happens, **then** the same dialog shows both values in short form.

**Platform:** both · **Priority:** Must
**Notes:** Implemented: PATCH with baseVersion, 409 on overlapping fields. Decided: warn while editing, not only on save (decision 33).

**Web status:** done (2026-12-25): "Updated by <name> — your change was not applied", the dialog stays open with the fresh values.

### LU-04 The item is removed while I edit it
**As a** member, **I want** to keep my unsaved text if the item disappears, **so that** I don't lose work.

**Acceptance criteria**
1. **Given** I have unsaved edits in an item, **when** someone moves it to trash, **then** I see "This item was moved to trash by <name>" with "Copy my changes" (copies my unsaved text to the clipboard) and "Discard"; the item becomes read only.
2. **Given** I have unsaved edits, **when** someone archives the item, **then** I see "This item was archived by <name>" with the same two actions.
3. **Given** someone moves the item to another folder or links/unlinks it, **when** the change arrives, **then** my editing continues and breadcrumbs/chips update.
4. **Given** the item is deleted forever, **when** the change arrives, **then** I see "This item no longer exists" with "Copy my changes".
5. **Given** I have no unsaved edits, **when** the item is trashed or archived, **then** I simply see the NV-07 / archived screen.

**Platform:** both · **Priority:** Must

**Web status:** not done: lists drop removed objects on the event; open: an open edit dialog of a removed object is not closed or flagged.

### LU-05 Access changes while I work
**As a** member, **I want** my screens to follow my current role at once, **so that** I never act on something I may no longer change.

**Acceptance criteria**
1. **Given** my role is lowered to viewer, **when** the change arrives, **then** all screens of that space become read only at once, I see "Your role in <space> is now Viewer", and unsaved edits are handled as in LU-04 (copy or discard).
2. **Given** my role is raised, **when** the change arrives, **then** edit actions appear without a reload.
3. **Given** I am removed from a space or it is deleted, **when** the change arrives, **then** all its screens and open documents close and I land in my personal space with a message (NV-02, SP-07); unsaved text can be copied first.
4. **Given** the server refuses a save because my role changed a moment earlier, **when** the answer arrives, **then** I see "You no longer have permission to edit this" and my text is kept for copying.

**Platform:** both · **Priority:** Must
**Notes:** Summary of NV-02, SP-06, SP-07, DC-08 for one place in tests.

**Web status:** done (2026-12-25): `access_revoked` for the current space shows a no-access screen and refetches the spaces; `member.created` for me refetches them.

### LU-06 Catching up after reconnecting
**As a** member, **I want** the app to catch up after a connection gap, **so that** I don't work on stale data.

**Acceptance criteria**
1. **Given** the live connection was lost and comes back, **when** it reconnects, **then** open lists, the sidebar and open items reload in the background.
2. **Given** something changed while I was disconnected, **when** the reload finishes, **then** I see a short notice "Updated while you were away" and changed rows are highlighted.
3. **Given** I have unsaved edits from before the gap, **when** I save after reconnecting, **then** the normal conflict check applies (LU-03).
4. **Given** my access changed during the gap, **when** I reconnect, **then** LU-05 applies.

**Platform:** both · **Priority:** Must
**Notes:** Implemented: no replay of missed events; client refetches on reconnect.

**Web status:** done (2026-12-25): visible screens are refetched after every reconnect and on `resync`; polling every 30 s while the stream is down.

### Could
- LU-07 Presence on tasks and events ("Anna is editing this task").
- LU-08 Recent activity feed for the space.

### Won't (v1)
- Merging two versions of a description automatically.

---

## Epic: Connection & errors

### CE-01 Connection indicator
**As a** member, **I want** to see when the app is not connected, **so that** I know whether my changes reach the server.

**Acceptance criteria**
1. **Given** everything is connected, **when** I use the app, **then** no connection indicator is shown.
2. **Given** the connection to the API or the live stream drops, **when** it is lost, **then** a bar "Reconnecting…" appears (web: top of the main area; mobile: under the screen header) and the app retries automatically.
3. **Given** reconnecting fails for more than 30 seconds or the device reports no network, **when** the state changes, **then** the bar says "You're offline. Changes can't be saved until you're back online."
4. **Given** the connection comes back, **when** it reconnects, **then** the bar shows "Back online" for 2 seconds and disappears; LU-06 catch-up runs.
5. **Given** I am offline, **when** I try an action that needs the server (create, delete, invite, search…), **then** it is not started and I see "You're offline".
6. **Given** a document is open, **when** the connection drops, **then** the document header shows its own save status (DC-07) in addition to the bar.

**Platform:** both · **Priority:** Must

**Web status:** not done: the sidebar "Live" indicator shows connected / reconnecting / offline; the offline banner is from step 2; the document header has its own connection indicator (c6, 2026-12-25); open: mobile.

### CE-02 Edits while offline
**As a** member, **I want** a short connection gap not to lose my edits, **so that** I can keep working through a hiccup.

**Acceptance criteria**
1. **Given** I am offline, **when** I change a field of a task, event, project, area or folder, **then** the change stays on screen with the mark "Not saved yet".
2. **Given** the connection comes back, **when** it reconnects, **then** pending changes are sent in the order made, with the normal conflict check (LU-03); the mark disappears when each is saved.
3. **Given** a pending change fails after reconnecting (conflict, no permission, item gone), **when** the server answers, **then** the matching dialog appears (LU-03, LU-04, LU-05).
4. **Given** I have pending changes, **when** I close the tab or reload (web), **then** the browser asks me to confirm leaving; on mobile, sending the app to the background keeps them while the app stays in memory.
5. **Given** the app is closed or the tab is closed, **when** I reopen it, **then** pending changes are gone (not stored on the device).
6. **Given** I am offline, **when** I try to create or delete something, **then** it is not queued; I see "You're offline" (CE-01).

**Platform:** both · **Priority:** Must
**Notes:** Decided: keep pending field changes in memory and retry on reconnect; nothing is stored on the device (decision 34). Offline mode is not a v1 goal.
**Web status:** not done: documents keep edits in the local Yjs document while offline and send them on reconnect (2026-12-25); open: the field edits queue and its marks.

### CE-03 Live updates paused
**As a** member, **I want** the app to keep me reasonably up to date when the live stream is down, **so that** I don't work on old data.

**Acceptance criteria**
1. **Given** API requests work but the live stream can't connect, **when** this lasts more than 10 seconds, **then** the app refreshes open views every 30 seconds and shows a small note "Live updates paused — refreshing every 30 s".
2. **Given** the live stream reconnects, **when** it is back, **then** polling stops and the note disappears.
3. **Given** polling is active, **when** I make changes, **then** saving works normally.

**Platform:** both · **Priority:** Must
**Notes:** Implemented: 30 s client polling fallback.

**Web status:** done (2026-12-25): reconnect with backoff, 45 s heartbeat timeout, 30 s polling fallback, reconnect with a fresh token; a token refresh that never settles counts as failed after 15 s (backoff and retry go on).

### CE-04 Server errors
**As a** member, **I want** clear messages when the server fails, **so that** I know whether to retry.

**Acceptance criteria**
1. **Given** a request fails with a server error (5xx), **when** the answer arrives, **then** I see a toast "Something went wrong on our side." with "Retry", and what I typed is kept.
2. **Given** the server answers 503 (maintenance), **when** any request fails this way, **then** I see a full screen "Organizer is under maintenance. We'll be back shortly." and the app retries every 30 seconds, returning to the same screen when it works.
3. **Given** the server answers 429, **when** it happens, **then** I see "Too many requests. Try again in a moment." and the action is not retried automatically.
4. **Given** the same error repeats, **when** several requests fail at once, **then** I see one toast, not a stack.
5. **Given** a request fails with a validation error (400) the UI should have prevented, **when** it happens, **then** I see "Couldn't save: <short reason>" and my input stays.

**Platform:** both · **Priority:** Must
**Web status:** not done: open: 1–5 (generic error toasts; no maintenance screen) (2026-12-25, `docs/web-gaps.md`).

### CE-05 Slow network
**As a** member, **I want** honest feedback on slow requests, **so that** I know the app is still working.

**Acceptance criteria**
1. **Given** a request takes longer than 300 ms, **when** I wait, **then** a loading indicator appears (not before, to avoid flicker).
2. **Given** a request takes longer than 10 seconds, **when** I wait, **then** the indicator says "Still working…".
3. **Given** a request takes longer than 30 seconds, **when** it times out, **then** I see "This is taking too long." with "Retry", and my input is kept.
4. **Given** a save is in progress, **when** I click the same button again, **then** no duplicate request is sent.

**Platform:** both · **Priority:** Must
**Web status:** not done: open: 1–3 (no delayed indicator or timeout message); 4 not audited (many buttons are disabled while pending) (2026-12-25, `docs/web-gaps.md`).

### CE-06 Unexpected app error
**As a** member, **I want** the app to recover from a crash in one part, **so that** I can keep working.

**Acceptance criteria**
1. **Given** a part of the screen (a panel, the editor, the calendar) crashes, **when** it happens, **then** only that part shows "Something went wrong here" with "Reload this part"; the sidebar and the rest keep working.
2. **Given** the whole app crashes, **when** it happens, **then** I see "Something went wrong" with "Reload" and "Copy error details" (error id, time, app version).
3. **Given** I reload after a crash, **when** the app starts, **then** I return to the same URL.

**Platform:** both · **Priority:** Must
**Web status:** not done: every route has an error boundary ("Something went wrong" with "Reload", the error logged to the console) (2026-12-25, `fix/web-predeploy`); open: the texts of 1–3 and "Copy error details".

### CE-07 New app version
**As a** member, **I want** to know when a new version is needed, **so that** the app keeps working with the server.

**Acceptance criteria**
1. **Given** a new web version is deployed, **when** the app notices it, **then** I see "A new version is available" with "Reload"; it does not reload by itself while I type.
2. **Given** the mobile app is older than the minimum version the API supports, **when** I open it, **then** I see a full screen "Please update Organizer" with a link to the App Store / Google Play.
3. **Given** a newer mobile version exists but mine is still supported, **when** I open the app, **then** I see a dismissible "Update available" notice once per version.

**Platform:** both · **Priority:** Should
**Notes:** Needs a way for the API to report the minimum supported client version (backend change, small).
**Web status:** not done: open: 1 (no new-version notice); 2 and 3 are mobile (2026-12-25, `docs/web-gaps.md`).

### Could
- CE-08 Error reporting (e.g. Sentry) with user consent.
- CE-09 Link to a service status page.

### Won't (v1)
- Full offline mode (local storage of data and queued changes).

---

## Epic: Mobile specifics

### MB-01 Document editor in a WebView
**As a** mobile user, **I want** the document editor to work well on a phone, **so that** I can write notes on the go.

**Acceptance criteria**
1. **Given** I open a document on mobile, **when** it loads, **then** the block editor shows with a 48 px left gutter so the block side menu stays on screen.
2. **Given** the keyboard opens, **when** I type, **then** the line with the cursor stays visible above the keyboard and the save status stays visible in the header.
3. **Given** I tap a web link in a document, **when** it opens, **then** it opens in the system browser; tapping an Organizer item link chip opens that item inside the app.
4. **Given** I select text, **when** the formatting toolbar appears, **then** it is usable by touch (bold, italic, link, etc.) and does not cover the selection.
5. **Given** I long-press a block handle, **when** I drag, **then** the block moves (DC-03).
6. **Given** I am a viewer, **when** I open a document, **then** the keyboard never opens and the view is read only (DC-06).
7. **Given** the WebView crashes or stops responding, **when** it happens, **then** I see "The editor stopped. Reload" and reloading keeps my unsent changes if the collab connection still has them; otherwise I am warned.
8. **Given** the editor bundle can't load (e.g. no network on first open), **when** it fails, **then** I see "Couldn't open the editor" with "Retry".

**Platform:** mobile · **Priority:** Must
**Notes:** Implemented prototype: single inlined editor bundle, bridge protocol v1, 48 px gutter fix. Open: iOS device test, standalone build load time.

### MB-02 Links open in the app
**As a** mobile user, **I want** Organizer links to open in the app, **so that** I land on the right screen.

**Acceptance criteria**
1. **Given** the app is installed, **when** I tap an `https://organizer.zettelkast.com/...` link (iOS universal link / Android App Link), **then** the app opens at that item, space, or invite.
2. **Given** the app is installed, **when** an `organizer://` link is opened, **then** the app opens at that target.
3. **Given** the app is not installed, **when** I tap a web link, **then** it opens in the browser (web app).
4. **Given** I am signed out, **when** a link opens the app, **then** ON-05 applies (sign in first, then go to the target).
5. **Given** the link targets an unknown route, **when** the app opens, **then** I see "Page not found" (NV-07).

**Platform:** mobile · **Priority:** Must
**Notes:** Needs apple-app-site-association and assetlinks.json on organizer.zettelkast.com (deploy task; was open question ON-05).

### MB-03 App lifecycle
**As a** mobile user, **I want** the app to be up to date when I come back to it, **so that** I don't see stale data.

**Acceptance criteria**
1. **Given** the app returns to the foreground, **when** it becomes active, **then** it refreshes the token if needed, reconnects the live stream and catches up (LU-06), without a full-screen loader if data is already shown.
2. **Given** the app has been in the background for more than 5 minutes with a document open, **when** it was backgrounded, **then** the document's live session is closed so I don't block text restores (VH-05); it reconnects when I return.
3. **Given** the session can't be renewed on return, **when** the app becomes active, **then** ON-06 applies.
4. **Given** I return to the app, **when** it opens, **then** I am on the same tab, screen and scroll position as before.

**Platform:** mobile · **Priority:** Must

### MB-04 Pull to refresh
**As a** mobile user, **I want** to pull a list down to refresh it, **so that** I can force an update when I doubt it is current.

**Acceptance criteria**
1. **Given** I am on Inbox, Agenda, Projects, Areas, Tasks, a project, an area, Resources/a folder, Archive or Trash, **when** I pull down at the top, **then** a refresh indicator shows and the list reloads.
2. **Given** the refresh fails, **when** it ends, **then** I see "Couldn't refresh" and the old list stays.
3. **Given** I am offline, **when** I pull to refresh, **then** I see "You're offline".

**Platform:** mobile · **Priority:** Must

### MB-05 Swipe actions on list rows
**As a** mobile user, **I want** to swipe list rows for common actions, **so that** I can sort and complete things with one hand.

**Acceptance criteria**
1. **Given** a task row, **when** I swipe right, **then** it is marked Done (or back to To do if Done), with "Undo".
2. **Given** any item row, **when** I swipe left, **then** I see "Archive" and "Delete"; tapping one does the action with "Undo".
3. **Given** a row in Inbox, **when** I swipe left, **then** I also see "Move" (opens Move to…).
4. **Given** a routine, **when** I swipe right, **then** TK-10 applies (Ask me opens the date picker).
5. **Given** I am a viewer, **when** I swipe a row, **then** nothing happens.
6. **Given** the action fails, **when** the server answers, **then** the row returns to its state with the error message.

**Platform:** mobile · **Priority:** Must

### MB-06 System settings and accessibility
**As a** mobile user, **I want** the app to respect my phone's settings, **so that** it is comfortable and accessible.

**Acceptance criteria**
1. **Given** a device with a notch, rounded corners or gesture bar, **when** any screen shows, **then** content stays inside the safe areas.
2. **Given** theme is "System" (Settings), **when** the device switches between light and dark, **then** the app follows at once.
3. **Given** the device uses a larger text size, **when** the app shows text, **then** text scales and layouts don't cut off titles or buttons.
4. **Given** VoiceOver or TalkBack is on, **when** I move through a screen, **then** every button, checkbox and icon has a clear label (e.g. "Mark 'Buy milk' as done").
5. **Given** the device is rotated, **when** the app is open, **then** phone layouts stay in portrait (rotation locked on phones).

**Platform:** mobile · **Priority:** Must

### MB-07 Share to Organizer
**As a** mobile user, **I want** to share text or a link from any app into my Inbox, **so that** I can capture ideas instantly.

**Acceptance criteria**
1. **Given** I share text or a URL from another app, **when** I choose Organizer in the share sheet, **then** a small screen shows the content, a title field (prefilled with the page title or first line), type (Document / Task), and space (default: last used).
   *Superseded 2026-12-28 (decision 57):* no type choice; the screen shows title, text with the link, and space; see CC-02.
2. **Given** I tap "Save", **when** it succeeds, **then** a document or task is created in that space's Inbox with the shared content (URL as a link), and the sheet closes with "Saved to Inbox".
   *Superseded 2026-12-28 (decision 57):* an Inbox entry is created (title = page title, text contains the link).
3. **Given** I am a viewer in the chosen space, **when** I open the space list, **then** that space is not offered.
4. **Given** I am signed out, **when** I share, **then** I see "Sign in to Organizer first" with "Open Organizer".
5. **Given** I am offline or saving fails, **when** I tap "Save", **then** I see "Couldn't save. Try again." and the content stays while the sheet is open.

**Platform:** mobile · **Priority:** Should
**Notes:** Native share extension (iOS) and share intent (Android) via an Expo config plugin. Decided: Should (decision 36).

### Could
- MB-08 Home screen widget (e.g. Today's tasks, quick add to Inbox).
- MB-09 App icon quick actions ("New task", "Inbox").
- MB-10 Biometric app lock.
- MB-11 Tablet layout.

### Won't (v1)
- Push notifications (Could, decision 8).
- Offline mode.

---

## Epic: Settings & account

### ST-01 Profile & settings screen
**As a** user, **I want** one place for my account and preferences, **so that** I can adjust the app.

**Acceptance criteria**
1. **Given** I am signed in, **when** I open "Profile & settings" (web: my avatar and name at the bottom of the sidebar; mobile: the Profile tab), **then** I see sections Profile, Appearance (Theme, Style), Calendar (first day of week), Account (sign out, delete account) and About.
2. **Given** settings fail to load, **when** I open them, **then** I see "Couldn't load settings" with "Retry".
3. **Given** I change a setting, **when** it saves, **then** it applies at once on this device and on my other devices after their next refresh.
4. **Given** saving a setting fails, **when** the server returns an error, **then** the previous value comes back and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Renamed from "Settings" (decision 49).
**Web status:** not done: Profile, Appearance (Theme, Style, Week starts on), Account (2026-12-25, step 7); open: About, c2 "Couldn’t load settings" with Retry.

### ST-02 Profile and display name
**As a** user, **I want** to set the name others see, **so that** colleagues recognise me.

**Acceptance criteria**
1. **Given** I open Profile, **when** it loads, **then** I see my avatar and email from my sign-in provider (read only, with "Managed by Google/GitHub") and my display name (editable).
2. **Given** I change my display name (1–100 characters, trimmed), **when** I save, **then** it is shown everywhere: member lists, assignees, version history authors, document presence and cursors, for all members of all my spaces.
3. **Given** I clear the name, **when** I try to save, **then** saving is blocked with "Name can't be empty".
4. **Given** I never set a display name, **when** others see me, **then** they see the name from my provider (or my email if the provider gave none).
5. **Given** saving fails, **when** the server returns an error, **then** my input stays and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decision 10): display name stored in Organizer. Display name 1–100 characters, trimmed (decided 2026-12-12).
**Web status:** not done: avatar and email read only, display name autosaved (trimmed; empty uses the sign-in name) (2026-12-25, step 7); open: "Managed by Google/GitHub", c3 (an empty name clears the custom name instead of being refused), c5 text.

### ST-03 Theme
**As a** user, **I want** to choose light or dark mode, **so that** the app is comfortable to look at.

**Acceptance criteria**
1. **Given** I open Appearance, **when** I choose Theme Light, Dark or System, **then** the app switches at once; the chosen Style (ST-11) is kept.
2. **Given** I chose System, **when** the OS theme changes, **then** the app follows.
3. **Given** I sign in on another device, **when** the app starts, **then** my saved theme is applied (System by default).

**Platform:** both · **Priority:** Must
**Notes:** Stored per account (backend: user preferences). Stored per account (decided 2026-12-12).
**Web status:** done (2026-12-24): Light, Dark, System, saved per account.

### ST-04 First day of week
**As a** user, **I want** to choose the first day of the week, **so that** calendars match my habits.

**Acceptance criteria**
1. **Given** I open the Calendar section, **when** I choose Monday, Sunday or Saturday, **then** the calendar month and week views and all date pickers start the week on that day.
2. **Given** I never chose, **when** the app starts, **then** Monday is used.
3. **Given** I change it while the calendar is open, **when** it saves, **then** the calendar redraws.

**Platform:** both · **Priority:** Must
**Notes:** Decision 29. Stored per account.
**Web status:** done (2026-12-25): Monday, Sunday, Saturday in Settings; Calendar follows.

### ST-05 Sign out
**As a** user, **I want** to sign out, **so that** nobody else uses my account on this device.

**Acceptance criteria**
1. **Given** I choose "Sign out", **when** I have no unsaved changes, **then** I am signed out, the Keycloak session ends, and I see the sign-in screen.
2. **Given** I have unsaved or pending changes (DC-07, CE-02), **when** I choose "Sign out", **then** I see "You have unsaved changes. Sign out anyway?".
3. **Given** I signed out, **when** I press the browser back button, **then** no private screen is shown; I stay on sign-in.
4. **Given** I signed out on one device, **when** I use another device, **then** I stay signed in there.
5. **Given** sign-out can't reach the server, **when** it fails, **then** I am still signed out locally (tokens removed).

**Platform:** both · **Priority:** Must
**Web status:** not done: "Sign out everywhere" ends the Keycloak session (end-session), every tab follows; tokens removed first (2026-12-25, step 7); open: c2 unsaved-changes question.

### ST-06 Delete account
**As a** user, **I want** to delete my account, **so that** my personal data is removed.

**Acceptance criteria**
1. **Given** I open Account, **when** I choose "Delete account", **then** I see what happens: my personal space goes to trash and is deleted after 30 days, I leave all shared spaces, content I created in shared spaces stays and shows "Deleted user", and this can't be undone.
2. **Given** I am the only owner of one or more shared spaces, **when** I choose "Delete account", **then** deletion is blocked and I see those spaces, each with "Manage members" and "Delete space".
3. **Given** I can delete, **when** I type my email exactly and confirm, **then** my Organizer data is deleted, the app drops its own tokens (my Keycloak session stays, no full sign-out yet), and I go to the second step "Confirm deletion of your sign-in account", handled by Keycloak's own "Delete account" page.
4. **Given** my account is deleted, **when** other members look at things I created, assigned or edited, **then** they see "Deleted user" instead of my name and avatar; tasks assigned to me show "Deleted user (former member)".
5. **Given** I sign in again later with the same provider account, **when** sign-in finishes, **then** a new empty account with a new personal space is created.
6. **Given** deletion fails, **when** the server returns an error, **then** nothing is deleted and I see "Couldn't delete your account. Try again."
7. **Given** I choose "Delete account", **when** the confirmation shows, **then** it includes the warning "This also deletes your sign-in for all apps that use this account. This can't be undone."
8. **Given** I confirm on Keycloak's page, **when** it finishes, **then** my sign-in account is deleted and Keycloak shows its own "account deleted" page (no return to Organizer).
9. **Given** I cancel on Keycloak's page (or it fails), **when** I return to Organizer, **then** I see "Your sign-in account was not deleted" with "Delete sign-in account" (cancelled) or "Try again" (error); my Organizer data stays deleted, and a later sign-in shows ON-02 c6.
10. **Given** I am on mobile, **when** I dismiss the Keycloak sheet, **then** the app goes to the sign-in screen (the outcome is unknown; if my sign-in account still exists, ON-02 c6 applies).

**Platform:** both · **Priority:** Must
**Notes:** Backend change (decisions 10, 37, 38). Required by the App Store for apps with sign-up. The Keycloak user is deleted too, by the user on Keycloak's own page (`kc_action=delete_account`); the API holds no Keycloak admin secret (decision 38; para-model.md i.8).
**Web status:** not done: explanation, blocking spaces from `GET /api/me/deletion-check` (Delete disabled), the email typed, `DELETE /api/me` (`email_mismatch`, `sole_owner` messages), own tokens dropped and `kc_action=delete_account`; the return with `cancelled` / `error` shows "Your sign-in account was not deleted" with "Delete sign-in account" / "Try again" (2026-12-25, step 7); open: "Manage members" / "Delete space" per blocking space, c7 warning text about other apps, c6 exact text.

### ST-07 About
**As a** user, **I want** to see the app version and legal links, **so that** I can report problems and read the policies.

**Acceptance criteria**
1. **Given** I open About, **when** it shows, **then** I see the app version (and build number on mobile) and links "Privacy policy" and "Terms of use".
2. **Given** I tap a link, **when** it opens, **then** it opens in the browser: "Privacy policy" at `/privacy` and "Terms of use" at `/terms` on organizer.zettelkast.com.

**Platform:** both · **Priority:** Must
**Notes:** Privacy policy is required for store publishing. The project owner writes the policy texts.
**Web status:** not done: `/privacy` and `/terms` exist as placeholders, linked from the sign-in page (2026-12-25, `docs/web-gaps.md`); open: the About screen (1) and the policy texts (2); the build number is mobile.

### ST-11 Style
**As a** user, **I want** to choose between a calm and a vivid look, **so that** the app matches my taste independently of light or dark mode.

**Acceptance criteria**
1. **Given** I open Appearance, **when** I choose Style Calm or Vivid, **then** the app switches at once; the Theme (ST-03) is unchanged (any Theme works with any Style).
2. **Given** I never chose, **when** the app starts, **then** Calm is used.
3. **Given** I sign in on another device, **when** the app starts, **then** my saved style is applied.
4. **Given** saving fails, **when** the server returns an error, **then** the previous style comes back and I see "Couldn't save. Try again."

**Platform:** both · **Priority:** Must
**Notes:** Decision 49. Stored per account in `users.settings`, like Theme. Backend change (item 17): `style: calm|vivid` in the preferences schemas, no migration.
**Web status:** done (2026-12-24): Calm and Vivid, saved per account.

### Could
- ST-08 Export all my data.
- ST-09 Date and time format settings.
- ST-10 Active sessions list and "Sign out everywhere".

### Won't (v1)
- Changing email or password inside Organizer (done at the sign-in provider).
- Other interface languages.

---

## Epic: Activity

### AC-01 Activity feed
**As a** member, **I want** to see what happened in my spaces, newest first, **so that** I can check what I and others did.

**Acceptance criteria**
1. **Given** a space is open, **when** I open Activity (web: sidebar, Views, under Calendar; mobile: the last Home chip), **then** I see entries newest first, grouped by day in my time zone ("Today · Sun 27 Dec", "Yesterday · Sat 26 Dec", "Thu 24 Dec"), each with its time, an icon for its kind, a verb and the object's title.
2. **Given** the feed has entries of every kind, **when** I read them, **then** completions say "Completed <task>" (a routine adds "Due <date> → next <date>"), creations "Created", edits "Edited" with the changed fields ("Time, location"), version restores "Restored version N of", links "Linked <item> to project <title>" / "Unlinked … from", trash "Moved to Trash" / "Restored from Trash", archive "Archived" / "Unarchived".
3. **Given** I scroll to the end of the loaded entries, **when** more exist, **then** "Loading earlier activity…" shows and the next page loads; a day continues across pages; at the end I see "That's everything".
4. **Given** I click an entry's title, **when** the object still exists and I can see it, **then** a task opens in the task panel, an event in the event panel, a document, project, area or folder on its page; an object deleted forever or out of my reach shows "Deleted" and is not a link; a trashed one shows its title, not a link.
5. **Given** someone changes something in a space the feed shows, **when** the change arrives live, **then** the feed refreshes without losing my scroll position.
6. **Given** I left a space or was removed, **when** I open Activity, **then** I see nothing of that space.

**Platform:** both · **Priority:** Should
**Notes:** ADR-028, decision 56. `GET /api/activity`. Mockups `WActivity.dc.html`, `WActivityAll.dc.html`, `MActivity.dc.html`.
**Web status:** done (2026-12-27).

### AC-02 Activity filters
**As a** member, **I want** to filter the feed, **so that** I find what I look for.

**Acceptance criteria**
1. **Given** I open Activity for the first time on this device, **when** it loads, **then** it shows my completions in the current space, any time.
2. **Given** I choose Space "All my spaces", **when** the feed loads, **then** it shows every space I am a member of and each entry shows its space's name.
3. **Given** I choose Who "Everyone" or one or more members (former members are listed too), **when** the feed loads, **then** it shows only what those people did, with their avatars on the rows.
4. **Given** I choose one or more kinds in What, **when** the feed loads, **then** it shows only those kinds.
5. **Given** I choose a Period (today, last 7 days, last 30 days, a custom range), **when** the feed loads, **then** only entries inside it (days in my time zone) show.

**Platform:** both · **Priority:** Should
**Notes:** Decision 56.

### AC-03 Filters remembered per device
**As a** member, **I want** my Activity filters kept on this device, **so that** I do not set them again.

**Acceptance criteria**
1. **Given** I changed a filter, **when** I open Activity again on this device, **then** the same filters apply.
2. **Given** the filters differ from the defaults, **when** I look at the filter row, **then** "Reset to default" shows; using it brings back my completions in this space, any time.
3. **Given** the browser storage is unavailable, **when** I change a filter, **then** it applies for this page and nothing breaks.

**Platform:** both · **Priority:** Should
**Notes:** localStorage on the web, the device's storage on mobile.

### AC-04 Undo a completion from Activity
**As an** editor, **I want** to undo a completion from the feed, **so that** a mistaken tap is fixed where I see it.

**Acceptance criteria**
1. **Given** a routine's latest completion and the task has not changed since, **when** I press "Undo", **then** the completion is removed, the due date goes back and I see "Completion undone".
2. **Given** a one-off task I completed and it has not changed since, **when** I press "Undo", **then** it goes back to the status before (To do or In progress) and I see "Completion undone".
3. **Given** an older completion of a routine with a later one, **when** I look at its row, **then** I see "Undo the later one first" instead of the button.
4. **Given** the task changed after the completion, or it is archived or in the trash, or I am a viewer, **when** I look at the row, **then** there is no Undo.
5. **Given** the task changed between loading and pressing Undo, **when** the server refuses, **then** I see "Can't undo: the task changed after this completion. Use History." and the feed refreshes.

**Platform:** both · **Priority:** Should
**Notes:** ADR-028 (undo rule). Routine: `POST /api/tasks/:id/completions/:cid/undo`; one-off: `PATCH /api/tasks/:id { baseVersion, status }`.

### AC-05 Activity on mobile
**As a** mobile user, **I want** Activity in the app, **so that** I can check and undo completions on my phone.

**Acceptance criteria**
1. **Given** I am on Home, **when** I scroll the chip menu, **then** Activity is the last chip (after Tasks) and opens the feed for the active space.
2. **Given** the feed is open, **when** I use it, **then** it has the same filters, grouping, paging and Undo as the web (AC-01 to AC-04), in the layout of `MActivity.dc.html`.

**Platform:** mobile · **Priority:** Should
**Notes:** Not built yet (the mobile app is a placeholder).

### Won't (v1)
- Per-day completion quotas.
- Undo of edits, links, trash or archive from the feed (use History, Trash, Archive).
- Push notifications for activity.

---

## Epic: Send to

Decisions 73–78. Story ids SN-01 onwards.

### SN-01 Drag an item onto Tasks, Calendar or Resources
**As an** editor or owner on the web, **I want** to drag a row onto Tasks, Calendar or Resources in the sidebar, **so that** I can classify and file it in one move.

**Acceptance criteria**
1. **Given** I am viewing a list of tasks, events, documents or Inbox entries (Inbox, Tasks, Resources, project and area pages, Agenda), **when** I start dragging a row over the sidebar, **then** valid targets (Tasks, Calendar, Resources, Inbox, Projects, Areas) show what will happen ("Move to Tasks", "Link to a project…"), and non-targets (Agenda, Activity, Archive, Trash) show nothing.
2. **Given** I drag an item onto Tasks, Calendar or Resources and its kind differs from the target, **when** I drop it, **then** it becomes a task, event or document (carry-over as in decision 60; an event without a date becomes all-day on my device's today) and is filed straight to that home (Resources: the root), with the toast `“<title>” is a <kind> now and moved to <target> · Undo · Open`.
3. **Given** I drag an item onto Tasks, Calendar or Resources and its kind already matches the target (e.g. an unsent task in the Inbox onto Tasks, or a document in a folder onto Resources), **when** I drop it, **then** it moves straight to that home (Resources: the root), with the toast `Moved “<title>” to <target> · Undo · Open`.
4. **Given** I press Undo in the toast after a cross-kind move, **when** Undo runs, **then** both the item's previous kind and its previous place are restored.
5. **Given** I press Open in the toast after moving one item, **when** Open runs, **then** the item itself opens (task panel, event panel or document page).

**Platform:** web · **Priority:** Should
**Notes:** Explicit exception to decision 59 (capture-classify decision 7) for this gesture and "Send to…" only; changing the type anywhere else still returns the item to the Inbox.
**Web status:** done (2026-12-30).

### SN-02 Drag an item onto Projects or Areas
**As an** editor or owner on the web, **I want** to drag a row onto Projects or Areas in the sidebar, **so that** I can link it without leaving the list.

**Acceptance criteria**
1. **Given** I drag a row over Projects or Areas in the sidebar, **when** I hover, **then** it shows "Link to a project…" or "Link to an area…".
2. **Given** I drop the row onto Projects or Areas, **when** the drop completes, **then** the shared multi-select chips picker opens for projects or areas.
3. **Given** I choose one or more projects or areas and confirm, **when** the links are saved, **then** the item is linked to them, keeps its kind and home unchanged, and a toast shows with Undo (unlinks) and Open.
4. **Given** I press Open in the toast, **when** Open runs, **then** the chosen project or area page opens (if several were chosen, the first).

**Platform:** web · **Priority:** Should
**Notes:** Uses the shared multi-select chips picker (S-15) and `POST /api/links/batch`.
**Web status:** done (2026-12-30).

### SN-03 Drag an item onto Inbox
**As an** editor or owner on the web, **I want** to drag a filed item onto Inbox in the sidebar, **so that** I can put it back for re-triage without losing its type or fields.

**Acceptance criteria**
1. **Given** I drop one or more filed items onto Inbox in the sidebar, **when** "Don't ask again" is not set on this device, **then** a confirmation dialog appears (`Move 3 items back to the Inbox? They keep their type; file them again with Ready.`, singular for one item) with a "Don't ask again" checkbox.
2. **Given** I confirm the dialog, **when** the move succeeds, **then** the item returns to the Inbox keeping its kind and fields, and a toast shows with Undo and Open.
3. **Given** I tick "Don't ask again" and confirm, **when** I later drop an item onto Inbox on this device, **then** it moves at once without the dialog, with a toast, Undo and Open.
4. **Given** I suppressed the confirmation on this device, **when** I open Profile & settings (S-34), **then** I can reset "Don't ask again" so the dialog asks again.
5. **Given** I cancel the dialog, **when** it closes, **then** nothing changes.

**Platform:** web · **Priority:** Should
**Notes:** "Don't ask again" is stored per device (localStorage on web, device storage on mobile).
**Web status:** done (2026-12-30).

### SN-04 Drag several selected items
**As an** editor or owner on the web, **I want** to drag a selection of rows onto a sidebar target at once, **so that** I can file or link a batch in one gesture.

**Acceptance criteria**
1. **Given** several rows are selected (mixed kinds allowed), **when** I drag any row that is part of the selection, **then** the whole selection drags together with a "<N> items" badge (e.g. "3 items").
2. **Given** I drop the selection onto a valid target, **when** it runs, **then** the target's action applies to each item (Tasks/Calendar/Resources: kind change if needed and filed; Projects/Areas: linked via the picker; Inbox: moved back after confirmation if enabled).
3. **Given** all items succeed, **when** the toast appears, **then** one Undo covers every moved or linked item, and Open opens the target list (Tasks; Calendar on the day of the first moved event; Resources root; Inbox), scrolled to the moved items and highlighted for a few seconds (for Projects/Areas, the first chosen project or area page).
4. **Given** some items fail while others succeed, **when** the batch finishes, **then** the failed items stay selected on the source screen with their reason, one Undo covers the succeeded items, and Open shows only the moved items.

**Platform:** web · **Priority:** Should
**Notes:** Uses `POST /api/items/kind-batch` + `POST /api/items/send-batch` for cross-kind moves, `POST /api/links/batch` for Projects/Areas.
**Web status:** done (2026-12-30).

### SN-05 "Send to…" action (keyboard and mobile)
**As an** editor or owner using the keyboard on the web or using mobile, **I want** a "Send to…" action with the same targets as sidebar drag-and-drop, **so that** I have the full feature without dragging.

**Acceptance criteria**
1. **Given** I am on the web with a row focused or a selection active, **when** I press `S`, **then** a "Send to…" menu opens with Tasks, Calendar, Resources, Inbox, Projects and Areas.
2. **Given** I am on mobile, **when** I long-press a row (or use the selection menu), **then** "Send to…" is offered with the same six targets; dragging onto the mobile tab bar is not supported.
3. **Given** I choose any target in "Send to…", **when** it runs, **then** it behaves identically to dropping on that sidebar target (SN-01 to SN-04): same kind change and carry-over, same Inbox confirmation dialog, same Projects/Areas picker, same toasts, Undo and Open.

**Platform:** both · **Priority:** Should
**Notes:** Decision 78. `S` is ignored while typing in a text field.
**Web status:** done (2026-12-30): conditions 1 and 3; condition 2 is mobile.

### SN-06 Permissions, states, conflicts and errors
**As a** member, **I want** Send to and sidebar drag to respect permissions, item state, concurrent edits and connection failures, **so that** nothing is lost or silently overwritten.

**Acceptance criteria**
1. **Given** I am a viewer in the active space, **when** I view any list, **then** rows are not draggable and "Send to…" (`S` / long-press) is not offered.
2. **Given** an item is archived or in the trash, **when** I view it in Archive or Trash, **then** it cannot be dragged and "Send to…" is not offered.
3. **Given** an item is already in the target with the same kind (e.g. a filed task dropped on Tasks, a document at the Resources root dropped on Resources, an item in the Inbox dropped on Inbox), **when** I drop it or choose that target, **then** it is a no-op and no toast appears.
4. **Given** someone changed an item since I loaded it (stale `baseVersion` / 409 conflict), **when** I drop or send it, **then** that item is not changed and shows the conflict reason; in a batch it stays selected on the source screen with its reason while the other items succeed.
5. **Given** I am offline or the server returns an error, **when** I drop or send, **then** nothing changes and a toast shows the reason.

**Platform:** both · **Priority:** Should
**Notes:** Decision 73.
**Web status:** done (2026-12-30).

**Backend note:** No new API is expected — the feature uses the existing `POST /api/items/kind-batch` (and `POST /api/items/:id/kind`), `POST /api/items/send-batch` (and `POST /api/items/:id/send`), `POST /api/links/batch`, and `POST /api/<kind>/:id/move`. Two caveats to keep in mind:
1. **No `move-batch` route:** moving several filed items back to the Inbox (or several documents from folders to the Resources root) has no batch endpoint; the client can call `POST /api/<kind>/:id/move` per item, or a `POST /api/items/move-batch` route can be added later.
2. **Two-step `kind-batch` + `send-batch` is not atomic:** if `kind-batch` succeeds and `send-batch` fails (e.g. network drop or concurrent change), the item stays in the Inbox with its new kind; similarly, Undo of a cross-kind move runs two steps (change kind back, then send/move back — if a document's original folder was deleted or archived meanwhile, it cannot return to that folder).

---

## v1 scope summary

| Epic | Must | Should | Could / Won't (one line each in the epic) |
|---|---|---|---|
| Onboarding & sign-in (ON) | 6 | — | ON-07 · Won't: tour, guest mode |
| Navigation & app shell (NV) | 9 | NV-09 | NV-10–12 |
| Spaces & sharing (SP) | 12 | — | SP-13–15 |
| PARA structure (PA) | 17 | — | PA-14, PA-16 · Won't: progress indicators (was PA-15) |
| Documents & co-editing (DC) | 11 | — | DC-12–17 |
| Tasks incl. routines (TK) | 11 | — | TK-12–16 |
| Events & calendar (EV) | 10 | EV-11 | EV-12–16 |
| Trash (TR) | 6 | — | TR-07 |
| Version history (VH) | 6 | — | VH-07–09 |
| Live updates & conflicts (LU) | 6 | — | LU-07–08 |
| Connection & errors (CE) | 6 | CE-07 | CE-08–09 |
| Mobile specifics (MB) | 6 | MB-07 | MB-08–11 |
| Settings & account (ST) | 8 | — | ST-08–10 |
| Activity (AC) | — | AC-01–05 | Won't: quotas, undo of edits, push |
| Send to (SN) | — | SN-01–06 | |
| **Total** | **112** | **15** | |

NV-03 is replaced by PA-01 and PA-08 and is not counted.

**v1 in one paragraph.** Web and mobile clients with full parity. Sign in with Google/GitHub; personal space plus shared spaces with owner/editor/viewer roles and email-bound invite links. Each space follows PARA: Inbox, Projects (deadline, Active/Completed), Areas, Resources (nested folders), Archive and Trash; items live in one home and are linked many-to-many to projects and areas. Block documents with real-time co-editing, presence and links to items; tasks with fixed statuses, assignee, date-only due dates and routines; events with time zones and recurrence; one calendar for events, due tasks and project deadlines. Everything is versioned, restorable from trash for 30 days, archived without expiry, updates live, resolves same-field conflicts by choice, and shows connection state honestly. In-app notifications only; no offline mode, no uploads, no push.

## Backend changes required by these stories

Changes to the "decided and implemented" backend, collected from the decisions above. Each needs its own design step before the web client depends on it.

1. **PARA data model** (21, 25, 26, 27): Inbox, projects (deadline, status), areas, folders in Resources; item home; many-to-many links with position; replaces generic nested areas.
2. **Archive** (22): `archived_at` on all entities, archive dialog logic for projects/areas, archived filtering everywhere, search label.
3. **Inbox** (23): system Inbox per space; default home for new items.
   *Superseded 2026-12-28:* see item 3a.
3a. **Capture and classify** (57–62): entity registry with dormant rows, Inbox entry kind, homes Tasks and Calendar, Send, type change, escalation, history across types, folder links to documents only, production migration (`docs/architecture/capture-classify.md`).
4. **Routines** (21): repeat rule on tasks, completion log, next-due modes.
5. **Recurring events and time zones** (6, 7): rule storage, occurrence expansion by date range, exceptions, `timezone`.
6. **Search** (9): global search route across the user's spaces, document text included, archived labelled, trash excluded.
7. **Invites** (15, 17): `GET /api/invites/:token` with distinct error codes; `revoked_at` instead of delete; list all statuses.
8. **Auth** (16): `403 missing_email`.
9. **Trash** (30, 31, 39): delete forever / empty trash (owner only), history removed with the item; route for deleted spaces (TR-04); delete a space forever, confirmed by its name (TR-04).
10. **Account** (10, 37, 38): display name, preferences (theme, first day of week), delete account with anonymisation; realm configuration: the "Delete Account" required action and the `delete-account` role in realm `myapps`, so the user deletes the Keycloak user on Keycloak's page; tombstones refuse a deleted account's sign-in (`403 account_deleted`).
11. **Calendar and lists** (28, open questions 3, 6, 7): date-range queries across events/tasks/project deadlines; task filters and sorts; batch resolve of linked item ids.
12. **Client version** (35): minimum supported client version.
13. **Agenda feed** (43; NV-13, NV-14): today `GET /api/spaces/:id/calendar?from&to&tz&types` covers only part of it (expanded occurrences, tasks due in range with done ones, project deadlines in range). Missing: overdue (open tasks and Active project deadlines before `from` in one call; there is no deadline-before query), the assignee filter (incl. none and former) and the project/area link filter incl. "not linked", tasks done today but due another day, and the event's location and linked project for the Now block (Occurrence has neither). Smallest change: `overdue=true`, `assignee=`, `linkedTo=` / `unlinked=true` on the calendar route and `location` plus linked project ids on Occurrence; or a dedicated `GET /api/spaces/:id/agenda`. **Done 2026-12-22.**
14. **Done by on plain tasks** (43; NV-13 c4): `tasks.completed_at` exists (`completedAt`) but there is no `completed_by`; only routines log `task_completions.completed_by`, and `updated_by` is a proxy only until the next edit. Smallest change: `tasks.completed_by` (references `users`) set by trigger when the status becomes done, cleared otherwise, exposed as `completedBy`. **Done 2026-12-22.**
15. **Sorting** (45, 47; PA-17, PA-18, TK-07): the tasks view sorts `due|created|title` only (no `updated`); `…/projects` and `…/areas` sort only by position (Active) or `completed_at desc` (Completed), with no sort parameter. Smallest change: `sort=manual|deadline|title|updated|created&order=` on `…/projects` and `…/areas` (deadline for projects only, undated last), `sort=updated` on tasks, a cursor tuple per sort as in the tasks list. Grouping by status: item 18. **Done 2026-12-22.**
16. **Open tasks and counts in list cards** (45; PA-17 c5, PA-18 c5): the lists return projects and areas only; `GET /api/projects/:id/links` per row is N+1. Smallest change: `?include=openTasks` on `…/projects` and `…/areas` returning per row up to 10 open linked tasks (lateral join, limit 10), `openTaskCount`, `documentCount`, `eventCount`, linked areas (projects) or linked projects with deadline (areas). **Done 2026-12-22.**
17. **Style preference** (49; ST-11): add `style: calm|vivid` (default `calm`) to `Preferences` / `StoredPreferences` (`packages/shared/src/api.ts`) and `PATCH /api/me` `preferences`; stored in the `users.settings` jsonb, so no schema migration (API and Zod change only). **Done 2026-12-22.**
18. **Tasks view grouped by status** (51; TK-07): `content/tasks-list.ts`: status (To do → In progress → Done) as the first sort key before the chosen sort, in the keyset cursor too. **Done 2026-12-22.**
19. **Agenda: done today** (50; NV-13 c1, c4, c9): the Agenda feed also selects tasks with `completed_at` within the shown days (whatever their due date) and routine completions (`task_completions`) of those days, with who and when. **Done 2026-12-22.**
20. **`activity_at` on projects and areas** (52; PA-17, PA-18): a new column set on content changes and on link add/remove (no new version; link history stays in `link_log`); the "Recently updated" sort uses it. Needs an edit of `db/schema.sql` (allowed while there is no production data, else an additive migration) and `pnpm db:codegen`; triggers on `item_links` and `project_areas` insert and delete; not a versioned field, not in `changed_fields`, makes no version (like the derived event instants). **Done 2026-12-22.**

## Draft screen list

| # | Screen | Platform | Stories |
|---|---|---|---|
| S-01 | Sign-in | both | ON-01, ON-02, ON-05 |
| S-02 | Session expired dialog | both | ON-06 |
| S-03 | App shell: sidebar with drop targets (web) / pill tab bar + Home with chips (mobile; the old tabs Spaces / Tasks / Calendar / Search / Settings are replaced, decision 41) | both | NV-01, NV-08, NV-09, PA-01, CE-01, CE-03, SN-01–SN-04 |
| S-04 | Space switcher (menu / bottom sheet), incl. Space settings, Archive and Trash (mobile) and "Deleted spaces" | both | NV-02, SP-04, TR-04 |
| S-05 | Create space dialog | both | SP-01 |
| S-06 | Space settings: General, Members, Invites, Danger zone | both | SP-02–SP-10 |
| S-07 | Invite link dialog | both | SP-09 |
| S-08 | Invite acceptance and invite error screens | both | SP-11, SP-12, ON-05 |
| S-09 | Inbox | both | PA-02, TK-01, MB-04, MB-05 |
| S-10 | Projects list and project page (list variants in S-40) | both | PA-01, PA-03, PA-04, PA-10, PA-17 |
| S-11 | New / edit project form | both | PA-03 |
| S-12 | Areas list and area page (list variants in S-40; area page layout in S-41) | both | PA-05, PA-06, PA-18 |
| S-13 | Resources and folder page | both | PA-08 |
| S-14 | Move to… dialog | both | PA-08, PA-02 |
| S-15 | Link to project/area picker (web popover / mobile sheet: search, Linked section, Projects ▸, Areas ◆, instant tick); Link existing item picker | both | PA-04, PA-06, PA-07, PA-09, TK-02 |
| S-16 | Archive dialog (project/area options) | both | PA-11 |
| S-17 | Archive section | both | PA-12 |
| S-18 | Document editor (web; mobile WebView) | both | DC-01–DC-11, MB-01 |
| S-19 | Task list rows and quick add (shared component) | both | TK-01, TK-03, MB-05 |
| S-20 | Task details (overlay sheet / full screen) | both | TK-02–TK-06, TK-08, TK-09–TK-11, PA-09 |
| S-21 | "Tasks" view with filters, sort menu, Compact / With descriptions | both | TK-07 |
| S-22 | Calendar: month / week / day | both | EV-07, EV-08, EV-09, EV-11 |
| S-23 | Event form and event details | both | EV-01–EV-06, EV-10, PA-09 |
| S-24 | Repeat rule editor (one editor for events and routines: mobile pushed screen, web popover, Frequency incl. Monthly "On day N" / "On the Nth <weekday>", Ends, next due date mode for routines, summary line) | both | EV-05, TK-09 |
| S-25 | Recurring scope dialog | both | EV-06, EV-10, EV-11 |
| S-26 | Trash section and trash preview | both | TR-01–TR-03, TR-05, TR-06 |
| S-27 | Version history panel (fields; document Text/Details tabs) | both | VH-01–VH-06 |
| S-28 | Conflict dialog and "changed by" field warning | both | LU-03, SP-02, TK-03–TK-06, EV-02 |
| S-29 | Item removed / access changed notice | both | LU-04, LU-05, DC-08 |
| S-30 | Global search (Cmd/Ctrl+K overlay / Search tab) | both | NV-05 |
| S-31 | Quick create menu | both | NV-06 |
| S-32 | Not found / no access / in trash screens | both | NV-07, ON-05 |
| S-33 | System states: maintenance, crash, update required, slow/timeout | both | CE-04–CE-07 |
| S-34 | Profile & settings: Profile, Appearance (Theme, Style), Calendar, Account (sign out, delete), reset "Don't ask again" confirmations, About | both | ST-01–ST-07, ST-11, SN-03 |
| S-35 | Share to Organizer sheet | mobile | MB-07 |
| S-36 | Empty states for first use | both | ON-03, PA-02 |
| S-37 | Agenda (Now block, Overdue / Today / Tomorrow, NOW line) | both | NV-13 |
| S-38 | Agenda filters (mobile bottom sheet / web overlay sheet) | both | NV-14 |
| S-39 | Assignee picker and project/area multi-select picker (filters) | both | NV-14, TK-07 |
| S-40 | Projects / Areas list variants: sort menu with direction, Compact / Detailed | both | PA-17, PA-18 |
| S-41 | Area page (badge, Projects block, Tasks / Docs / Events tabs or columns) | both | PA-06 |
| S-42 | Collapsed sidebar: icon rail and narrow-window drawer | web | NV-01, NV-09 |
| S-43 | "Send to…" menu / picker (web `S` shortcut / mobile long-press) | both | SN-05, SN-06 |
| S-44 | "Move back to Inbox" confirmation dialog (with "Don't ask again") | both | SN-03, SN-05 |

---

## Resolved questions
- ON-04: last space is stored per device (no backend change).
- NV-01: viewers see the trash, read only.
- NV-05: search returns everything the user can open, regardless of role.
- SP-01: title limit 200 characters, as in DB and API (an earlier choice of 100 was dropped because it contradicted the backend). Document titles may be empty ("Untitled").
- SP-11/SP-12: add `GET /api/invites/:token` with distinct error codes (backend change).
- ON-02: add `403 missing_email` (backend change); Keycloak's own behaviour is a manual pre-deploy check.
- SP-10: all invites listed, newest first, paged by 100; "Pending only" filter on by default. Needs backend change (decision 17).
- SP-11: "Decline" only navigates away; the invite stays Pending until it expires.
- ST-02: display name 1–100 characters, trimmed (2026-12-12; was open question 8).
- ST-03/ST-04: preferences stored per account, in `users.settings` (2026-12-12; was open question 9).
- ST-06: the Keycloak user is deleted too, by the user on Keycloak's own "Delete account" page; the screen warns about it (2026-12-12, decision 38; was open question 10).
- ST-07: the project owner writes the privacy policy and terms texts; the app links to /privacy and /terms on organizer.zettelkast.com (2026-12-12; was open question 11).

## Backend notes (from the read-only check, not stories)
- DB does not reject whitespace-only titles; only the API does.
- API (Zod, UTF-16 units) and DB (`char_length`, code points) count the 200 limit differently; titles with many emoji may be refused by the API below 200 characters.
- (2026-12-22) Already supported for the new stories: the calendar route returns expanded occurrences (past and future), tasks due in range (done included) and project deadlines in range (NV-13 Today and Tomorrow); today's overdue tasks can be read with `GET …/tasks?dueBefore=`; `tasks.completed_at` (`completedAt`) exists for every task; routines log `task_completions(completed_at, completed_by)`; the tasks view sorts `due|created|title` asc/desc with a keyset cursor; Theme and first day of week are stored per account in `users.settings` (`PATCH /api/me` `preferences`). Per-device preferences (sidebar collapsed, list sort and view, Agenda filters) are client only, no backend.
- (2026-12-29) **Send to (SN-01–SN-06):** no new API is expected; uses existing `POST /api/items/kind-batch` (and `POST /api/items/:id/kind`), `POST /api/items/send-batch` (and `POST /api/items/:id/send`), `POST /api/links/batch` and `POST /api/<kind>/:id/move`. Caveats: (1) there is no `move-batch` route for moving several filed items back to Inbox or several documents from folders to the Resources root (call `…/move` per item, or add `POST /api/items/move-batch` later); (2) two-step `kind-batch` + `send-batch` is not atomic (if `send-batch` fails, the item stays in the Inbox with its new kind; cross-kind Undo is likewise two-step and cannot return a document to a folder deleted or archived meanwhile).

## Open questions
1–12 answered on 2026-12-12, 13–31 answered on 2026-12-22; numbers kept because stories refer to them.

1. PA-08: does the backend limit folder nesting depth? Answered: yes, 20 levels, cycles refused (para-model.md k, b.3).
2. PA-11: can the API return, for a project/area, how many linked items are used by no other active project/area (for the archive dialog)? Answered: yes, `GET …/archive-preview` (para-model.md c.3).
3. DC-11: can the API resolve many linked item ids (title, type, trashed/purged/no access) in one request? Answered: yes, `POST /api/items/resolve` (para-model.md i.7).
4. TK-05: does the backend store the task due date as a date (not a timestamp)? Answered: it becomes `due_date date` (para-model.md e.1).
5. TK-06: maximum task description length? Answered: 10 000 characters, plain text (para-model.md b.2).
6. TK-07: does the tasks list API support the needed filters (status, assignee, due range, area subtree) and sorts? Answered: added (para-model.md i.5).
7. EV-07/TK-07: does the API offer date-range queries across events (with recurrence expansion), tasks by due date and project deadlines? Answered: `GET /api/spaces/:id/calendar` (para-model.md i.5, f.5).
8. ST-02: maximum display name length. Closed: see Resolved questions.
9. ST-03/ST-04: preferences stored per account. Closed: see Resolved questions.
10. ST-06: is the Keycloak user deleted too? Closed: see Resolved questions.
11. ST-07: who writes the privacy policy and terms texts. Closed: see Resolved questions.
12. MB-02: apple-app-site-association and assetlinks.json on organizer.zettelkast.com (deploy task). Answered: a deploy task, no API change (para-model.md k).

New questions of 2026-12-22 (from the approved mockups); 13–31 were answered on 2026-12-22:

13. TK-07: is "sort inside each status group" done by the server (status as the first sort key) or by the client grouping one sorted list (which breaks with pagination)? Answered 2026-12-22: the server groups by status (first sort key To do → In progress → Done, the chosen sort second, the cursor covers both); decision 51, backend item 18.
14. NV-13: does Today include tasks completed today but due earlier or later, or only tasks due today? Answered 2026-12-22: Today = tasks due today plus every task completed today, whatever its due date; decision 50, backend item 19.
15. NV-14: does "Show tomorrow" off hide only the Tomorrow group (assumed in NV-14 c6)? Answered 2026-12-22: yes, only the Tomorrow group; the footer reads "That's everything for today".
16. NV-13: is an overdue routine shown once with its current due date (assumed in NV-13 c8), or once per missed date? Answered 2026-12-22: once, with its current due date.
17. NV-13: is Agenda for the active space only (assumed) or across all my spaces? Answered 2026-12-22: the active space only.
18. PA-17/PA-18: in which order are the up to 10 open tasks of a Detailed card shown (due date, or the project's/area's manual link order)? Answered 2026-12-22: by due date: overdue first, then upcoming, no due date last; decision 52.
19. PA-17/PA-18: does a link change count for "Recently updated" (links make no version and do not change `updated_at`)? Answered 2026-12-22: yes, link changes count (`activity_at`); decision 52, backend item 20.
20. NV-08: how are Archive and Trash reached on mobile (no tab or Home chip for them; e.g. from Profile or the space switcher)? Answered 2026-12-22: from the space switcher sheet (after Space settings, before Deleted spaces); decision 53.
21. NV-08/SP-04: where do Space settings live on web (assumed in SP-04: the space switcher menu, as decision 42 has no sidebar entry) and on mobile (space switcher sheet, Home header)? Answered 2026-12-22: from the space switcher on both platforms (web menu, mobile sheet); no sidebar or Home chip entry; decision 53.
22. TK-07: decision 47 names five sorts including Manual, but the Tasks view has no manual order (decision 20); is Manual dropped there (assumed), or does it mean something else? Answered 2026-12-22: no Manual sort (decision 20 stands); Due date (default), Title, Recently updated, Date created; decision 51.
23. PA-18: do an area's open tasks and counts in the Detailed card include tasks linked only through its projects, or only tasks linked to the area directly (assumed)? Answered 2026-12-22: only tasks linked to the area directly; decision 52.
24. PA-01/PA-08: do web sidebar entries (Projects, Areas, Resources) still expand into lists and the folder tree with drag-and-drop (PA-08 c5), or only open the screen? Answered 2026-12-22: sidebar entries only open their screen; the folder tree with drag-and-drop is on the Resources screen; decision 53. Could: already NV-10.
25. EV-05/S-24: does the event repeat editor use the routine options of decision 48 (no "Nth weekday"), or keep EV-05's "on the Nth weekday"? Answered 2026-12-22: one editor for events and routines; Monthly offers "On day N" and "On the Nth <weekday>"; routines too (`@organizer/rules` `byNthDay` and `is_valid_rrule` are shared); decision 54.
26. NV-13: should a routine completed today also stay visible in Today as a done row ("Done HH:MM by <name>"), besides moving to its new due date? Answered 2026-12-22: yes, as a done row from the completion log, besides moving to its next due date; decision 50, backend item 19.
27. SP-04: is a web sidebar entry for Space settings wanted (decision 42 has none)? Answered 2026-12-22: no; Space settings open from the space switcher (decision 53).
28. NV-06/NV-08: is hiding the Add tab for viewers right (assumed, as "New" on web), or should it show disabled with an explanation? Answered 2026-12-22: visible but disabled, a tap shows "You can view this space but not add to it"; web "New" the same; decision 55.
29. PA-17 c7: are sort, direction and view remembered separately for Active and Completed projects (assumed)? Answered 2026-12-22: one setting per Projects screen: sort and direction apply to Active, the view to both groups, per device; decision 52.
30. PA-17 c8: in the Completed group, does Manual mean completed date, newest first (assumed)? Answered 2026-12-22: Completed projects are always sorted by completion date, newest first, with no sort control; decision 52.
31. NV-13 c7: is a multi-day event labelled "Day N of M" (assumed)? Answered 2026-12-22: yes, on each of its days; time only on the first and last day ("from 18:00", "until 12:00"); never in Overdue or the Now block; decision 50.
