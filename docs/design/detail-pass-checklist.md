# Part D: detail pass checklist (web, every screen except Agenda, Inbox and the sidebar)

Legend: matched / changed / left out (reason)

## WProjects (detailed) + WProjectsCompact
- Title "Projects" + "4 active · 2 completed": matched
- "+ New project" button: matched
- Sort: Manual ▾, Compact / Detailed toggle: matched
- Card deadline pill "Due 27 Feb" / "Overdue · 20 Dec" / "No deadline": changed (was the bare date, nothing when there was no deadline)
- Card description: matched
- Open-task rows: bullet dot, title, date on the right (red when overdue, no "Overdue ·" prefix): changed ("Overdue ·" is now screen-reader only)
- "+N more open tasks": changed (now a link to the project, as in the mockup)
- Footer "Home · Finances · 2 docs · 2 events" (areas, then counts that are not zero, joined with ·): changed (zero counts were shown and the areas were chips)
- Compact row deadline "27 Feb" / "Overdue" / "—": changed (was a pill)
- App-wide dates: changed (day-month order "19 Dec", "4 Mar 2027" in other years; Calendar's own day headers in lib/time.ts unchanged)
- Open-task dates "19 Dec", "Today", "Sat": changed (lib/dates.ts `formatDate` is now day-month in the device locale, `formatDue` gives Today / Tomorrow / weekday this week)

## WAreas + WAreasCompact
- "5 areas", "+ New area", toolbar: matched
- Project chips "▸ Title · 27 Feb" / "· overdue" (red) / "· no deadline": changed
- Open tasks, routine icon, footer counts: changed (same as projects)
- Compact "1 project" / "0 projects": matched

## WArea (area page)
- Breadcrumb "Areas /", title, description, "Area · ongoing" badge, ⋯ menu: matched
- "Projects" section heading with "+ Link project" on the right: changed (was an uppercase label with a ghost button below)
- Project rows with a colour bar and a "Due 27 Feb" pill: changed (API: `deadline` on an area's project entries)
- "Tasks · 4 open" heading: changed (was "Tasks 4")
- Task row meta "Overdue · 19 Dec", "Today · weekly", "No due date": changed (API: `dueDate`, `repeatRule`, `assigneeId` on task entries)
- Documents heading without a count; "+ New · Link existing": changed ("Link existing" opens a dialog that searches this space's documents and links one)
- Document meta "Edited 3 Dec", "Edited Mon", "Edited 1 h ago": changed (API: `updatedAt`, metadata or content); "· Anna": left out (no updatedBy in the link list; not asked for)
- Events "Thu 7 Jan" date column and "09:00–10:00" / "All day": changed (API: `startsAt`, `endsAt`, `allDay`, `startDate`)
- "+ Add task" / "+ Add event" in the section header: changed ("+ Add task" focuses the task quick add, which stays under the list; "+ Add event" opens the event sheet)
- Footer "Items created on this page are stored in Resources and linked to Home.": changed (text, and moved under the sections)

## Project (project page)
- Breadcrumb, title, description, "Complete", ⋯: matched
- "Active" badge: matched
- "Deadline · Fri 27 Feb" chip: changed (was the bare date)
- "Area · Home", "Area · Finances" chips and "+ Link area" in the header chip row: changed (was a separate "Areas" section)
- "Tasks · 7" heading: changed
- Done rows "Done": changed (added)
- Task due date and assignee avatar per row: changed ("Overdue · 18 Dec", "Tue 23 Dec", "Done"; avatar from the member lists)
- Documents and Events meta: changed (as on the area page); "+ Add task", "+ New · Link existing", "+ Add event" headers: changed

## Tasks (+ TasksCompact)
- "+ New task" in the header: changed (added; opens the empty task card)
- Sort: Due date ▾ / Soonest: matched
- Chips "Overdue · 2", "Today · 3": changed (API: `GET /api/spaces/:id/counts?tz=` adds `tasksOverdue`, `tasksToday`)
- "Assigned to me" chip: changed (added; it sets the Assignee filter to Me)
- Status ▾ / Assignee ▾ / Project ▾, Compact / With descriptions, Hide done: matched
- Group headings "TO DO · 4": matched
- Row: the place or link chips on the right before the date: changed (they were inline after the title)
- "Routine · Home" chip: changed (the repeat icon is replaced by the "Routine ·" prefix)
- Due date "Today": changed; "Overdue · 19 Dec": matched
- Done row date "16 Dec" (completion date): changed (API: `completedAt` on TaskListEntry)
- Assignee avatar: matched

## TaskDetail (task sheet)
- Header breadcrumb "Family / Resources" (space / home / folders): changed (added; was the word "Task")
- "History" button: changed (added; it lists `GET /api/tasks/:id/revisions` and restores with `POST …/revisions/:version/restore`)
- ⋯ menu and ×: matched (the ⋯ stays next to the title)
- Title, Status: matched
- "Due" label: changed (was "Due date"); "· overdue" after the date: changed (added)
- "Thu 18 Dec" text in place of the date input: changed (the text is drawn over the native date field, which stays labelled and editable; red when overdue)
- Assignee, Repeat: matched
- "Linked to" label: changed (was "Links")
- Chips "▸ Project", "◆ Area", tinted: changed
- "+ Link" button: changed (visible "+ Link"; accessible names stay "Add link" / "Edit links")
- Description field: matched
- Conflict hint "Anna changed Due date while you were editing. Review": matched (the existing ChangedHint)
- Footer "Created 12 Dec by Anna · edited 5 min ago": changed (was "Created … · Updated … by …")

## TaskLink (link popover)
- Search placeholder "Link to project or area…": changed
- Group "LINKED": matched
- Groups "PROJECTS" and "AREAS": changed (one "Not linked" group before)
- ▸ / ◆ marks; "Project" / "Area" on the right in Linked; "Due 14 Mar" / "Overdue" on the right in Projects: changed
- Footer "Links don’t move the task…": matched in meaning (the shared editor says "item", because documents and events use it too)

## TaskRepeat (repeat popover)
- None / Daily / Weekly / Monthly / Yearly / Custom, On (weekdays), Ends Never / On date / After: matched
- "After N times": changed (the radio reads "After N times"; once chosen "After [n] times")
- "After you mark it Done, next due date" legend: changed (was "Next due date counted")
- By schedule / From completion / Ask me: matched
- One-line summary "Every week on Mon and Thu · next due Thu 24 Dec": changed (tinted line with the app's rule text, e.g. "Weekly on Mon, Thu · next due Thu 24 Dec"; the list of the next 3 dates stays below, TK-09)
- Cancel / Save: changed ("Done" is now "Save" in the popover)

## Calendar
- Title "December 2026" + "Week 52": changed (was "Calendar" with the range as a heading; the range stays as a screen-reader live heading)
- Order ‹ Today ›: changed
- Month / Week / Day, "+ New event": matched
- All-day band and event blocks with times and ↻: matched
- "⚑ Deadline: tax return" in the all-day band: changed (read-only chips linking to the project, also in Month cells; no drag)

## Editor (document page)
- Breadcrumb "Resources / Home / Flat viewing checklist" with "/" and no space name: changed (was "Space › …" with chevrons; the space is shown only when there is no other place)
- Saved, avatars, History, ⋯: matched
- Chips "Project · Move to Rotterdam-Zuid", "Area · Home", "+ Link": changed
- Empty-line placeholder "Type “/” for commands": changed (was ‘/’)

## WResources
- Breadcrumb "Resources / Home": changed ("/" instead of chevrons)
- Sort: Manual ▾, "+ Folder", "+ New ▾": matched
- "FOLDERS" heading: matched
- Folder card counts "12 items", "3 folders, 8 items": changed (from `folderCount` and `itemCount`)
- "IN THIS FOLDER · 6": matched (the root shows "Items · N")
- Row meta "Document · edited 3 Dec", "Document · Anna · 1 h ago", "Routine · weekly · next due today", "Routine · monthly · next Sat 26 Dec", "Task · no due date", "Event · Thu 7 Jan, 09:00": changed (added, lib/resource-meta.ts)
- "· linked to Home" in a task meta: changed (API: `links` on Resources item entries)
- Footer "Resources is where items are stored. Projects and areas only link to them, so one document can appear in several places.": changed (added)

## WArchive
- Subtitle "Finished things you want to keep. Read-only until you unarchive them. Kept forever.": changed
- "Filter archive" field: changed (added; sends `q`)
- Groups "PROJECTS · 2", "AREAS · 1", "ITEMS · 3": changed (documents, tasks and events were separate groups; Folders stays its own group)
- Row meta "Document · archived 3 Mar", "… archived 2 Nov by you / by Anna": changed
- "Completed" (project), "14 linked items" (area), "done" (task), event date: changed (API: `status`, `linkCount`, `done`, `startsAt`/`allDay`/`startDate` on ArchiveEntry)
- Unarchive button: matched

## WTrash
- Subtitle "Items are deleted forever 30 days after they were moved here. Contents of a deleted folder or area come back with it.": changed
- Row meta "Task · deleted by Anna · 2 weeks ago", "Folder with 23 items · deleted by Anna": changed (the mockup's document row leaves out the kind word; the app shows it on every row so all rows read the same, see assumptions)
- "28 days left" pill, red at 3 days or fewer: changed (was inside the meta text)
- Restore: matched; "Delete forever" (owners) and "Empty trash": kept (not in the mockup, but they are required features)
- Footer "Viewers can see the trash but cannot restore. Deleted spaces are in the space switcher under “Deleted spaces”.": changed (added)

## WSearch (palette)
- Sections "TITLES", "IN DOCUMENT TEXT", "ARCHIVED": changed (was one "Results" group); "See all results" is now in its own group
- Meta "Document · Family › Home", "Task · Book club · archived"; a snippet for text matches: changed
- Tinted kind tiles: changed
- Chips All spaces / This space / Tasks / Documents / Events / Projects in the palette: changed (This space pressed by default, as before)
- "overdue" in a task meta: changed (API: `dueDate`, `done` on task SearchItems)
- "Items in Trash are not searched.": changed (added)
- Key hints "↑↓ to move  ↵ to open  Esc to close": changed (added)

## WSettings (Profile & settings)
- Title and section nav: matched
- Profile: email in bold with "Photo and email come from your sign-in provider": changed (the separate Email row is removed)
- "Signed in with Google": left out (the identity provider is not reliably in the token or /api/me; manager decision)
- "Display name in Organizer": changed (was "Display name")
- Theme Light / Dark / System: matched
- Style "Calm · default" / "Vivid": changed
- Calendar "First day of week": matched
- Account "Sign out on this device" + "Sign out": changed (was "Sign out everywhere")
- "Delete account" row: changed to a row with a button; the mockup's sole-owner sentence is shown in the delete dialog (deletion-check) and not inline: left out
- "Organizer 1.0.0 · Privacy · Terms": changed (was "Version …")

## WSpaces (space switcher)
- Space rows with role and member count: matched
- Personal space "Only you": changed (was "Personal · 1 member")
- The "Spaces" label at the top: changed (removed, as in the mockup)
- "Alex (personal)" name suffix: changed (" (personal)" after the personal space's name in the menu)
- "+ Create space", "Space settings", "Deleted spaces": matched
- Deleted spaces count "1": changed (count of `GET /api/spaces/trash`, hidden at 0)

## WAdd (Add menu)
- Task / Document / Event / Project / Area / Folder with hints and letters: matched

## WSignIn
- Logo, "organizer", tagline, Continue with Google / GitHub: matched
- "By continuing you agree to the Terms and Privacy policy.": changed (was two bare links)

## Leftovers
- Task sheet breadcrumb and History: changed (see TaskDetail)
- Resources folder item count: changed (see WResources)
- docs/user-stories.md "side panel" to "overlay sheet": changed at lines 333, 1016, 1214, 2072 and 2090. Line 1117 does not contain "side panel" (its "Filters panel" is not that phrase), so it is unchanged. Lines 1486 and 1496 (Version history "side panel") were not in the list and are unchanged.
