# Mockups: capture-classify outside the Inbox (PR 13)

Approved by Sergey on 2026-12-29. Source: Design canvas "Organizer key screens", row
"Capture & classify · web, outside the Inbox (PR 13)". Visual references only (no canvas runtime,
no shared Sidebar): read them for layout, labels, states and copy; use the app's tokens and
shadcn/ui components, never the raw colours here.

| File | State |
| --- | --- |
| P13Markers.dc.html | Tasks view: "In Inbox" marker on configured, unsent tasks with a date |
| P13ChangeType.dc.html | A filed task's ⋯ menu: Change type › (warning "It will move back to the Inbox"), Create project / area from this, Version history |
| P13Moved.dc.html | After a type change: toast with Undo and Open |
| P13Escalate.dc.html | Create project from an item: title, description, deadline, areas (multi-select chips + checkbox list) |
| P13EscalateOverflow.dc.html | The same with many areas: chips field scrolls after three lines, long names truncated, list max 8 rows, dialog body scrolls with fixed header and buttons |
| P13History.dc.html | Version history across types: one numbering, type icon per version, "Type: Task → Event", "Restore as task" |
| P13ProjectInbox.dc.html | Project page: filter All / Inbox / Tasks / Documents / Events, Inbox group, "In Inbox" markers |
| P13AreaStrip.dc.html | Area page: "Inbox · N" strip above the columns |
