# Inbox mockups (capture-classify PR 12)

Approved by Sergey on 2026-12-29. Source: Design canvas "Organizer key screens",
row "Capture & classify · web Inbox (PR 12)" (https://claude.ai/artifact/PydyAmfiATPoNMfcGko6Ju).

These are the artboard sources (Design Component pages, `.dc.html`). They are a visual reference,
not runnable on their own: they load the canvas runtime (`./support.js`) and import the shared
`Sidebar` artboard, which are not copied here. Read them for layout, labels, states and copy;
use the app's tokens and shadcn/ui components, never the raw colours in these files.

| File | State |
| --- | --- |
| CCInbox.dc.html | Inbox list: neutral entries and configured items; Type ▾ and Ready buttons (fixed widths); "File all ready · N" in the header; quick-add saves a neutral entry |
| CCSetType.dc.html | Type menu on a neutral entry |
| CCEntryPanel.dc.html | An inbox entry opened in the side panel; type as tabs at the top; Ready disabled ("Choose a type first") |
| CCSend.dc.html | Ready ▾ on a document: place picker (Resources root default); toast after a task was moved |
| CCReadyAll.dc.html | "File all ready" with documents: dialog, "Same place for all" |
| CCBatch.dc.html | Multi-select bar: Ready N, Type, Link, Delete, ✕ |
| CCBatchType.dc.html | Batch Type menu for a mixed selection |
| CCBatchLink.dc.html | Batch Link dialog |
| CCBatchResult.dc.html | After a batch Type with one conflict: toast and per-item reason |
| CCCapture.dc.html | Capture dialog (New → Capture, N) |

Decisions behind them: see the PR 12 task (Ready acts at once for tasks and events, opens the
place picker for documents; dialogs are centred and not draggable; batch Type allows mixed kinds).

Decided after approval (Sergey, 2026-12-29): "File all ready · N" is a secondary header button, as the
header consistency rule requires; the filled button in CCInbox and CCEntryPanel was a sketch.
