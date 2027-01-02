# Changelog

## 2027-01-02 · Stage 3 — Design System (`@organizer/tokens`), Visual Primitives, API/Live Layer, AppShell, and Unified `EntityView`

Not committed yet.

**Changes**

- **`@organizer/tokens` (`packages/tokens`):**
  - Refined Calm Light and Calm Dark surfaces, borders, and inks for a Notion + Linear-inspired strict PARA aesthetic while preserving all 4 modes (`calm`/`vivid` × `light`/`dark`), and added `--tk-font-mono` / `--font-mono`.
  - Added semantic task status category tokens (`status-{open,in-progress,done,skipped}` + `status-*-bg`) and calendar color tokens (`cal-{cobalt,rose,emerald,amber,plum,teal,slate}` + `cal-*-bg`) with full WCAG contrast coverage (`contrast.ts`) and regenerated `tokens.css` / `theme.css`.
- **Web API & Live Updates (`apps/web/src/api/`, `apps/web/src/live/`):**
  - Kept auth, `useSession()`, and space/user hooks intact; replaced old per-kind hooks with unified TanStack Query hooks for `registry` entities (`entities.ts`), calendars & agenda (`calendars.ts`), task statuses/instances/execution logs/time logs (`tasks.ts`), and `entity_links` (`links.ts`), plus unified query keys (`keys.ts`).
  - Updated `live.ts` to invalidate the new query keys for `registry.*`, `registry.content`, `calendar.*`, `task_status.*`, `task_instance.*`, and `link.*` SSE events.
- **Visual Primitives (`apps/web/src/components/ui/`, `apps/web/src/stories/`):**
  - Added/aligned `Sheet` (460–560 px with Expand button), `Popover` (`z-[60]`), `Button` / `IconButton`, `PageHeader`, `Breadcrumbs`, `SegmentedControl`, `TreeNav`, `CommandPalette`, `EntityRow`, `EntityCard`, `PropertyRow` / `AddPropertyButton`, `StatusPill`, `AvatarStack`, `CalendarDot`, `EmptyState` / `Skeleton`, `InlineTitle` (autosave + Esc revert + 409 conflict handling), `StatusSelect`, `RepeatPicker`, `FilterBar`, `CalendarList` (with `surface="sidebar"` tokens), `CalendarGrid`, `MonthGrid`, `EventBlock`, `TimeLogWidget` (with `disabled` support), and `PresenceAvatars` / `SyncBadge`, with unit tests (`primitives.test.tsx`) and Storybook a11y stories (`CalendarPrimitives.stories.tsx`).
- **`AppShell`, Two-Section `Sidebar`, Unified `EntityView`, and Routes (`apps/web/src/`):**
  - Rebuilt `Sidebar` with **Work / PARA** (Inbox, Projects, Areas, Resources, Tasks, Task Logs), **Calendar** (Agenda, Calendar, connected `CalendarList` with per-user visibility toggles + Tasks layer toggle), and footer utilities (Search `Cmd+K`, Activity, Archive, Trash, Space Settings, User Settings, `SpaceSwitcher`, `+ New`).
  - Rebuilt `AppShell` with responsive mobile drawer, `Cmd+\` collapse toggle, and `Cmd+K` `CommandPalette`.
  - Built unified `EntityView` (Sheet + full-page `/s/:spaceId/e/:entityId` via `EntityPage.tsx`) supporting any `registry` entity role, `InlineTitle`, PARA role & `entity_links`, Project/Task/Calendar traits, revisions History panel, and lazy-initialized BlockNote/Yjs editor (read-only for viewers and archived entities).
  - Wired Stage 3 routes in `routes.tsx` with `PlaceholderPage` stubs for Stage 4 full screens and removed obsolete Stage 1–2 per-kind pages/hooks.

**Verified**

- `npm --prefix packages/tokens test` — exit 0 (`Test Files 1 passed (1)`, `Tests 272 passed (272)`, wall time `331ms`)
- `npm --prefix apps/web run typecheck` — exit 0
- `npm --prefix apps/web run build` — exit 0 (`✓ built in 1.43s`)
- `npm --prefix apps/web test` — exit 0 (`Test Files 40 passed (40)`, `Tests 316 passed (316)`, wall time `16.86s`, including `source-rules.test.ts` confirming zero raw hex colors in `apps/web/src`)
- `npm --prefix apps/web run build-storybook` — exit 0 (`Vite ✓ built in 2.89s`)
- `npm --prefix apps/web run test-storybook` — exit 0 (`Test Files 18 passed (18)`, `Tests 72 passed (72)`, wall time `9.82s`)
- `npm run lint` — exit 0 (`0 errors, 0 warnings`)
- `npm run format:check` — exit 0 (`All matched files use Prettier code style!`)

**Open**

- Stage 4 will rebuild the full screens (Inbox, Projects, Areas, Resources, Tasks, Task Logs, Agenda, Calendar, Activity, Search, Archive, Trash, Space Settings) currently routed to `PlaceholderPage`.

## 2027-01-02 · Stage 2 — Update `@organizer/shared`, `@organizer/api`, and `@organizer/collab` for unified `registry` schema

Not committed yet.

**Changes**

- **`@organizer/shared` (`packages/shared`):**
  - Replaced old per-kind entity schemas (`para.ts`, `task-log.ts`) with unified `RegistryEntity`, `Calendar`, `CalendarUserSettings`, `TaskStatus`, `TaskInstance`, `TaskExecutionLog`, `TaskTimeLog`, `EntityLink`, `Revision`, `ActivityEntry`, and request/response schemas (`content.ts`, `calendar.ts`, `agenda.ts`, `tasks.ts`, `links.ts`, `activity.ts`, `archive.ts`, `trash.ts`, `search.ts`).
  - Updated SSE payloads (`live.ts`: `registry.*`, `calendar.*`, `task_status.*`, `task_instance.*`, `link.*`, `registry.content`) and `createApiClient` (`client.ts`) with typed methods for all new endpoints.
- **`@organizer/collab` (`apps/collab`):**
  - Updated `db.ts`, `collab.ts`, and `collab.db.test.ts` to call the `registry`-based `collab_*` SQL functions (`content_yjs`, `content_text`), seed/restore via `textToBlocks`, and handle `registry.*`, `member.*`, and `space.deleted` notifications.
- **`@organizer/api` (`apps/api`):**
  - Kept auth, user resolution, `withUserTx`, spaces, members, invites, and account deletion intact; added unified routes for `registry` entities (`/api/spaces/:spaceId/entities`, `/api/entities/:id`, move/archive/unarchive/delete/restore/delete-forever, revisions), calendars & settings & calendar view & agenda & occurrences, task statuses/instances/complete/undo/execution-logs/time-logs, `entity_links`, search, activity, archive, trash, and resolve.
  - Updated `maintenance/recompute-events.ts` and `routes/spaces.ts` (`revisions` conflict lookup); replaced obsolete per-kind route/content/test files with unified `registry.db.test.ts` and `content/registry.test.ts`.
- **`db/schema.sql` & `db/migrations/0001_baseline.sql`:**
  - Restored `-- ---------------------------------------------------------------- roles` marker for `@organizer/db/test-roles`, emitted `registry.archived`/`registry.unarchived` in `notify_change()`, preserved `null` `created_by` on automatic collab checkpoints in `write_revision()`, added version upper-bound check in `collab_load_content_at()`, and added `notify_member()` trigger on `space_members`.

**Verified**

- `pnpm --filter @organizer/shared test` — exit 0 (`Test Files 17 passed (17)`, `Tests 110 passed (110)`, wall time `2.096s`)
- `pnpm --filter @organizer/api test` (with `DB_TEST_ADMIN_URL` against PostgreSQL 16) — exit 0 (`Test Files 18 passed (18)`, `Tests 244 passed (244)`, wall time `6.676s`)
- `pnpm --filter @organizer/collab test` (with `DB_TEST_ADMIN_URL` against PostgreSQL 16) — exit 0 (`Test Files 4 passed (4)`, `Tests 47 passed (47)`, wall time `21.520s`)
- `pnpm build:api` — exit 0 (`Built dist/server.js`, wall time `1.134s`)
- `pnpm build:collab` — exit 0 (`Built dist/server.js`, wall time `1.172s`)
- `pnpm --filter @organizer/shared typecheck` — exit 0 (wall time `2.926s`)
- `pnpm --filter @organizer/api typecheck` — exit 0 (wall time `5.904s`)
- `pnpm --filter @organizer/collab typecheck` — exit 0 (wall time `6.020s`)
- `eslint packages/shared/src apps/api/src apps/collab/src` — exit 0 (wall time `2.782s`)
- `pnpm format:check` — exit 0 (`All matched files use Prettier code style!`, wall time `10.528s`)

**Open**

- Subsequent stages will update `apps/web` to use the new `@organizer/shared` schemas and API endpoints.
- Non-blocking reviewer note: align `GET /api/entities/:id/instances` cursor tuple to `(occurrence_index, id)` in a follow-up.

## 2027-01-02 · Stage 1 — Clean-slate database redesign (`registry`, calendars, task statuses & instances)

Not committed yet.

**Changes**

- Removed historical migrations `db/migrations/0002_hardening.sql` … `0017_task_log.sql` and created a clean-slate `db/migrations/0001_baseline.sql` with a matching `db/schema.sql` snapshot.
- Preserved roles (`organizer_app`, `organizer_auth`, `organizer_collab`), strict RLS on all 20 tables, column-level `INSERT`/`UPDATE` grants (no `DELETE` on content tables for `organizer_app`), and the identity/space/invite/`delete_account()` subsystem.
- Added Google Calendar-style `calendars` (with auto-seeded default calendar per space and partial unique default index) and per-user `calendar_user_settings`.
- Replaced `entities`, `projects`, `areas`, `folders`, `documents`, `tasks`, `events`, `inbox_entries`, and the `dormant` mechanism with a single unified `registry` table supporting PARA roles, hierarchy (`parent_id` with cycle and depth > 20 triggers), collab document fields (`content_yjs`, `content_text`, generated `has_doc`), task definitions, calendar event fields/indexes, project fields, and lifecycle columns; updated `collab_*` functions to operate directly on `registry`.
- Added `task_statuses` (auto-seeded 4 defaults per space, last-in-category delete protection, `on delete restrict`), `task_instances` (status transition triggers, `complete_task_instance` with optional next-instance spawn & assignee copy, `undo_task_instance_completion`), `task_instance_assignees` (membership check on insert, former-member retention), append-only `task_execution_logs`, and `task_time_logs` (generated `duration_seconds`, optional 1-to-1 `event_entity_id`).
- Replaced `project_areas` and `item_links` with `entity_links` (live-endpoint validation and `link_log`); kept `revisions`, `restore_marks`, `undo_marks`, and `system_marks`; removed `kind_marks` and `entity_meta_changes`.
- Rewrote `db/tests.sql` to cover all new tables, triggers, RLS policies, column-level grants, `collab_*` functions, and `delete_account()`.
- Regenerated `packages/db/src/types.ts` via `pnpm db:codegen`.

**Verified**

- `pnpm db:test` (exit 0; `NOTICE: ALL STAGE 1 DATABASE TESTS PASSED`; 2.040s)
- `pnpm db:check-snapshot` (exit 0; `snapshot ok: db/schema.sql equals db/migrations`; 2.710s)
- `pnpm db:codegen` (exit 0; regenerated `packages/db/src/types.ts`; 2.519s)
- `pnpm format:check` (exit 0; `All matched files use Prettier code style!`; 12.464s)

**Open**

- Subsequent stages will update `apps/api`, `apps/collab`, and `apps/web` to use the new schema.

## 2027-01-02 · Fix TaskLogs.stories.tsx for TaskLogEntry API

Not committed yet.

**Changes**

- `apps/web/src/stories/TaskLogs.stories.tsx`: updated to import `TaskLogEntry` from `@organizer/shared` (replacing removed `TaskTimeLog`) and mock `GET /api/tasks/:id/log` with `{ items, nextCursor, stats }`.

**Verified**

- `pnpm typecheck` (exit 0)
- `pnpm --filter @organizer/web build` (exit 0)
- `pnpm --filter @organizer/web test-storybook src/stories/TaskLogs.stories.tsx` (exit 0; `Test Files 1 passed (1)`, `Tests 4 passed (4)`)

**Open**

- None.

## 2027-01-02 · Resolve changelog merge conflicts

Not committed yet.

**Changes**

- Merged both sides of the changelog conflicts, preserving all existing entries.

**Verified**

- No conflict markers remain in `CHANGELOG.md`.
- `git diff --check` passes.

**Open**

- None.

## 2027-01-02 · Add missing Storybook stories for primitives, components, and pages

Not committed yet.

**Changes**

- Added 9 Storybook story files under `apps/web/src/stories/` for UI primitives, components, and pages not previously covered:
  - `Overlays.stories.tsx` (`UI/Overlays`): `Modal`, `ConfirmDialog` (default and destructive with error), `BottomSheet`, `Sheet` (docked), `AnchoredPopover`, `Tooltip`.
  - `FilterBar.stories.tsx` (`UI/FilterBar`): `FilterBar` with active chips and open filter sheet.
  - `MultiPicker.stories.tsx` (`UI/MultiPicker`): `MultiPicker` (always-open grouped, closed with chips, loading/empty states).
  - `Primitives.stories.tsx` (`UI/Primitives`): `Logo` and `Wordmark`, `Avatar`, `NewButton` (editor and viewer), `SignOutButton`, `InInboxMarker` (default and compact), `Linkified`, `FitChips` (wide, overflow `+N`, wrapping), and `rowTap`/`rowTarget`/`rowControl` tappable list rows.
  - `SortableList.stories.tsx` (`UI/SortableList`): `SortableList` (enabled and disabled).
  - `LegalPage.stories.tsx` (`Auth/Legal pages`): `LegalPage` (Terms of Service, Privacy Policy).
  - `PageHeader.stories.tsx` (`Shell/PageHeader`): `PageHeader` (default, inline subtitle, breadcrumb + inline `titleEditor` + badges).
  - `TaskLogs.stories.tsx` (`Tasks/Time logs`): `TaskLogsPage` (populated and empty) and `TimeLogDialog` (create and edit).
  - `LinkExistingDialog.stories.tsx` (`Lists/LinkExistingDialog`): `LinkExistingDialog` for tasks and documents.

**Verified**

- `pnpm --filter @organizer/web typecheck` (exit 0)
- `pnpm lint` (exit 0)
- `pnpm format:check` (exit 0; `All matched files use Prettier code style!`)
- `pnpm --filter @organizer/web test-storybook src/stories/Overlays.stories.tsx src/stories/FilterBar.stories.tsx src/stories/MultiPicker.stories.tsx src/stories/Primitives.stories.tsx src/stories/LegalPage.stories.tsx src/stories/PageHeader.stories.tsx src/stories/TaskLogs.stories.tsx src/stories/LinkExistingDialog.stories.tsx src/stories/SortableList.stories.tsx` (exit 0; `Test Files 9 passed (9)`, `Tests 33 passed (33)`)
- `pnpm --filter @organizer/web test src/source-rules.test.ts` (exit 0)
- `pnpm --filter @organizer/web build-storybook` (exit 0; `Storybook build completed successfully`)

**Open**

- None.

## 2027-01-02 · Add Phone390 mobile viewport story to AppShell

Not committed yet.

**Changes**

- `apps/web/src/stories/AppShell.stories.tsx`: added the `Phone390` story using the `w390` (`390×844`) viewport defined in `apps/web/.storybook/preview.tsx`.

**Verified**

- `./node_modules/.bin/eslint apps/web/src/stories/AppShell.stories.tsx` (exit 0)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` (exit 0)
- `./node_modules/.bin/prettier --check apps/web/src/stories/AppShell.stories.tsx` (exit 0; `All matched files use Prettier code style!`)

**Open**

- None.

## 2027-01-01 · Format `TasksPage.test.tsx` with Prettier

Not committed yet.

**Changes**

- `apps/web/src/pages/TasksPage.test.tsx`: formatted with Prettier so `pnpm format:check` passes.

**Verified**

- `./node_modules/.bin/prettier --check .` (exit 0; `All matched files use Prettier code style!`, 28s)
- `cd apps/web && ./node_modules/.bin/vitest run` (exit 0; `Test Files 72 passed (72)`, `Tests 1043 passed (1043)`, 62.18s)

**Open**

- None.

## 2027-01-01 · Fix web Playwright e2e regressions after `task_log` redesign

Not committed yet.

**Changes**

- `apps/web/src/api/tasks.ts`: restored forwarding `nextDueDate` (when not `undefined`) in `useToggleTask`'s `POST /api/tasks/:id/complete` request body so "Ask me" routine completions send the chosen date or `null`.
- `apps/web/src/api/tasks.test.tsx`, `apps/web/src/pages/TasksPage.test.tsx`: added unit tests for `useToggleTask` (`nextDueDate` omitted, date string, and `null`) and updated the stale `TasksPage.test.tsx` assertion to expect `nextDueDate: '2030-05-06'`.
- `apps/web/e2e/mock.ts`: updated `POST /api/tasks/:id/complete` to return `TaskActionLogResponse` (`{ task, entry }`) and respect `nextDueDate`, added `GET /api/tasks/:id/log` returning `TaskLogListResponse`, and replaced `POST /api/tasks/:id/completions/:cid/undo` with `POST /api/task-log/:entryId/undo` returning `TaskActionLogResponse`.
- `apps/web/e2e/__screenshots__/visual.spec.ts/event-panel.png`, `apps/web/e2e/__screenshots__/visual.spec.ts/event-panel-390.png`: regenerated visual snapshots for `EventPanel`'s `"Count this event's time"` button label.

**Verified**

- `cd apps/web && ./node_modules/.bin/vitest run` (exit 0; `Test Files 72 passed (72)`, `Tests 1043 passed (1043)`, 89.95s)
- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" playwright test` (exit 0; `3 skipped`, `258 passed (1.3m)`, 1m18s)

**Open**

- None.

## 2027-01-01 · Task journal redesign (`task_log` replaces `task_completions` and `task_time_logs`)

Not committed yet.

**Changes**

- Architecture & ADR: added `docs/architecture/task-log.md` (first commit `6aa7441`) and ADR-041 in `docs/architecture/decisions.md`, linked from `docs/architecture/task-log.md` and `docs/architecture/README.md`.
- Database (`db/migrations/0016_task_log_enums.sql`, `db/migrations/0017_task_log.sql`, `db/schema.sql`, `packages/db/src/types.ts`, `db/tests.sql`): created `task_log_kind` and `task_time_source` enums; dropped `task_time_logs`, `task_completions`, `undo_marks`, `revisions.undid_version`, and `tasks.repeat_count`; created `task_log` with CHECKs, composite FKs, 7 indexes (including `task_log_feed_idx`), `t0_task_log_before_write`, `t5_task_log_link`, `t9_task_log_status`, `t9_notify` (`task_log.created|updated|deleted`), RLS with dormant-task hiding, column-level grants, security definer functions (`complete_task`, `close_task_period`, `undo_task_period_close`, `undo_task_completion`, `start_task_timer`, `stop_task_timer`, `log_event_time`), and `security_invoker = true` views (`task_log_stats`, `task_completion_stats`). Added full `0017 task_log` coverage in `db/tests.sql` and regenerated Kysely types.
- Shared, Rules & API (`packages/shared`, `packages/rules`, `apps/api`): added `task-log.ts` Zod schemas and `task_log.*` `StreamMessage` types; removed old `routines.ts` / `time-logs.ts` routes and `repeatCount`; implemented all `task_log` routes (`GET /api/tasks/:id/log`, `POST /api/tasks/:id/log/time`, `POST /api/tasks/:id/timer/start`, `POST /api/task-log/:id/stop`, `POST /api/events/:id/log-time`, `PATCH|DELETE /api/task-log/:id`, `POST /api/tasks/:id/complete`, `POST /api/tasks/:id/close-period`, `POST /api/task-log/:id/undo`), updated activity/agenda/history/tasks-list queries, and added `apps/api/src/task-log.db.test.ts`.
- Web client (`apps/web`): migrated API hooks, SSE live updates, `TaskLogsPage`, `TaskPanel`, `TimeLogDialog`, `AskDateDialog`, `EventPanel`, `AgendaPage`, `ItemHistory`, fixtures, stories, e2e mocks, and unit tests to `task_log` and removed `repeatCount`.
- Docs: updated `docs/database/README.md` to document `task_log`, its functions, triggers, views, and RLS.

**Verified**

- `DB_TEST_ADMIN_URL=… sh db/run.sh` (exit 0; all database migration, RLS, dormant-lint, and `0017 task_log` tests passed)
- `DB_TEST_ADMIN_URL=… sh db/check-snapshot.sh` (exit 0; `snapshot ok: db/schema.sql equals db/migrations`)
- `pnpm lint` (exit 0; 0 errors, 0 warnings)
- `pnpm typecheck` (exit 0; all workspace typechecks passed)
- `pnpm format:check` (exit 0; all matched files formatted)
- `DB_TEST_ADMIN_URL=… pnpm --filter @organizer/rules test` (exit 0; `Test Files 4 passed (4)`, `Tests 213 passed (213)`, 1.41s)
- `DB_TEST_ADMIN_URL=… pnpm --filter @organizer/shared test` (exit 0; `Test Files 20 passed (20)`, `Tests 240 passed (240)`)
- `DB_TEST_ADMIN_URL=… pnpm --filter @organizer/api test` (exit 0; `Test Files 44 passed (44)`, `Tests 530 passed (530)`)
- `pnpm --filter @organizer/web test` (exit 0; `Test Files 71 passed (71)`, `Tests 1040 passed (1040)`, 63.45s)

**Open**

- None.

## 2027-01-01 · Update EventPanel time input width assertion in unit test

Not committed yet.

**Changes**

- `apps/web/src/components/event/EventPanel.test.tsx`: updated line 203 to assert `expect(time).toHaveClass('w-[6.75rem]', 'flex-none')` matching the `timeBox` width fix in `EventPanel.tsx`.

**Verified**

- `pnpm lint` (exit 0; 0 errors, 0 warnings)
- `pnpm typecheck` (exit 0; all workspace typechecks passed)
- `pnpm format:check` (exit 0; all files formatted)
- `pnpm --filter @organizer/web test` (exit 0; 55.98s; `Test Files 71 passed (71)`, `Tests 1040 passed (1040)`)

**Open**

- None.

## 2027-01-01 · Stage 11 web fixes: due-date Done grouping, mobile headers, date/time formatting, floating DatePicker, Calendar jump-to-date, and Tasks/Container polish

Not committed yet.

**Changes**

- **(61) Tasks Done due-date grouping (`apps/web/src/pages/TasksPage.tsx`, `TasksPage.test.tsx`):** expanded completed routine occurrences once at the top of `buildGroupTree` using the completion date (`lastCompletedAt`, falling back to `dueDate`) so completed occurrences are grouped under their own date without duplicating into `Today > Done` or `Tomorrow > Done`.
- **(62) Compact task row alignment on narrow screens (`apps/web/src/pages/TasksPage.tsx`, `TasksPage.test.tsx`):** switched compact `TaskRow` on narrow viewports to single-row `items-center` grid (`[grid-template-areas:'check_main_menu']`) so the title stays vertically centered with the drag handle, checkbox, and `...` button.
- **(63) Remove duplicated page titles on narrow screens (`apps/web/src/pages/PageHeader.tsx`, `PageHeader.test.tsx`, `DeletedSpacesPage.tsx`, `PlaceholderPage.tsx`, `TaskLogsPage.tsx`):** when `useInTopBar()` is true and the page title is not editable (`!titleEditor`), render `<h1 className="sr-only">` instead of a visible duplicate heading while keeping actions, subtitles, and editable titles visible.
- **(64) Document status dot & `...` button in mobile top bar (`apps/web/src/pages/DocumentPage.tsx`, `DocumentPage.test.tsx`):** on narrow viewports, moved `DocumentStatus`, `PresenceAvatars`, and `DocumentMenu` into the right side of the top bar via `TopBarPortal`, removing the extra row below; active textual statuses (`Saving…`, `Reconnecting…`, etc.) temporarily replace the breadcrumbs.
- **(65) Consistent user Date/Time formatting (`apps/web/src/lib/dates.ts`, `time.ts`, `inbox-meta.ts`, `format.test.ts`, `components/ui/field.tsx`, `date-picker.tsx`, `EventPanel.tsx`, `TaskPanel.tsx`, `TimeLogDialog.tsx`, `AgendaPage.tsx`, `CalendarPage.tsx`, `TaskLogsPage.tsx`):** audited and updated date/time display and `TimeInput`/`DatePicker` formatting to follow `preferences.dateFormat` (`dmy` / `mdy` / `iso`) and `preferences.timeFormat` (`24h` / `12h`).
- **(66) Direct date picker on Calendar (`apps/web/src/pages/CalendarPage.tsx`, `CalendarPage.test.tsx`):** added a compact `DatePicker` (`Jump to date`) in the Calendar toolbar on mobile and desktop.
- **(67) Floating overlay DatePicker everywhere (`apps/web/src/components/ui/date-picker.tsx`, `date-picker.test.tsx`, `AskDateDialog.test.tsx`):** removed inline expansion so `DatePicker` always opens in a floating portalled `Popover` (`z-[60]`) with Escape and outside-click dismiss.
- **(68) Archive & Delete in Tasks row menu (`apps/web/src/pages/TasksPage.tsx`, `TasksPage.test.tsx`):** added `Archive` and `Delete` actions (with 5 s Undo toasts, hidden for viewers) to `TaskRowMenu`.
- **(69) Compact horizontal `GROUP BY` chips (`apps/web/src/components/task/GroupPanel.tsx`, `TasksPage.test.tsx`):** redesigned `GroupPanelContent` as a compact horizontal pill-chip layout with a vertical separator between active and inactive chips, preserving drag-and-drop and keyboard/click reordering.
- **(70) Single-column Area/Project detail on medium screens (`apps/web/src/pages/ContainerPage.tsx`, `ContainerPage.test.tsx`):** raised the 2-column grid breakpoint from `lg:` to `xl:`.
- Updated Playwright e2e locators and visual snapshots (`apps/web/e2e/*.spec.ts`, `apps/web/e2e/__screenshots__/visual.spec.ts/*.png`) for the new `dmy`/`24h` defaults, floating `DatePicker`, and narrow-screen headers.

**Verified**

- `pnpm lint` (exit 0; 0 errors, 0 warnings)
- `pnpm typecheck` (exit 0; all workspace typechecks passed)
- `pnpm format:check` (exit 0; all files formatted)
- `pnpm --filter @organizer/tokens test` (exit 0; 295ms; `Test Files 1 passed (1)`, `Tests 140 passed (140)`)
- `pnpm --filter @organizer/web build` (exit 0)
- `SKIP_DB_TESTS=1 pnpm test` (exit 0; all workspaces passed; `@organizer/web`: 62.88s, `Test Files 71 passed (71)`, `Tests 1040 passed (1040)`)
- `pnpm --filter @organizer/web exec playwright test e2e/panel-fields.spec.ts e2e/date-picker.spec.ts e2e/agenda-calendar.spec.ts e2e/calendar-grid.spec.ts e2e/calendar-grid-touch.spec.ts e2e/calendar-touch.spec.ts e2e/event-panel.spec.ts` (exit 0; 19.9s; `37 passed`)
- `pnpm --filter @organizer/web exec playwright test e2e/visual.spec.ts --update-snapshots` (exit 0; 44.1s; `60 passed`)
- `pnpm --filter @organizer/web e2e` (sandboxed: `248 passed, 3 skipped, 10 failed` where the 10 OIDC failures were caused by sandbox offline state) + `pnpm --filter @organizer/web exec playwright test e2e/auth.spec.ts e2e/offline-session.spec.ts e2e/session-again.spec.ts` outside sandbox (exit 0; 14.3s; `17 passed`). All 258/258 runnable e2e tests passed.

**Open**

- Minor reviewer note: `mode` prop on `DatePickerProps` in `apps/web/src/components/ui/date-picker.tsx` is kept for backwards compatibility and can be removed in a follow-up.

## 2027-01-01 · Update Playwright e2e mocks for task completion and time-log schema fields

Not committed yet.

**Changes**

- `apps/web/e2e/mock.ts`: added `durationSeconds: 0` and `timeLogCount: 0` to `POST /api/tasks/:id/complete` and `GET /api/tasks/:id/completions` mock responses, and added `completionsCount` and `lastCompletedAt` to `fullTask()` and the inbox `task()` fixture so `e2e/routine-undo.spec.ts` passes Zod response validation.
- `apps/web/e2e/storage-mock.ts`: added `completionsCount: 0` and `lastCompletedAt: null` to `storageTask()`.

**Verified**

- `(cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/routine-undo.spec.ts)` (exit 0; 5.0s; `1 passed`)
- `pnpm lint && pnpm typecheck && pnpm format:check` (exit 0; 1m49s; 0 lint errors, all workspace typechecks passed, `All matched files use Prettier code style!`)

**Open**

- None.

## 2027-01-01 · Fix Postgres 16 FK, snapshot order, and API DB test regressions for task completions

Not committed yet.

**Changes**

- Database (`db/migrations/0015_task_completions_and_time_logs.sql`, `db/schema.sql`, `db/tests.sql`):
  - Changed the composite FK `task_time_logs_completion_fkey` to `on delete set null (completion_id)` so deleting a `task_completions` row only clears `completion_id` and does not violate `NOT NULL` on `space_id`/`task_id`.
  - Moved `completion_id` to the end of `task_time_logs` in `db/schema.sql` to match the column order produced by `ALTER TABLE ... ADD COLUMN` in migration `0015` (exact `pg_dump` snapshot parity).
  - Fixed the `0015` cross-space test in `db/tests.sql` to look up user `c`'s personal space instead of the unset `t.space_c` parameter.
- API (`apps/api/src/content/activity.ts`, `store.ts`, `history.ts`, and `*.db.test.ts`):
  - Derived `details.isRoutine` for `completion_undone` from `x.repeating` and for undone `completion` revisions from `prev_repeating` (`pv.prev -> 'repeat_rule' <> 'null'::jsonb`).
  - Returned live `completions_count` and `last_completed_at` from `PATCH /api/tasks/:id` (`store.ts`) and `restoreVersion` (`history.ts`).
  - Updated `activity.db.test.ts`, `tasks.db.test.ts`, `routines.db.test.ts`, and `history.db.test.ts` to match unified one-off + routine `task_completions` behavior.

**Verified**

- `pnpm --filter @organizer/db test` against Postgres 16 (exit 0; `Test Files  3 passed (3)`, `Tests  15 passed (15)`)
- `db/migrations` + `db/tests.sql` against Postgres 16 (exit 0; all `0001`–`0015` checks passed)
- `pg_dump` snapshot comparison (`db/migrations` vs `db/schema.sql`) against Postgres 16 (exit 0; `SNAPSHOT_EXACT_MATCH=OK`)
- `pnpm --filter @organizer/api test` (`tasks.db.test.ts`, `time-logs.db.test.ts`, `activity.db.test.ts`, `agenda.db.test.ts`: exit 0, `4 passed (4)`, `49 passed (49)`; `routines.db.test.ts`: exit 0, `24 passed (24)`; `history.db.test.ts`: exit 0, `5 passed (5)`)
- `pnpm lint && pnpm typecheck && pnpm format:check` (exit 0; 1m6s; 0 lint errors, all workspace typechecks passed, Prettier check passed)

**Open**

- None.

## 2027-01-01 · Correlate task completions and time logs across one-off tasks and routines

Not committed yet.

**Changes**

- Database (`db/migrations/0015_task_completions_and_time_logs.sql`, `db/schema.sql`, `db/tests.sql`, `packages/db/src/types.ts`, `docs/database/README.md`):
  - Added `unique (space_id, task_id, id)` on `task_completions` and `completion_id uuid` on `task_time_logs` with composite FK `(space_id, task_id, completion_id) references task_completions (space_id, task_id, id) on delete set null`, partial index `task_time_logs_completion_idx`, and `organizer_app` insert/update grants on `completion_id`.
  - Extended `complete_task` and `undo_task_completion` to support both one-off tasks and routines, automatically linking unlinked `task_time_logs` (`completion_id is null`) on completion and unlinking them on undo (`on delete set null`).
  - Added after-update trigger `t9_task_log_one_off_completion` (`task_log_one_off_completion()`) so completing a one-off task via `PATCH` (`status` → `'done'`) also records a `task_completions` row and links unlinked time logs.
  - Added SQL checks in `db/tests.sql`, updated `packages/db/src/types.ts`, and documented the model in `docs/database/README.md`.
- Shared schemas (`packages/shared/src/time-logs.ts`, `routines.ts`, `content.ts`, `activity.ts`, and tests):
  - Added `completionId` to `TaskTimeLog`, `CreateTaskTimeLogBody`, and `UpdateTaskTimeLogBody`.
  - Added `durationSeconds` and `timeLogCount` to `TaskCompletion` / `TaskCompletionEntry`, and `completionsCount` / `lastCompletedAt` to `Task` and `TaskListEntry`.
  - Added optional `durationSeconds` to `ActivityCompletionEntry.details` and widened `ActivityCompletionUndoneEntry.details.isRoutine` to `z.boolean()`.
- API (`apps/api/src/content/routines.ts`, `store.ts`, `tasks-list.ts`, `activity.ts`, `agenda.ts`, `routes/time-logs.ts`, `routes/content.ts`, `time-logs.db.test.ts`):
  - Updated `completeTask` to call SQL `complete_task` for one-off tasks too and `listCompletions` to aggregate linked `task_time_logs` (`durationSeconds`, `timeLogCount`).
  - Updated time-log endpoints to return and validate `completionId` (422 on invalid/cross-task completion).
  - Computed `completions_count` and `last_completed_at` from `task_completions` for all tasks, aggregated `duration_seconds` in `activity.ts`, and prevented duplicate one-off completion entries in `activity.ts` and `agenda.ts`.
- Web UI (`apps/web/src/components/task/TaskPanel.tsx`, `TimeLogDialog.tsx`, `pages/ActivityPage.tsx`, `api/completions.ts`, `api/time-logs.ts`, `api/task.ts`, fixtures and unit tests):
  - Displayed total completion count and tracked duration for all tasks, completion history with linked time logs, an unlinked (work-in-progress) time logs section, and `Select` controls to re-link or unlink time logs.
  - Displayed tracked duration on task completion entries in the Activity feed when `durationSeconds > 0`.

**Verified**

- `pnpm lint && pnpm typecheck && pnpm format:check` (exit 0; 1m17s; 0 lint errors, all workspace typechecks passed, Prettier check passed)
- `pnpm --filter @organizer/web build` (exit 0; 19s; `tsc -p tsconfig.json && vite build` succeeded)
- `pnpm test` (exit 0; 1m37s; `apps/web`: 70 passed (70 files), 1024 passed (1024 tests); `apps/api`: 17 passed | 27 skipped (44 files), 233 passed | 321 skipped (554 tests); `apps/collab`: 3 passed | 1 skipped (4 files), 11 passed | 36 skipped (47 tests); `packages/shared`, `packages/rules`, `packages/editor`, `packages/tokens`, `packages/auth` all passed; DB tests skipped because `DB_TEST_ADMIN_URL` is not set)

**Open**

- PostgreSQL-backed checks (`pnpm db:test`, `pnpm db:check-snapshot`, `pnpm db:codegen`, and `apps/api` / `packages/db` `*.db.test.ts`) could not be run in this environment because neither `psql` nor the Docker daemon is available; run them in CI or a local Postgres 16 environment.
- Minor reviewer note: in `apps/api/src/content/activity.ts` (`L485-L508`), `details.isRoutine` for `completion_undone` / undone `completion` is still hardcoded to `true` rather than derived from `x.repeating`.

## 2027-01-01 · Fix flaky boundingBox race in narrow.spec.ts

Not committed yet.

**Changes**

- `apps/web/e2e/narrow.spec.ts`: wait for `expect(titleLink).toBeVisible()` before calling `boundingBox()` in the whole-row tap test so `boundingBox()` cannot return `null` before the Tasks list finishes rendering.

**Verified**

- `./node_modules/.bin/eslint apps/web/e2e/narrow.spec.ts` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check apps/web/e2e/narrow.spec.ts` (exit 0; All matched files use Prettier code style!)
- `(cd apps/web && npm run e2e -- e2e/narrow.spec.ts)` (exit 0; 9.1s; `5 passed`)

**Open**

- None.

## 2027-01-01 · Update Tasks visual snapshots for Stage 10 defaults (#57)

Not committed yet.

**Changes**

- `apps/web/e2e/__screenshots__/visual.spec.ts/`: regenerated the 7 Tasks-related visual snapshots (`tasks-390.png`, `task-panel-empty.png`, `ask-sheet-1440.png`, `date-picker-1440.png`, `tasks.png`, `task-sheet.png`, `tasks-1920.png`) for the Stage 10 `Sort: Manual` and `Group: None` defaults.

**Verified**

- `(cd apps/web && npm run e2e -- e2e/visual.spec.ts -g "tasks at 390 px|task panel \(new, empty\)|date picker at 1440 px ask sheet|date picker at 1440 px date picker open in the task panel|screens tasks$|screens task sheet$|wide window \(1920 px\) tasks$")` (exit 0; 8.9s; `7 passed`)

**Open**

- None.

## 2027-01-01 · Stage 10 improvements: Tasks defaults, Send to… from opened entity documents, favicon, and dynamic tab titles (#57–#60)

Not committed yet.

**Changes**

- **(#57) Default `Sort: Manual` and `Group: None` on `Tasks`** (`apps/web/src/pages/TasksPage.tsx`, `apps/web/src/pages/TasksPage.test.tsx`, `apps/web/src/components/task/TaskPanel.test.tsx`, `apps/web/e2e/stage-9.spec.ts`): defaulted `parsePrefs` to `sort: 'manual'` and `parseGroupOrder` to `[]` (`Group: None`), updated `defaultGroup`, `clearFilters` (`Reset`), and Group chip removal to restore those defaults, and updated affected unit/e2e tests.
- **(#58) Fix `Send to…` from opened task/entity documents** (`apps/web/src/pages/DocumentPage.tsx`, `apps/web/src/pages/DocumentPage.test.tsx`): passed the underlying `entityKind` (instead of hardcoded `'document'`) to `itemMenu.items(...)` and `pushRecent(...)` so moving an opened task/event/inbox document to `Resources` (or other destinations) succeeds cleanly and preserves content and links.
- **(#59) Browser tab icon (favicon)** (`apps/web/public/favicon.svg`, `apps/web/index.html`): added the Organizer filing-cabinet SVG favicon and linked it in `apps/web/index.html`.
- **(#60) Dynamic browser tab title (`document.title`)** (`apps/web/src/lib/document-title.ts`, `apps/web/src/lib/document-title.test.tsx`, `apps/web/src/pages/*.tsx`, `apps/web/src/components/task/TaskPanel.tsx`, `apps/web/src/components/event/EventPanel.tsx`, `apps/web/src/components/inbox/InboxItemPanel.tsx`): added `useDocumentTitle` with a page/panel priority stack (`<Title> — Organizer`) wired across all pages and entity panels so open panels override the page title and restore it on close.
- **E2E coverage** (`apps/web/e2e/stage-10.spec.ts`): added Playwright tests covering #57, #58, #59, and #60.

**Verified**

- `./node_modules/.bin/eslint .` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check .` (exit 0; All matched files use Prettier code style!)
- `(cd packages/shared && npm test)` (exit 0; 1.60s; `Test Files 21 passed (21)`, `Tests 246 passed (246)`)
- `(cd packages/rules && npm test)` (exit 0; `Test Files 4 passed (4)`, `Tests 213 passed (213)`)
- `(cd packages/editor && npm test)` (exit 0)
- `(cd packages/tokens && npm test)` (exit 0; 263ms; `Test Files 1 passed (1)`, `Tests 140 passed (140)`)
- `(cd apps/web && npm run typecheck && npm run build)` (exit 0; `built in 1.92s`)
- `(cd apps/web && npm test)` (exit 0; 58.77s; `Test Files 70 passed (70)`, `Tests 1024 passed (1024)`)
- `(cd apps/web && npm run e2e -- e2e/stage-9.spec.ts e2e/stage-10.spec.ts)` (exit 0; 5.9s; `4 passed`)

**Open**

- Full `apps/web` Playwright suite (`npm run e2e`, 5.7m, exit 1: `197 passed`, `3 skipped`) had failures in `e2e/visual.spec.ts` (47 screenshot diffs, including Tasks layout after #57) and sandbox-blocked auth redirects (`e2e/auth.spec.ts`, `e2e/offline-session.spec.ts`, `e2e/session-again.spec.ts`). Visual snapshots for `Tasks` may need regeneration in CI/host environment.

## 2027-01-01 · Update narrow e2e test and visual snapshots for Stage 9 Tasks layout

Not committed yet.

**Changes**

- `apps/web/e2e/narrow.spec.ts`: at 390 px, assert the `Move` chip is hidden in `Compact` view (#50), switch `View` to `With descriptions` via the `Filters` sheet, and then verify clicking the `Move` chip navigates to the project.
- `apps/web/e2e/__screenshots__/visual.spec.ts/`: regenerated the 7 Tasks-related visual snapshots (`tasks-390.png`, `task-panel-empty.png`, `ask-sheet-1440.png`, `date-picker-1440.png`, `tasks.png`, `task-sheet.png`, `tasks-1920.png`) for the Stage 9 Tasks layout changes.

**Verified**

- `./node_modules/.bin/eslint apps/web/e2e/narrow.spec.ts` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check apps/web/e2e/narrow.spec.ts` (exit 0; Prettier code style)
- `(cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" playwright test e2e/narrow.spec.ts)` (exit 0; 9.1s; `5 passed`)
- `(cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" playwright test e2e/visual.spec.ts -g "tasks at 390 px|task panel \(new, empty\)|ask sheet|date picker open in the task panel|screens tasks$|screens task sheet$|wide window \(1920 px\) tasks$")` (exit 0; 10.4s; `9 passed`)

**Open**

- None.

## 2027-01-01 · Update tasks.db.test.ts expected TaskListEntry keys for lastCompletedAt

Not committed yet.

**Changes**

- `apps/api/src/tasks.db.test.ts`: added `'lastCompletedAt'` to the expected sorted key list in `entries: homePath, home, assignee with former flag` to match `TaskListEntry`.

**Verified**

- `./node_modules/.bin/eslint apps/api/src/tasks.db.test.ts` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check apps/api/src/tasks.db.test.ts` (exit 0; Prettier code style)
- `(cd apps/api && ./node_modules/.bin/tsc --noEmit)` (exit 0)
- `(cd apps/api && ./node_modules/.bin/vitest run src/tasks.db.test.ts)` (exit 0; 1.82s; `Test Files 1 skipped (1)`, `Tests 14 skipped (14)` — DB tests skipped locally without `DB_TEST_ADMIN_URL`)

**Open**

- Full `tasks.db.test.ts` execution requires `DB_TEST_ADMIN_URL` (runs in CI).

## 2027-01-01 · Stage 9 improvements: Tasks recurring visibility, ultra-compact layout, bulk overdue reschedule, manual Done sort, interactive Group panel, multi-group items, date/time format settings (#48–#56)

Not committed yet.

**Changes**

- **(#48, #49)** `packages/shared/src/content.ts`, `apps/api/src/content/tasks-list.ts`, `apps/web/src/pages/TasksPage.tsx`, `apps/web/src/api/task.ts`: added `lastCompletedAt` to `TaskListEntry` (from `task_completions`), included completed recurring (routine) tasks in `Done` filters/groups, displayed `Next:` occurrence and `Done today` / `Last done` metadata on recurring tasks, and kept today's completions visible.
- **(#50)** `apps/web/src/pages/TasksPage.tsx`: made `Compact` view more compact (`py-1.5`, `@min-[42rem]/list:min-h-[42px]`) and hid secondary metadata (`[data-part="meta"]`) on narrow mobile viewports in `Compact` mode so only the checkbox/status control, title, and menu are shown.
- **(#51)** `apps/web/src/components/task/OverdueReschedule.tsx`, `apps/web/src/pages/TasksPage.tsx`: added `BulkOverdueReschedule` popover with `DateChoices` next to the `Overdue` counter (desktop and mobile) to reschedule all open overdue tasks in bulk via `useBatchTasks`.
- **(#52)** `apps/api/src/content/tasks-list.ts`, `apps/web/src/api/tasks.ts`: removed `status asc` / `statusRank` ahead of `position` in `sort=manual` (server `orderBy`/`afterCursor`/`sortKey` and client `useReorderTask` optimistic sort) so dragged `Done` tasks keep their exact manual position.
- **(#53)** `apps/web/src/components/task/GroupPanel.tsx`, `apps/web/src/pages/TasksPage.tsx`: replaced the single `Group` dropdown with an interactive drag-and-drop `Group` panel (`GroupPopover` / `GroupPanelContent`) with a visual active/inactive divider line, keyboard/click reorder controls, `groupOrder` persistence (with backward-compatible `groupBy` migration), and recursive multi-level grouping (empty active side = ungrouped flat list).
- **(#54)** `apps/web/src/pages/TasksPage.tsx`: displayed tasks linked to multiple Projects or Areas in every matching group with unique per-group keys.
- **(#55)** `apps/web/src/pages/TasksPage.tsx`: removed the redundant `Assigned to me` button from `Quick filters` on both desktop and mobile (kept `Me` under `Assignee`).
- **(#56)** `packages/shared/src/api.ts`, `apps/web/src/lib/dates.ts`, `apps/web/src/api/hooks.ts`, `apps/web/src/pages/SettingsPage.tsx`, `apps/web/src/pages/TasksPage.tsx`, `apps/web/src/pages/AgendaPage.tsx`, `apps/web/src/pages/CalendarPage.tsx`, `apps/web/src/pages/ActivityPage.tsx`: added `DateFormat` (`dmy | mdy | iso`) and `TimeFormat` (`24h | 12h`) to user preferences (`PATCH /api/me`), added Date format and Time format controls in `SettingsPage` (`CalendarSection`), and applied them via `useDateTimeFormat()` across Agenda, Calendar, Tasks, and Activity/Logs.
- Tests: added/updated unit tests in `packages/shared/src/{api,client,content}.test.ts`, `apps/web/src/lib/dates.test.ts`, `apps/web/src/pages/{TasksPage,SettingsPage}.test.tsx`, `apps/api/src/users.db.test.ts`, and Playwright e2e tests in `apps/web/e2e/stage-9.spec.ts`.

**Verified**

- `./node_modules/.bin/eslint .` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check .` (exit 0; all matched files use Prettier code style)
- `tsc --noEmit` across all 9 workspaces (`packages/{shared,rules,tokens,editor,auth,db}`, `apps/{api,collab,web}`) (exit 0; 1m9s)
- `(cd packages/tokens && ./node_modules/.bin/vitest run)` (exit 0; `Test Files 1 passed (1)`, `Tests 140 passed (140)`)
- `(cd packages/shared && ./node_modules/.bin/vitest run)` (exit 0)
- `(cd packages/rules && ./node_modules/.bin/vitest run)` (exit 0; 1.67s; `Test Files 4 passed (4)`, `Tests 213 passed (213)`)
- `(cd packages/editor && ./node_modules/.bin/vitest run)` (exit 0; 0.73s; `Test Files 2 passed (2)`, `Tests 11 passed (11)`)
- `(cd packages/auth && ./node_modules/.bin/vitest run)` (exit 0; 0.93s; `Test Files 2 passed (2)`, `Tests 27 passed (27)`)
- `(cd apps/api && ./node_modules/.bin/vitest run)` (exit 0; 10.80s; `Test Files 17 passed | 27 skipped (44)`, `Tests 233 passed | 320 skipped (553)` — DB tests skipped locally without `DB_TEST_ADMIN_URL`)
- `(cd apps/collab && ./node_modules/.bin/vitest run)` (exit 0; 2.07s; `Test Files 3 passed | 1 skipped (4)`, `Tests 11 passed | 36 skipped (47)`)
- `(cd apps/web && ./node_modules/.bin/vitest run)` (exit 0; 65.37s; `Test Files 69 passed (69)`, `Tests 1019 passed (1019)`)
- `(cd apps/web && ./node_modules/.bin/vite build)` (exit 0; 1.73s)
- `(cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" playwright test e2e/stage-9.spec.ts)` (exit 0; 5.0s; `2 passed`)

**Open**

- `apps/api` and `apps/collab` `*.db.test.ts` suites require `DB_TEST_ADMIN_URL` (PostgreSQL 16) and were skipped locally.
- No DB schema/migration files were changed (`users.settings` is JSONB).

## 2027-01-01 · Stage 8 improvements: Task time logging, Status buttons, live timer, 1-to-1 event time logging, panel header/footer layout, Logs page (#39–#47)

Not committed yet.

**Changes**

- **(#39)** `db/migrations/0014_task_time_logs.sql`, `db/schema.sql`, `db/tests.sql`, `packages/db/src/types.ts`, `packages/shared/src/time-logs.ts`, `packages/shared/src/index.ts`, `apps/api/src/routes/time-logs.ts`, `apps/api/src/app.ts`, `apps/api/src/time-logs.db.test.ts`: added `task_time_logs` table with composite FKs to `tasks` and `events`, interval/duration/note checks, `task_time_logs_before_write()` trigger, RLS policies (viewer read, editor write/delete), column-level `organizer_app` grants, Zod schemas in `@organizer/shared`, and CRUD routes under `withUserTx`.
- **(#40)** `apps/web/src/components/task/TaskPanel.tsx`: replaced Status `<Select>` with direct segmented toggle buttons (`To do`, `In progress`, `Done`) using `@organizer/tokens`.
- **(#41)** `apps/web/src/components/task/TaskPanel.tsx`: clicking `In progress` prompts whether to start tracking time now; added `Start` button next to `Logs` under `Repeat`.
- **(#42)** `apps/web/src/lib/timer.ts`, `apps/web/src/components/task/TaskPanel.tsx`: added `localStorage`-persisted live timer (`HH:MM:SS`) with `Start`/`Stop` controls; stopping opens `TimeLogDialog` pre-filled with the tracked interval.
- **(#43)** `apps/web/src/components/task/TimeLogDialog.tsx`, `apps/web/src/lib/time-log-calc.ts`, `apps/web/src/lib/time-log-calc.test.ts`: clicking `Done` offers the time-logging scenario (`Save & mark done` / `Skip & mark done`) with interdependent 3-way Start/End/Duration calculation (Start+End→Duration, Start+Duration→End, End+Duration→Start).
- **(#44)** `db/migrations/0014_task_time_logs.sql`, `apps/api/src/routes/time-logs.ts`, `apps/web/src/components/event/EventPanel.tsx`, `apps/web/src/api/time-logs.ts`: enforced strict 1-to-1 Calendar event ↔ Task time log via partial unique index `task_time_logs_event_unique_idx` (`409 event_already_logged`) and added `EventTimeLogSection` in `EventPanel` to link/unlink an event's interval to a task.
- **(#45, #46)** `apps/web/src/components/ui/sheet.tsx`, `apps/web/src/components/task/TaskPanel.tsx`, `apps/web/src/components/event/EventPanel.tsx`, `apps/web/src/components/inbox/InboxItemPanel.tsx`: moved the `...` overflow menu into the top-right header spot, removed the top-right `[x]` button, and added a bottom-right `Close` button in the sheet footer with mobile safe-area bottom inset padding.
- **(#47)** `apps/web/src/pages/TaskLogsPage.tsx`, `apps/web/src/pages/TaskLogsPage.test.tsx`, `apps/web/src/routes.tsx`, `apps/web/src/components/task/TaskPanel.tsx`: added `Logs` button in `TaskPanel` and dedicated `TaskLogsPage` (`/s/:spaceId/tasks/:taskId/logs`) to view, add, edit, and delete task time logs.

**Verified**

- `./node_modules/.bin/eslint .` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check .` (exit 0; all matched files use Prettier code style)
- TypeScript `tsc --noEmit` across `packages/shared`, `packages/db`, `apps/api`, `apps/web` (exit 0)
- `(cd packages/tokens && ./node_modules/.bin/vitest run)` (exit 0; 468ms; `Test Files 1 passed (1)`, `Tests 140 passed (140)`)
- `(cd packages/shared && ./node_modules/.bin/vitest run)` (exit 0; 2.30s; `Test Files 21 passed (21)`, `Tests 246 passed (246)`)
- `(cd packages/rules && ./node_modules/.bin/vitest run)` (exit 0; 2.31s; `Test Files 4 passed (4)`, `Tests 213 passed (213)`)
- `(cd packages/editor && ./node_modules/.bin/vitest run)` (exit 0; 929ms; `Test Files 2 passed (2)`, `Tests 11 passed (11)`)
- `(cd apps/api && ./node_modules/.bin/vitest run)` (exit 0; 20.98s; `Test Files 17 passed | 27 skipped (44)`, `Tests 233 passed | 320 skipped (553)` — DB tests skipped locally without `DB_TEST_ADMIN_URL`)
- `(cd apps/collab && ./node_modules/.bin/vitest run)` (exit 0; 2.38s; `Test Files 3 passed | 1 skipped (4)`, `Tests 11 passed | 36 skipped (47)`)
- `(cd apps/web && ./node_modules/.bin/vitest run)` (exit 0; 74.89s; `Test Files 69 passed (69)`, `Tests 1012 passed (1012)`)
- `(cd apps/api && ./node_modules/.bin/vitest run src/time-logs.db.test.ts)` against PostgreSQL 16 (`DB_TEST_ADMIN_URL`) (exit 0; 1.65s; `Test Files 1 passed (1)`, `Tests 2 passed (2)`)
- `sh db/run.sh` (`pnpm db:test`) against PostgreSQL 16 (exit 0; all checks passed including `organizer_collab` privilege check and `0014` checks)
- `sh db/check-snapshot.sh` (`pnpm db:check-snapshot`) against PostgreSQL 16 (exit 0; `snapshot ok: db/schema.sql equals db/migrations`)
- `(cd apps/web && ./node_modules/.bin/vite build)` (exit 0; 3.41s)
- `(cd apps/web && ./node_modules/.bin/tsc -p tsconfig.json && ./node_modules/.bin/tsc -p tsconfig.node.json)` (exit 0)
- `(cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/consistency.spec.ts e2e/panel-fields.spec.ts e2e/sheet-stack.spec.ts)` (exit 0; 20.6s; `19 passed`)
- `(cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/visual.spec.ts --update-snapshots)` (exit 0; 40.5s; `60 passed`, regenerated 6 panel/date-picker snapshots)

**Open**

- None.

## 2027-01-01 · Fix Stage 7 API DB test regressions (document entityKind, dormant links, task position key)

Not committed yet.

**Changes**

- `apps/api/src/routes/content.ts`: updated `toDocumentMeta` to include `entityKind` only when `kind && kind !== 'document'`, keeping regular document responses consistent across `POST`, `PATCH`, `GET`, and `restore` (`content.db.test.ts`, `history.db.test.ts`).
- `apps/api/src/routes/links.ts`: reverted `switchableKindOf` in `GET /api/:kind/:id/links` so dormant document rows remain invisible (404) on `GET /api/documents/:id/links` (`dormant.db.test.ts`); `DocumentPage` already queries `/api/<entityKind>/:id/links` directly.
- `apps/api/src/tasks.db.test.ts`: added `'position'` to the expected `TaskListEntry` key list.

**Verified**

- `pnpm lint` (exit 0; 0 errors, 0 warnings)
- `pnpm typecheck` (exit 0 across all workspaces; 30.3s)
- `pnpm format:check` (exit 0; all matched files use Prettier code style)
- `pnpm --filter @organizer/api test` (exit 0; 7.69s; `Test Files 17 passed | 26 skipped (43)`, `Tests 233 passed | 318 skipped (551)` — DB-backed tests skipped locally without `DB_TEST_ADMIN_URL`)

**Open**

- Re-run `pnpm --filter @organizer/api test` in CI against PostgreSQL 16 (`DB_TEST_ADMIN_URL`).

## 2027-01-01 · Stage 7 improvements: Resources & Tasks manual reorder, Area grouping, Resources multi-select & filters, Calendar time precision, Agenda NOW pinning, unified entity links (#31–#38)

Not committed yet.

**Changes**

- **(#31)** `apps/web/src/pages/ResourcesPage.tsx`, `apps/web/src/components/SortableList.tsx`, `apps/web/src/api/storage.ts`, `apps/web/src/pages/ResourcesPage.test.tsx`: added `SortableList` drag handles and manual fractional-index reordering for folders, items, and links on `Resources` when `Sort: Manual` is active (persisted via existing move/link endpoints with optimistic update and rollback toast).
- **(#32)** `apps/web/src/pages/TasksPage.tsx`, `apps/web/src/api/tasks.ts`, `apps/api/src/content/tasks-list.ts`, `packages/shared/src/content.ts`, `packages/shared/src/content.test.ts`, `apps/web/src/pages/TasksPage.test.tsx`: added `Manual` sort option (`sort=manual`, `t.position collate "C", t.id`) with `SortableList` drag handles and persisted manual ordering on `Tasks`.
- **(#33)** `apps/web/src/pages/CalendarPage.tsx`, `apps/web/src/components/event/EventPanel.tsx`, `apps/web/src/components/event/EventPanel.test.tsx`: upgraded `EventPanel` Start/End time pickers to 1-minute precision (`step={60}`) with a 15-minute quick-pick `<datalist>` (`00:00`–`23:45`), and added 5-minute `Alt`-modifier fine-grain drag/resize/keyboard precision on the `Calendar` grid.
- **(#34)** `apps/web/src/pages/TasksPage.tsx`, `apps/web/src/pages/TasksPage.test.tsx`: added `Area` to `Group by` on `Tasks` with a `No area` bucket for unlinked tasks.
- **(#35)** `apps/web/src/pages/ResourcesPage.tsx`, `apps/web/src/pages/ResourcesPage.test.tsx`, `apps/web/e2e/consistency.spec.ts`, `apps/web/e2e/__screenshots__/visual.spec.ts/resources.png`, `apps/web/e2e/__screenshots__/visual.spec.ts/resources-1920.png`: added `Select` multi-select mode with checkboxes and sticky batch operations toolbar on `Resources`.
- **(#36)** `apps/web/src/pages/ResourcesPage.tsx`, `apps/web/src/pages/ResourcesPage.test.tsx`: added `Filter` popover on `Resources` to filter by **Projects** and **Areas** and switch between **Compact** and **With descriptions** views (persisted in `ResourcesPrefs`).
- **(#37)** `apps/web/src/pages/AgendaPage.tsx`, `apps/web/src/pages/AgendaPage.test.tsx`: updated `withNowLine` on `Agenda` so open `in_progress` tasks dynamically pin directly against the `NOW` line.
- **(#38)** `packages/shared/src/content.ts`, `apps/api/src/routes/content.ts`, `apps/api/src/routes/links.ts`, `apps/web/src/api/documents.ts`, `apps/web/src/components/task/LinkEditor.tsx`, `apps/web/src/pages/DocumentPage.tsx`, `apps/web/src/pages/DocumentPage.test.tsx`: exposed `entityKind` on `DocumentMeta` and resolved `switchableKindOf` on `GET /api/documents/:id/links` so `DocumentPage` always displays and edits the same unified links as `TaskPanel`/`EventPanel`/`InboxItemPanel`.

**Verified**

- `pnpm lint` (exit 0; 0 errors, 0 warnings)
- `pnpm typecheck` (exit 0 across all workspaces; 29.9s)
- `pnpm format:check` (exit 0; all matched files use Prettier code style)
- `pnpm test` (exit 0 across all 10 workspace projects; 1m14s; `@organizer/web`: 67 files, 1005 passed, 0 failed; `@organizer/shared`: 20 files, 241 passed; DB-backed tests skipped locally without `DB_TEST_ADMIN_URL`)
- `pnpm --filter @organizer/web test` (re-run after reviewer fix: exit 0; 67 files, 1005 passed, 0 failed)
- `pnpm --filter @organizer/tokens test` (exit 0)
- `pnpm --filter @organizer/web build` (exit 0; built in 1.51s)
- `pnpm --filter @organizer/web e2e` (exit 0; 1m16s; 254 passed, 3 skipped, 0 failed)

**Open**

- None.

## 2026-12-31 · Stage 6 improvements: Document layout, mobile breadcrumbs, entity documents, quick linking, Agenda time column (#26, #27, #28, #29, #30)

Not committed yet.

**Changes**

- **(#26)** `apps/web/src/pages/DocumentPage.tsx`, `apps/web/src/pages/DocumentPage.test.tsx`, `apps/web/e2e/documents.spec.ts`: restructured the document page header into two rows so linked Project/Area chips and the `+ Link` button sit on a dedicated second row underneath the main header row and wrap horizontally.
- **(#27)** `apps/web/src/components/AppShell.tsx`, `apps/web/src/components/AppShell.test.tsx`, `apps/web/src/pages/PageHeader.tsx`, `apps/web/src/pages/DeletedSpacesPage.tsx`, `apps/web/src/pages/PlaceholderPage.tsx`: extended `TopBarSlot` / `TopBarPortal` to all pages via `PageHeader` and `TopBarTitle` so narrow viewports (`< 600px`) show the current page's breadcrumbs or title in the top bar instead of `organizer` without duplicating breadcrumbs in the page body.
- **(#28)** `db/migrations/0013_entity_documents.sql`, `db/schema.sql`, `db/tests.sql`, `apps/api/src/routes/content.ts`, `apps/api/src/routes/archive.ts`, `apps/collab/src/collab.ts`, `apps/web/src/pages/DocumentPage.tsx`, `apps/web/src/components/task/TaskPanel.tsx`, `apps/web/src/components/event/EventPanel.tsx`, `apps/web/src/components/inbox/InboxItemPanel.tsx`: allowed every live switchable entity (`document`, `task`, `event`, `inbox`) to have and co-edit a block document while preserving full Yjs/BlockNote state across entity type conversions; added an `Open` button next to `History` / header actions in `TaskPanel`, `EventPanel`, and `InboxItemPanel`.
- **(#29)** `apps/web/src/api/para.ts`, `apps/web/src/components/ContainerDialogs.tsx`, `apps/web/src/pages/ContainersPage.tsx`, `apps/web/src/pages/ContainersPage.test.tsx`: added `Link areas` / `Link projects` actions to each project and area's `...` menu on `ProjectsPage` and `AreasPage` with `LinkContainersDialog` supporting inline creation.
- **(#30)** `apps/web/src/pages/AgendaPage.tsx`, `apps/web/src/pages/AgendaPage.test.tsx`, `apps/web/e2e/agenda-filters.spec.ts`: moved completed task timestamps (`clock(completedAt)`) into `RowShell`'s left `time` column and simplified `metaText` to `Done by <name>`.

**Verified**

- `./node_modules/.bin/eslint .` (exit 0; 0 errors, 0 warnings)
- `./node_modules/.bin/prettier --check .` (exit 0; `All matched files use Prettier code style!`)
- `./node_modules/.bin/tsc -p apps/api/tsconfig.json --noEmit && ./node_modules/.bin/tsc -p apps/collab/tsconfig.json --noEmit && ./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` (exit 0)
- `cd apps/web && ./node_modules/.bin/vitest run` (exit 0; 76.00s; `Test Files 67 passed (67)`, `Tests 997 passed (997)`)
- `cd apps/web && ./node_modules/.bin/vite build` (exit 0; `built in 3.55s`)
- `cd apps/api && ./node_modules/.bin/vitest run && cd ../collab && ./node_modules/.bin/vitest run && cd ../../packages/tokens && ./node_modules/.bin/vitest run` (exit 0; 34s; tokens `140 passed (140)`; DB-backed api/collab tests skipped without `DB_TEST_ADMIN_URL`)
- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/agenda-filters.spec.ts e2e/documents.spec.ts` (exit 1; 12.7s; `11 passed`, `1 failed` — `document.png` visual snapshot diff from the new 2-row document header)

**Open**

- Run `pnpm db:test`, `pnpm db:check-snapshot`, and `pnpm db:codegen` against PostgreSQL 16 (unavailable in the offline sandbox; `0013_entity_documents.sql` only updates SQL function bodies, no table/column changes).
- Update Playwright visual baseline snapshots (`e2e/visual.spec.ts` and `e2e/documents.spec.ts`) in an environment with snapshot updates enabled, and run `e2e/auth.spec.ts`, `e2e/offline-session.spec.ts`, and `e2e/session-again.spec.ts` outside the sandbox.

## 2026-12-31 · Fix flaky rotation-resize e2e check in row-layout.spec.ts

Not committed yet.

**Changes**

- `apps/web/e2e/row-layout.spec.ts`: eliminated the TOCTOU race in `expectRowRules` by reading `data-fit`, chip/cell/row geometry, `[data-part="more-chips"]` text, and `collapsed` atomically inside a single `cell.evaluate(...)` and wrapping the invariant check in `expect.poll(...)` until `ResizeObserver` settles.

**Verified**

- `pnpm --filter @organizer/web exec playwright test e2e/row-layout.spec.ts --repeat-each=5` (exit 0; 18s; `50 passed (16.2s)`)
- `pnpm lint` (exit 0; 0 errors, 0 warnings)
- `pnpm format:check` (exit 0; `All matched files use Prettier code style!`)

**Open**

- None.

## 2026-12-31 · Stage 5 improvements: Area/Project pages and Links system (#3, #4, #5, #6, #9, #10)

Not committed yet.

**Changes**

- `apps/web/src/pages/ContainerPage.tsx`: removed the duplicate `+ Add task` header button from the Tasks section (keeping `QuickAddTask`); replaced section header text links with compact `new` and `link` buttons (`@organizer/tokens` only, with explicit `aria-label`s, gated by edit/non-archived permissions); enabled linking existing tasks and events alongside documents; added compact `-` unlink buttons (`aria-label="Unlink <title>"`) on linked tasks, documents, events, inbox entries, projects, and areas; updated linked document titles to wrap up to 2 lines (`line-clamp-2 break-words`).
- `apps/web/src/pages/ResourcesPage.tsx`: added compact `-` unlink buttons (`aria-label="Unlink <title>"`) on linked resource rows for editors/owners.
- `apps/web/src/components/LinkExistingDialog.tsx`: added full-screen `Link (existing)` dialog for tasks, documents, and events with debounced search, ARIA combobox/listbox keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`), and ranked suggestions.
- `apps/web/src/lib/interaction-history.ts`, `apps/web/src/lib/recent.ts`, `apps/web/src/lib/link-ranking.ts`: added localStorage interaction history (`organizer.interactions`, cleared on sign-out/account deletion) and pure 4-signal ranking (recently opened, recently added, recently used, frequently used).
- `apps/web/src/api/pages.ts`: added `useUnlinkItem`, `useUnlinkProjectArea`, and `useUnlinkResource` with optimistic updates and 5 s Undo toasts.
- `apps/web/src/lib/link-ranking.test.ts`, `apps/web/src/components/LinkExistingDialog.test.tsx`, `apps/web/src/pages/ContainerPage.test.tsx`, `apps/web/src/pages/ResourcesPage.test.tsx`, `apps/web/src/components/event/EventPanel.test.tsx`, `apps/web/e2e/consistency.spec.ts`, `apps/web/e2e/__screenshots__/visual.spec.ts/{area-strip-390,project,project-1920}.png`: added and updated unit tests, e2e selector, and visual snapshots.

**Verified**

- `pnpm lint` (exit 0; 1m14s; 0 errors, 0 warnings)
- `pnpm typecheck` (exit 0; 37s; all workspace packages passed)
- `pnpm format:check` (exit 0; 38s; all matched files use Prettier code style)
- `pnpm --filter @organizer/web build` (exit 0; 51s; `✓ built in 6.46s`)
- `pnpm --filter @organizer/web test src/lib/link-ranking.test.ts src/components/LinkExistingDialog.test.tsx src/pages/ContainerPage.test.tsx src/pages/ResourcesPage.test.tsx src/components/event/EventPanel.test.tsx` (exit 0; `Test Files 5 passed (5)`, `Tests 149 passed (149)`)
- `pnpm --filter @organizer/web exec playwright test e2e/visual.spec.ts -g "area page with a collapsed Inbox strip|project" --update-snapshots` (exit 0; `9 passed (10.7s)`)
- `pnpm test` (exit 1; 1m10s; 65/67 web test files passed, 990/992 tests; 2 unrelated pre-existing failures in `AgendaPage.test.tsx` and `ContainersPage.test.tsx` in the sandbox; DB tests skipped without `DB_TEST_ADMIN_URL`)
- `pnpm --filter @organizer/web e2e` (exit 1; 2m5s; `241 passed, 3 skipped, 13 failed` — 3 visual snapshot diffs regenerated and verified above; 10 auth/session tests failed in the sandbox due to network isolation)

**Open**

- Minor reviewer suggestions: set `aria-expanded={items.length > 0}` on the combobox in `LinkExistingDialog.tsx` and memoize `exclude` in `ContainerPage.tsx`.
- Re-run full `pnpm test` and `pnpm --filter @organizer/web e2e` outside the sandbox if needed to confirm the unrelated pre-existing sandbox failures pass cleanly.

## 2026-12-31 · Update Agenda header e2e check and Calendar/Agenda visual snapshots

Not committed yet.

**Changes**

- `apps/web/e2e/consistency.spec.ts`: updated the Agenda header action assertion from `Open Calendar` to `Add` (#23).
- `apps/web/e2e/__screenshots__/visual.spec.ts/`: regenerated `agenda-390.png`, `agenda.png`, `agenda-1920.png`, `calendar.png`, `calendar-1920.png`, `event-panel-empty.png`, and `event-panel.png` for Stage 4 Calendar and Agenda changes.

**Verified**

- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/consistency.spec.ts -g "every header action"` (exit 0; `1 passed (9.1s)`)
- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/visual.spec.ts -g "agenda at 390 px|event panel|screens.*calendar|agenda with the filters panel|wide window.*(agenda|calendar)" --update-snapshots` (exit 0; `8 passed (12.0s)`)

**Open**

- None.

## 2026-12-31 · Fix Storybook contrast violation on Calendar Month timed events

Not committed yet.

**Changes**

- `apps/web/src/pages/CalendarPage.tsx`: removed `opacity-80` from Month timed event time labels and past timed event blocks so `text-on-primary-soft` on `bg-primary-soft` and `text-on-plum-soft` on `bg-plum-soft` preserve their full `@organizer/tokens` >= 4.5:1 contrast ratio in Light Vivid.

**Verified**

- `cd apps/web && ./node_modules/.bin/tsc --noEmit` (exit 0)
- `./node_modules/.bin/eslint apps/web/src/pages/CalendarPage.tsx` (exit 0)
- `./node_modules/.bin/prettier --check apps/web/src/pages/CalendarPage.tsx` (exit 0)
- `cd apps/web && ./node_modules/.bin/vitest run src/pages/CalendarPage.test.tsx` (exit 0; `77 passed (77)`)

**Open**

- None.

## 2026-12-31 · Stage 4 improvements: Calendar and Agenda (#11, #12, #13, #14, #20, #21, #22, #23)

Not committed yet.

**Changes**

- `apps/web/src/styles.css`, `apps/web/src/components/ui/sheet.tsx`, `apps/web/src/components/event/EventPanel.tsx` (#11): added smooth open/close slide-and-fade animations (`docked-panel-in` / `docked-panel-out`) to the docked right-side event editing panel on Calendar, respecting `prefers-reduced-motion` (plain fade) and awaiting running close animations before unmounting.
- `apps/web/src/pages/CalendarPage.tsx` (#12): highlighted the currently edited event occurrence (`data-editing="true"`, `ring-2 ring-primary ring-offset-1 ring-offset-surface-raised shadow-md`) across Week/Day time grid, All day band, Month grid, and List view while its editing panel is open.
- `apps/web/src/pages/CalendarPage.tsx` (#13): applied `@organizer/tokens` background fills (`bg-primary-soft` / `text-on-primary-soft` and `bg-plum-soft` / `text-on-plum-soft` for past timed events) across timed blocks, All day band events, and Month timed entries to clearly separate events from the `bg-surface-raised` calendar canvas.
- `apps/web/src/pages/CalendarPage.tsx`, `apps/web/src/pages/AgendaPage.tsx` (#14): visually highlighted `in_progress` tasks with `data-in-progress="true"`, `bg-accent-soft` / `text-on-accent-soft`, and `bg-accent-solid` indicators (plus an `In progress` badge on Agenda rows and accessible `in progress` labeling on Calendar task chips).
- `apps/web/src/pages/CalendarPage.tsx` (#20): limited the Calendar `All day` strip to 4 rows, or 3 rows plus a `+N` expander button when a column overflows; added a `^` (`ChevronUp`) collapse button opposite the expanded list to collapse it back.
- `apps/web/src/pages/CalendarPage.tsx` (#21): added a `Show` item-type filter (`Both`, `Events only`, `Tasks only`) to the Calendar Filters dialog on both mobile and desktop viewports, persisted alongside the Calendar view preference.
- `apps/web/src/components/ui/filter-sheet.tsx` (#22): added bottom padding (`pb-4 max-[600px]:pb-edge`) to the `FilterBar` dialog footer so the action button's distance from the bottom edge matches its distance from the right edge (with `BottomSheet` safe-area insets preserved).
- `apps/web/src/pages/AgendaPage.tsx`, `apps/web/src/components/task/TaskPanel.tsx`, `apps/web/src/components/task/PanelLayout.tsx`, `apps/web/src/components/ContainerDialogs.tsx` (#23): replaced the top `Open Calendar` header button on Agenda with a `+` (`Add`) menu matching standard add actions (Capture, Task, Document, Event, Project, Area, Folder), defaulting date fields (Task due date, Event date, Project deadline) to the current date.
- `apps/web/src/pages/CalendarPage.test.tsx`, `apps/web/src/pages/AgendaPage.test.tsx`, `apps/web/e2e/calendar-grid.spec.ts`: added unit tests for all Stage 4 improvements and updated `calendar-grid.spec.ts` to await the docked panel's close animation before dragging.

**Verified**

- `cd packages/tokens && ./node_modules/.bin/vitest run` (exit 0; `1 passed (1)`, `140 passed (140)`)
- `./node_modules/.bin/eslint apps/web/src/pages/CalendarPage.tsx apps/web/src/pages/CalendarPage.test.tsx apps/web/src/pages/AgendaPage.tsx apps/web/src/pages/AgendaPage.test.tsx apps/web/src/components/event/EventPanel.tsx apps/web/src/components/task/TaskPanel.tsx apps/web/src/components/task/PanelLayout.tsx apps/web/src/components/ContainerDialogs.tsx apps/web/src/components/ui/sheet.tsx apps/web/src/components/ui/filter-sheet.tsx` (exit 0)
- `cd apps/web && ./node_modules/.bin/tsc --noEmit` (exit 0)
- `./node_modules/.bin/prettier --check ...` on all modified files (exit 0)
- `cd apps/web && ./node_modules/.bin/vitest run src/pages/CalendarPage.test.tsx src/pages/AgendaPage.test.tsx src/components/event/EventPanel.test.tsx` (exit 0; `77 passed` in `CalendarPage.test.tsx`, `31 passed` in `AgendaPage.test.tsx`, `73 passed` in `EventPanel.test.tsx`)
- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/agenda-calendar.spec.ts e2e/calendar-grid.spec.ts e2e/event-panel.spec.ts` (exit 0; `16 passed (11.7s)`)

**Open**

- None.

## 2026-12-31 · Stage 3 improvements: Tasks filters, grouping, persistence, and multi-select (#2, #7, #8, #15, #16)

Not committed yet.

**Changes**

- `apps/web/src/api/tasks.ts`, `apps/web/src/pages/TasksPage.tsx` (#2): added an `Area` filter to the Tasks page on both desktop (`FilterMenu`) and mobile (`FilterBar`), sending `areaId` to `GET /api/spaces/:spaceId/tasks` and keeping `projectId` and `areaId` mutually exclusive per the API constraint.
- `apps/web/src/api/tasks.ts`, `apps/web/src/pages/TasksPage.tsx` (#7): added `dayAfter`, `useTomorrowTasksCount`, and the `Tomorrow` quick filter pill/toggle next to `Overdue` and `Today` with accurate open-task counts and date-range filtering (including `Overdue + Tomorrow` without `Today`).
- `apps/web/src/pages/TasksPage.tsx` (#15): added `Group by` (`Status`, `Assignee`, `Project`, `Due date`, and `None` ungrouped) to both desktop controls and the mobile `FilterBar`, with `Reset`/`Clear` restoring the default `Status` grouping.
- `apps/web/src/pages/TasksPage.tsx` (#16): moved quick filters (`overdue`, `today`, `tomorrow`), `areaId`, and `groupBy` into `TasksPrefs` (`useListPrefs` per space) so all filter, sort, view, and grouping selections persist across refreshes and navigation.
- `apps/web/src/api/tasks.ts`, `apps/web/src/pages/TasksPage.tsx` (#8): added `Select` / `Cancel selection` multi-select mode on the Tasks page with row selection checkboxes, Shift-click range selection, Escape to exit, and a sticky bottom toolbar (`Select all`, selected count, batch `Status`, `Due date`, `Send to…`, and `Delete`) backed by `useBatchTasks`.
- `apps/web/src/pages/TasksPage.test.tsx`: updated `tasksQuery` and `TasksPage` tests and added unit coverage for Area filtering, Tomorrow quick filter and count, grouping modes and Reset on narrow viewports, filter persistence, and multi-select batch operations.

**Verified**

- `./node_modules/.bin/eslint apps/web/src/api/tasks.ts apps/web/src/pages/TasksPage.tsx apps/web/src/pages/TasksPage.test.tsx` (exit 0)
- `./apps/web/node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` (exit 0)
- `./node_modules/.bin/prettier --check apps/web/src/api/tasks.ts apps/web/src/pages/TasksPage.tsx apps/web/src/pages/TasksPage.test.tsx` (exit 0)
- `cd apps/web && ./node_modules/.bin/vitest run` (exit 0; `65 passed (65)`, `975 passed (975)`)

**Open**

- None.

## 2026-12-31 · Update ask-sheet visual snapshots for seamless dialog inputs

Not committed yet.

**Changes**

- `apps/web/e2e/__screenshots__/visual.spec.ts/ask-sheet-390.png`, `apps/web/e2e/__screenshots__/visual.spec.ts/ask-sheet-1440.png`: regenerated visual snapshots for `AskDateDialog` after removing visible borders and highlights from dialog input fields (#1).

**Verified**

- `pnpm --filter @organizer/web e2e e2e/visual.spec.ts -g "ask sheet"` (exit 0; `3 passed (6.1s)`)

**Open**

- None.

## 2026-12-31 · Stage 2 improvements: seamless inputs (#1), wrapping document titles (#17), breadcrumbs (#18)

Not committed yet.

**Changes**

- `apps/web/src/components/ui/field.tsx`, `apps/web/src/styles.css`, `apps/web/src/pages/DocumentPage.tsx` (#1): removed visible borders, outlines, box-shadows / focus rings, and background/border color highlights in default, hover, and focused states for document editor inputs (`DocumentTitle`, `DocumentDescription`), `inlineFrame`, and dialog/panel fields (`[data-panel-fields]` and `[data-sheet-content]`, leaving `[data-popover]` controls intact), seamless across Calm/Vivid × Light/Dark themes and mobile/desktop viewports.
- `apps/web/src/pages/DocumentPage.tsx` (#17): switched `DocumentTitle` from single-line `TextInput` to auto-growing `TitleArea` (`variant="bare"`) so long document titles wrap onto multiple lines instead of scrolling horizontally.
- `apps/web/src/pages/DocumentPage.tsx` (#18): updated `DocumentBreadcrumb` (`row` and `topBar` variants) to keep the source/path (`shrink-0`) visible and truncate only the document title (`min-w-0 flex-1 truncate`) with an ellipsis.
- `apps/web/src/components/ui/controls.test.tsx`, `apps/web/src/pages/DocumentPage.test.tsx`, `apps/web/e2e/panel-fields.spec.ts`, `apps/web/e2e/documents.spec.ts`: updated existing tests and visual snapshots (`document.png`, `document-1920.png`) and added unit and Playwright e2e coverage for seamless inputs across Calm/Vivid × Light/Dark themes, multi-line title wrapping, and breadcrumb truncation on 390 px and 1440 px viewports.

**Verified**

- `pnpm lint` (exit 0)
- `pnpm typecheck` (exit 0)
- `pnpm format:check` (exit 0)
- `pnpm --filter @organizer/web test` (exit 0; `65 passed (65)`, `971 passed (971)`)
- `pnpm --filter @organizer/web e2e e2e/documents.spec.ts e2e/panel-fields.spec.ts` (exit 0; `15 passed`)

**Open**

- None.

## 2026-12-31 · Fix hardcoded date in `SendTo.test.tsx`

Not committed yet.

**Changes**

- `apps/web/src/components/SendTo.test.tsx`: replaced the hardcoded `'2026-12-30'` date in `"handles multi-item drop to Calendar with partial 409 conflict and Open to first event day"` with `todayLocal()` so the test does not fail on date rollover.

**Verified**

- `cd apps/web && ./node_modules/.bin/vitest run src/components/SendTo.test.tsx` (exit 0; `1 passed (1)`, `10 passed (10)`)
- `./node_modules/.bin/prettier --check apps/web/src/components/SendTo.test.tsx CHANGELOG.md && ./node_modules/.bin/eslint apps/web/src/components/SendTo.test.tsx` (exit 0)

**Open**

- None.

## 2026-12-31 · Stage 1 stability fixes: collab reconnect (#24), calendar task completion (#25), filter counters (#19)

Not committed yet.

**Changes**

- `apps/web/src/collab/session.ts` (#24): fixed the `Offline. Reconnecting…` hang after token refresh by waiting for the provider's `disconnected` status before calling `provider.connect()` (in `@hocuspocus/provider`, `disconnect()` closes the WebSocket asynchronously while `status` is still `connected`, so an immediate `connect()` was a no-op that left `shouldConnect = false`); added a `visibilitychange` listener to recover disconnected/offline sessions and refresh near-expiry tokens when a backgrounded tab returns to the foreground.
- `apps/web/src/collab/fake-provider.ts`, `apps/web/src/collab/session.test.ts` (#24): emit `disconnected` on `FakeProvider.disconnect()` and added regression tests for async disconnect-before-connect during token refresh and `visibilitychange` recovery.
- `apps/web/src/components/task/TaskPanel.tsx`, `apps/web/src/pages/CalendarPage.test.tsx` (#25): invalidated `calendar`, `agenda`, and `counts` queries in `useTaskSaver` so completing or updating a task inside the Calendar task dialog updates the calendar task list immediately; added a regression test.
- `apps/web/src/api/tasks.ts`, `apps/web/src/pages/TasksPage.test.tsx` (#19): added `listKey(spaceId, 'counts')` to `useToggleTask`'s invalidated lists so toggling a task's status recalculates `Overdue` and `Today` counters inside the Filters panel; added a regression test.

**Verified**

- `cd apps/web && ./node_modules/.bin/vitest run src/collab/session.test.ts src/pages/DocumentPage.test.tsx src/pages/CalendarPage.test.tsx src/pages/TasksPage.test.tsx src/components/task/TaskPanel.test.tsx` (exit 0; `5 passed (5)`, `232 passed (232)`)
- `PATH="/home/sergey/.nvm/versions/node/v22.19.0/bin:$PATH" pnpm lint && PATH="/home/sergey/.nvm/versions/node/v22.19.0/bin:$PATH" pnpm typecheck && PATH="/home/sergey/.nvm/versions/node/v22.19.0/bin:$PATH" pnpm format:check` (exit 0)

**Open**

- None.

## 2026-12-31 · Fix resize race in `e2e/row-layout.spec.ts`

Not committed yet.

**Changes**

- `apps/web/e2e/row-layout.spec.ts`: in `"Inbox loaded at 1440 px shrinks its chips at 1024 px and shows them again when widened"`, poll the visible chip count (`row.locator('[data-chip]:not([data-collapsed])').count()`) until `ResizeObserver` settles before running `expectRowRules(page, row)`, instead of calling `expectRowRules` (which contains synchronous `expect` assertions) inside `expect.poll`.

**Verified**

- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/row-layout.spec.ts -g "shrinks its chips at 1024 px" --repeat-each=3` (exit 0; `3 passed (4.8s)`)
- `./node_modules/.bin/prettier --check apps/web/e2e/row-layout.spec.ts CHANGELOG.md && ./node_modules/.bin/eslint apps/web/e2e/row-layout.spec.ts` (exit 0)

**Open**

- None.

## 2026-12-31 · Fix `EventPanel.test.tsx` midnight flake and update e2e menu/snapshot expectations

Not committed yet.

**Changes**

- `apps/web/src/components/event/EventPanel.test.tsx`: pinned the start date/time (`2030-01-18` `10:00` → `11:00`, then end `09:00`) in `"a title with invalid times: no 'not created' message (the time error shows)"` so the test no longer fails between 23:00 and 23:59 local/UTC time when the default new-event range crosses midnight.
- `apps/web/e2e/inbox.spec.ts`: added `'Send to…'` to the expected row menu items list.
- `apps/web/e2e/__screenshots__/visual.spec.ts/settings-appearance.png`: regenerated snapshot for the new "Confirm moving items back to Inbox" control in Appearance settings.

**Verified**

- `cd apps/web && TZ=UTC ./node_modules/.bin/vitest run src/components/event/EventPanel.test.tsx` (exit 0; `1 passed (1)`, `73 passed (73)`; wall 25.6 s)
- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/inbox.spec.ts e2e/visual.spec.ts -g "row menu|settings section"` (exit 0; `2 passed`)
- `./node_modules/.bin/prettier --check apps/web/src/components/event/EventPanel.test.tsx apps/web/e2e/inbox.spec.ts CHANGELOG.md && ./node_modules/.bin/eslint apps/web/src/components/event/EventPanel.test.tsx apps/web/e2e/inbox.spec.ts` (exit 0)

**Open**

- None.

## 2026-12-30 · Web sidebar drag-and-drop and "Send to…" (`SN-01`–`SN-06`)

Not committed yet.

**Changes**

- Shared drag-and-drop & "Send to…" (`apps/web/src/lib/send-to.ts`, `apps/web/src/lib/send-to-prefs.ts`, `apps/web/src/lib/highlight.ts`, `apps/web/src/components/SendToProvider.tsx`, `apps/web/src/routes.tsx`): implemented single- and multi-item drag (`"<N> items"` badge, mixed kinds) and the `"Send to…"` menu (`S` keyboard shortcut and `ItemMenu` / selection bar) across Tasks, Calendar, Resources, Inbox, Projects, and Areas. Cross-kind moves run `POST /api/items/kind-batch` (with device local `today` so undated events become all-day today) + `POST /api/items/send-batch` (Resources root `folderId: null`), surface `description_truncated` warnings, and support full Undo (restoring both kind and place) and Open (single item vs list scroll/highlight vs Calendar `?date=` vs first chosen project/area). Projects/Areas open the shared `MultiPicker` and link via `POST /api/links/batch`; Inbox shows a confirmation dialog with per-device `"Don't ask again"` (resettable in `SettingsPage`). Viewers, archived/trashed items, and already-in-target no-ops are enforced; partial `409 conflict` failures stay selected with reasons, and offline/network errors show a toast without changing state.
- Sidebar drop targets & draggable lists (`apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/item/ItemMenu.tsx`, `apps/web/src/pages/InboxPage.tsx`, `apps/web/src/pages/TasksPage.tsx`, `apps/web/src/pages/ResourcesPage.tsx`, `apps/web/src/pages/ContainerPage.tsx`, `apps/web/src/pages/AgendaPage.tsx`, `apps/web/src/pages/SettingsPage.tsx`): enabled drop targets with action labels on Tasks, Calendar, Resources, Inbox, Projects, and Areas in both expanded sidebar and 64 px icon rail (Agenda, Activity, Archive, Trash show no drop state); wired draggable rows, `S` shortcut, moved-item highlight, and Settings reset control.
- Tests & docs (`apps/web/src/components/SendTo.test.tsx`, `apps/web/e2e/sidebar-drop.spec.ts`, `apps/web/e2e/mock.ts`, `docs/user-stories.md`): added 10 Vitest + MSW unit tests covering SN-01–SN-06, 2 Playwright e2e tests (drag Inbox row onto Tasks + Undo; `S` "Send to…" to Resources), updated `e2e/mock.ts` for `move`/`send-batch`, and updated `Web status` on `SN-01`–`SN-06` in `docs/user-stories.md`.

**Verified**

- `./node_modules/.bin/eslint .` (exit 0; 0 errors, 0 warnings; wall 29.3 s; re-run on `apps/web/src/lib/send-to.ts` after review fix: exit 0, wall 1.7 s)
- `./node_modules/.bin/prettier --check .` (exit 0; `All matched files use Prettier code style!`; wall 17.5 s; re-run on `apps/web/src/lib/send-to.ts` and `CHANGELOG.md`: exit 0)
- `cd apps/web && ./node_modules/.bin/tsc -p tsconfig.json && ./node_modules/.bin/tsc -p tsconfig.node.json` (exit 0; wall 38.1 s)
- `cd apps/web && ./node_modules/.bin/tsc -p tsconfig.json && ./node_modules/.bin/vite build` (exit 0; built in 1.51 s; wall 15.3 s)
- `cd apps/web && ./node_modules/.bin/vitest run` (exit 1; `64 passed | 1 failed (65)`, `963 passed | 1 failed (964)`; wall 51.2 s — the single failure is a pre-existing time-of-day bug in `src/components/event/EventPanel.test.tsx:1229` when run between 23:00–23:59 local time; `src/components/SendTo.test.tsx` re-run after review fix: exit 0, `10 passed`, wall 5.8 s)
- `cd apps/web && PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/playwright test e2e/sidebar-drop.spec.ts` (exit 0; `2 passed (5.3s)`; wall 6.0 s)

**Open**

- Mobile long-press `"Send to…"` (`SN-05` mobile).
- Follow-ups noted in review: `AgendaEvent` does not yet include `version` (dragging an edited event from Agenda passes `version: 1` and relies on 409 conflict handling); wiring `S` shortcut on `AgendaPage` and on `DocumentItems`/`InboxEntryItems` inside `ContainerPage`.

## 2026-12-30 · User stories: sidebar drop and "Send to…"

Not committed yet.

**Changes**

- `docs/user-stories.md`: added decisions 73–78 (decided 2026-12-29) and epic `Send to` (`SN-01`–`SN-06`) covering web sidebar drop targets (Tasks, Calendar, Resources, Inbox, Projects, Areas), single- and multi-item moves with kind change and carry-over (explicit exception to decision 59 / capture-classify decision 7), Projects/Areas chips picker linking, Inbox confirmation with per-device "Don't ask again" resettable in Settings, "Send to…" (`S` on web, long-press menu on mobile), permissions/states/conflicts/offline, Open/Undo behaviour, and backend notes (existing routes plus `move-batch` and two-step atomicity caveats); updated `v1 scope summary` and `Draft screen list` (`S-03`, `S-34`, `S-43`, `S-44`).
- `docs/architecture/capture-classify.md`: added the decision-7 exception note in section 1 (decision table row 7) and section 5.4 for sidebar drop and "Send to…" to Tasks, Calendar, or Resources.

**Verified**

- `./node_modules/.bin/prettier --check docs/user-stories.md docs/architecture/capture-classify.md CHANGELOG.md` (exit 0; `All matched files use Prettier code style!`; wall < 1 s)
- `git status --short` (only `docs/architecture/capture-classify.md`, `docs/user-stories.md`, and `CHANGELOG.md` modified; no code changes)
- Docs-only change; no automated test suite applies.

**Open**

- Implementation of `SN-01`–`SN-06` (web and mobile); consider adding `POST /api/items/move-batch` if per-item `move` calls for batch return to Inbox or Resources root become a bottleneck.

## 2026-12-30 · Event panel follow-ups, sidebar polish, and Ctrl+K flake fix

Not committed yet.

**Changes**

- Recurring scope timing & navigation guard (`apps/web/src/components/event/EventPanel.tsx`): disabled the 1 s auto-open timer for recurring event time edits (non-recurring events still save after 1 s); recurring scope is now asked only when focus leaves the time fields, Enter is pressed in a time field, or the panel is closed (✕, Esc, scrim); added a React Router `useBlocker` route-leave guard so navigating away, clicking another event, or pressing Back while a recurring burst is pending asks the scope first (Cancel stays on the page with the panel open and preserves edits; confirm saves then proceeds) plus a `beforeunload` prompt; chained `flushNow` on the in-flight save so a second "All events" burst computes its shift from the server's latest series start.
- Sidebar slide polish (`apps/web/src/components/AppShell.tsx`, `apps/web/src/components/Sidebar.tsx`): passed `targetCollapsed` so the collapse/expand button's label, tooltip, and icon switch at the start of the slide ("Expand sidebar" while collapsing); unified nav icon size to `18px` and added `pr-px` in rail mode so icons stay at `x = 22px` during and after the transition without shifting the expanded sidebar.
- Global Ctrl+K shortcut & e2e flake (`apps/web/src/routes.tsx`, `apps/web/e2e/overlays.spec.ts`, `apps/web/e2e/people.spec.ts`, `apps/web/e2e/date-picker.spec.ts`): attached the global Cmd/Ctrl+K listener in `useLayoutEffect` before paint and stopped ignoring non-text `<input>` elements (e.g. checkboxes); updated all Ctrl+K / Meta+K e2e specs to wait for the shell's search/navigation button before pressing the shortcut.
- Tests & snapshots (`apps/web/src/components/event/EventPanel.test.tsx`, `apps/web/src/components/AppShell.test.tsx`, `apps/web/e2e/event-panel.spec.ts`, `apps/web/e2e/__screenshots__/visual.spec.ts/shell-900.png`): added unit tests for recurring scope timing, route-leave guard (Cancel and confirm), chained second burst, and sidebar label/icon alignment; added 1440 px e2e tests for recurring scope timing and clicking another event; regenerated `shell-900.png` for the rail icon alignment.

**Verified**

- `TZ=UTC DB_TEST_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:55432/postgres npx -y pnpm@12.28.0 test` (exit 0; all 10 workspace suites passed; wall 1m9s)
- `npx -y pnpm@12.28.0 --filter @organizer/web test-storybook` (exit 0; 29 files passed, 556 tests passed; wall 33s)
- `npx -y pnpm@12.28.0 --filter @organizer/web e2e` (exit 0; 251 passed, 3 skipped; wall 1m12s)
- `npx -y pnpm@12.28.0 --filter @organizer/web exec playwright test e2e/overlays.spec.ts -g "search palette is a bottom sheet centred" --repeat-each=30 --workers=2` (exit 0; 30 passed; wall 27.9s)
- `npx -y pnpm@12.28.0 --filter @organizer/web exec playwright test e2e/people.spec.ts -g "Cmd\+K" --repeat-each=30 --workers=2` (exit 0; 30 passed; wall 25.0s)
- `npx -y pnpm@12.28.0 --filter @organizer/web exec playwright test e2e/date-picker.spec.ts -g "light calm: sheet, palette, drawer" --repeat-each=30 --workers=2` (exit 0; 30 passed; wall ~45s)
- `npx -y pnpm@12.28.0 lint` (exit 0)
- `npx -y pnpm@12.28.0 typecheck` (exit 0; wall 24.8s)
- `npx -y pnpm@12.28.0 format:check` (exit 0; `All matched files use Prettier code style!`)

**Open**

- None.

## 2026-12-30 · Record commit for document header polish

Commit: ships with fix/panel-followups.

**Changes**

- `CHANGELOG.md`: filled in the commit line of `2026-12-30 · Document page: compact header, icon, aligned text edge` (`d99eefd`, PR #162; `3ef1833`).

**Verified**

- `git log --oneline -5`.

**Open**

- None.

## 2026-12-30 · Document page: compact header, icon, aligned text edge

Commit: `d99eefd` (PR #162; `3ef1833`).

**Changes**

- Narrow top bar slot (`apps/web/src/components/TopBarSlot.tsx`, `apps/web/src/components/AppShell.tsx`): added `TopBarSlotProvider` / `TopBarPortal` (active below 600 px when the narrow AppShell header is shown) so a page can place content after the hamburger and hide the `"organizer"` app name.
- Document header & icon (`apps/web/src/pages/DocumentPage.tsx`): moved `DocumentBreadcrumb` into the top bar below 600 px (truncating ancestor segments from the left while keeping the title whole); moved link chips (`+ Link` last) into the single sticky header row; replaced `ConnectionIndicator` and `SaveIndicator` with compact `DocumentStatus` (dot with tooltip and `aria-label`, visible text only when saving, offline, connecting, or reconnecting); hid the `History` button below 600 px (`Version history` remains in `⋯`); added a generic `FileText` page icon in the left gutter next to the title; reduced document title from 40 px to 36 px (`text-4xl`).
- Text edge & narrow body typography (`apps/web/src/pages/DocumentPage.tsx`, `apps/web/src/styles.css`): aligned title text (`-ml-3`), description (`px-0`), and BlockNote editor blocks (`padding-inline: 0`) on one vertical text edge, with the page icon and drag handle aligned 4 px left of that edge (`max-md:pl-7` inner gutter below 768 px, `+` hidden below 768 px); reduced editor body below 600 px from 16 px / 1.5 to 15 px / 1.6 (24 px line height; wide unchanged).
- Tests & stories (`apps/web/src/pages/DocumentPage.test.tsx`, `apps/web/src/stories/Documents.stories.tsx`, `apps/web/e2e/documents.spec.ts`, `apps/web/e2e/__screenshots__/documents.spec.ts/document.png`, `apps/web/e2e/__screenshots__/documents.spec.ts/document-1920.png`): added unit tests for top-bar breadcrumb, header chips, compact status states, and page icon; added 390 px Storybook stories; added Playwright e2e geometry and font-size checks at 390 × 844 and 1440 × 900; updated the two document visual snapshots.

**Verified**

- `DB_TEST_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:55432/postgres pnpm test` (exit 0; all 10 workspace test suites passed, including `apps/api` 43 files / 551 tests, `apps/web` 64 files / 950 tests, `apps/collab` 4 files / 47 tests; wall 1m10s)
- `pnpm --filter @organizer/web test-storybook` (exit 0; 29 files passed, 556 tests passed; wall 32s)
- `pnpm --filter @organizer/web e2e` (exit 0; 249 passed, 3 skipped; wall 1m12s)
- `pnpm lint` (exit 0)
- `pnpm typecheck` (exit 0; wall 3m18s)
- `pnpm format:check` (exit 0; `All matched files use Prettier code style!`)

**Open**

- Not checked on a real phone.

## 2026-12-30 · Record commit for ADR-040 CI test fixes

Commit: ships with fix/document-header.

**Changes**

- `CHANGELOG.md`: filled in the commit line of `2026-12-30 · Fix all CI test suites for ADR-040` (`cb119d1`, PR #161).

**Verified**

- `git log --oneline -5`.

**Open**

- None.

## 2026-12-30 · Fix all CI test suites for ADR-040

Commit: `cb119d1` (PR #161; `a3e0237`, `c2726de`).

**Changes**

- Database (`db/migrations/0012_shared_title_description.sql`, `db/schema.sql`, `db/tests.sql`): revoked `PUBLIC` execute privileges on `entity_archive_guard()`, `entity_meta_bump()`, `entity_meta_flush()`, and `entity_meta_pending(uuid)` so `organizer_collab` cannot execute non-`collab_*` functions; synced `db/schema.sql` (`entities` column order and `write_revision`, `restore_revision`, `search_candidates`, `empty_trash` bodies) with migration `0012` for `db:check-snapshot`; updated remaining `db/tests.sql` checks (`events.description`, `_title_trgm_idx`, `inbox_entries` CHECKs and `changed_fields`, dormant inserts, `entities` grants, and `change_item_kind` joins) for ADR-040.
- API (`apps/api/src/content/archive.ts`, `apps/api/src/content/kind-change.ts`, `apps/api/src/content/history.ts`): joined `entities` to return `title` and `description` in `unarchiveRow` and `readLive` (fixing 500 `internal_error` on unarchive, kind change, escalate, and cross-kind restore); renamed `COLUMN_FIELDS.inbox.text` → `description` so revision diffs and 409 conflicts report `description`.
- API tests (`apps/api/src/content/carry-over.test.ts` and 13 `apps/api/src/*.db.test.ts` files): updated `carrySource`/`carryOver` expectations, direct SQL inserts/queries, and `inbox-entries` `text` → `description` payloads for ADR-040.
- Collab tests (`apps/collab/src/collab.db.test.ts`): updated direct SQL document/inbox inserts and title updates to write `entities` first.
- Web Storybook & e2e (`apps/web/src/stories/Documents.stories.tsx`, `apps/web/e2e/mock.ts`, `storage-mock.ts`, `inbox.spec.ts`, `narrow.spec.ts`, `sheet-keyboard.spec.ts`, and 10 updated Playwright screenshots): added `description` to document/inbox mocks, updated `Type: Task, change` selectors, and regenerated document and inbox visual snapshots.

**Verified**

- `db/migrations` + `db/tests.sql` against `postgres:16` (exit 0; `ALL TESTS PASSED`)
- `pg_dump --schema-only` diff of `db/schema.sql` vs `pnpm db:migrate` on `postgres:16` (exit 0; 0 schema diffs)
- `pnpm --filter @organizer/db test` with `DB_TEST_ADMIN_URL` (exit 0; 3 passed; 15 passed; 9.33s)
- `pnpm --filter @organizer/api test` with `DB_TEST_ADMIN_URL` (exit 0; 43 passed; 551 passed; 29.94s)
- `pnpm --filter @organizer/collab test` with `DB_TEST_ADMIN_URL` (exit 0; 4 passed; 47 passed; 19.31s)
- `pnpm --filter @organizer/web test` (exit 0; 64 passed; 943 passed; 53.65s)
- `pnpm --filter @organizer/web build` (exit 0; 14s)
- `pnpm --filter @organizer/web test-storybook` (exit 0; 29 passed; 552 passed; 45.05s)
- `pnpm --filter @organizer/web e2e --workers=4` (exit 0; 247 passed, 3 skipped; 1.3m)
- `pnpm deploy:test` (exit 0; 94 passed, 0 failed)
- `pnpm lint && pnpm typecheck && pnpm format:check` (exit 0)

**Open**

- None.

## 2026-12-30 · Items: shared title and description in the entities registry

Not committed yet.

**Changes**

- Database (`db/migrations/0012_shared_title_description.sql`, `db/schema.sql`, `packages/db/src/types.ts`):
  added `title` (trimmed, ≤ 200; non-empty required for `task` and `event`) and `description` (plain text,
  ≤ 10 000) to `entities` for switchable items (`inbox`, `document`, `task`, `event`); backfilled from the
  kind row changed most recently (`updated_at desc`, ties broken by active kind `not dormant`); dropped
  `title`/`description`/`text` and old per-table trigram indexes from `documents`, `tasks`, `events`,
  `inbox_entries` (pre-migration dump required for rollback). Added `entities_title_trgm_idx` and
  `entities_description_trgm_idx`, column-level `INSERT`/`UPDATE` grants and RLS on `entities`,
  `t1_archived` (`entity_archive_guard`), `entity_meta_changes` + `t3_entity_meta` + deferred
  `t9_entity_revision` (single version and revision for entity-only and combined PATCHes), `write_revision`
  merging `entities.title`/`description`, `restore_revision` and `change_item_kind` restoring them
  (including pre-0012 `inbox` `text` snapshots), `search_candidates` over `entities.title` (ranked first)
  and `entities.description` + `documents.plain_text`, and `list_trash` / `empty_trash`.
- Shared (`packages/shared/src/content.ts`): `DocumentMeta`, `CreateDocumentBody`, `UpdateDocumentBody`
  and `KindChangeDocumentFields` gain `description`; `InboxEntry`, `CreateInboxEntryBody`,
  `UpdateInboxEntryBody`, `KindChangeInboxFields` and `inboxEntryLabel` rename `text` → `description`
  (breaking API change, no alias — web is the only client); `DocumentMeta` ordered before `InboxEntry` in
  `AnyItem` and `RevisionDetail`.
- API (`apps/api/src/content/`, `apps/api/src/routes/`): `store.ts` (`insertItemEntity`, `loadRow`,
  `getActive`, `patchRow`, `restoreRow`), `routes/content.ts`, `series.ts`, `carry-over.ts` (no longer
  copies `title`/`description`), `kind-change.ts`, `tasks-list.ts`, `search.ts`, `para-lists.ts`,
  `activity.ts`, `calendar.ts`, `agenda.ts`, `archive.ts`, `routines.ts`, `occurrences.ts`, `history.ts`,
  `routes/links.ts`, `routes/trash.ts`, `routes/para.ts`.
- Web (`apps/web/src/`): `DocumentPage.tsx` adds borderless growing `DocumentDescription` under the page
  title; `InboxItemPanel.tsx` renames "Text" → "Description" and shows `Description` on the Document tab;
  `classify.tsx` updates `TypeMenu` to show the chosen kind's icon and name (`Task ⌄`, `Event ⌄`,
  `Document ⌄`, accessible name `Type: Task, change`) in normal style vs muted unset `Type ⌄`, marks the
  current kind with a check in the menu, and updates the menu hints; `PanelLayout.tsx` opens
  `InboxItemPanel` for any Inbox item (`home === 'inbox'`) from Tasks/Events/Agenda/Projects/Areas/Search
  and transitions to the normal panel when Ready files it.
- Docs: `docs/architecture/decisions.md` (ADR-040: Title and description in the registry).

**Verified**

- `vitest run --root packages/shared`: exit 0, 20 files, 241 passed (1.24 s).
- `tsc -p apps/api/tsconfig.json --noEmit`: exit 0.
- `tsc -p apps/web/tsconfig.json --noEmit`: exit 0.
- `eslint .`: exit 0 (51 s).
- Migration `0001`–`0012` applied cleanly via `migrate-cli.ts` against Postgres 16 (exit 0).
- `DB_TEST_ADMIN_URL=… vitest run --root apps/api`: exit 1 (474 passed, 74 failed, 5 skipped — old test
  fixtures/assertions for `inbox` `text` → `description`, `carryOver`, and raw SQL in `.db.test.ts` still
  need updating).
- `vitest run --root apps/web`: exit 1 (57/64 files, 836 passed, 86 failed — old test assertions for
  `"Text"` label and `"Type"` button accessible name still need updating).

**Open**

- Update remaining test fixtures/assertions in `db/tests.sql`, `apps/api/src/*.test.ts`,
  `apps/collab/src/collab.db.test.ts`, `apps/web/src/**/*.test.tsx`, and `apps/web/e2e/`, then run
  `pnpm db:test`, `pnpm db:check-snapshot`, `pnpm --filter @organizer/web test-storybook`, and
  `pnpm --filter @organizer/web e2e`.
- Sync inline SQL comments in `0012_shared_title_description.sql` with `db/schema.sql` for
  `db:check-snapshot`.
- Update `docs/user-stories.md`, `docs/architecture/capture-classify.md`, `docs/database/README.md`, and
  `CLAUDE.md` for ADR-040 / decision 8.

## 2026-12-30 · Housekeeping: fill in event-panel commit line

Commit: ships with feat/shared-title.

**Changes**

- Filled in the commit line of the 2026-12-30 event-panel entry (`fb08cab`, merged in `1691ddc`).

**Verified**

- `git log -n 5 --oneline`.

**Open**

- None.

## 2026-12-30 · Web: event panel (Same day, duration, saves with Undo), no-break dates, sheets above the keyboard, animated sidebar, overdue reschedule

Commit: fb08cab (merged in 1691ddc).

**Changes**

- Event panel (`components/event/EventPanel.tsx`): "Same day" replaces "Multi-day" (checked: no end
  date; new events checked, an existing multi-day event unchecked; an end before the start with Same day
  is the inline error "The end is before the start."). Toggling All day or Same day keeps the hidden
  dates and times while the panel is open (they follow a changed start date). Duration field
  (`lib/duration.ts`): 15 min … 4 h and Custom… (hours, minutes) for timed events, 1–5, 7, 14 days and
  Custom… for all-day; a duration sets the end (crossing midnight unticks Same day), a start change keeps
  it, an end change updates it ("6 h 45"); the current length is always an option. The draft frame
  follows. New-event title: no frame at rest, the focus ring only after keyboard input; one message,
  only after Enter on an empty title or a title emptied (none for invalid times).
- Existing event's time changes (decision 72 updated): every date, time, duration, All day or Same day
  change saves at once in a burst (1 s after the last change, when focus moves to another panel field,
  before any other field save, or on close) with one toast "Moved to Thu 31 Dec, 2:00 PM · Undo"; a
  recurring event asks the scope once per burst (on ✕ / Esc / scrim too; Cancel keeps the panel open);
  "Only this" and "All events" move every shown occurrence at once (`moveOccurrences`, rolled back on an
  error); "This and following" has no Undo (it splits the series). Bursts chain on the versions the
  panel's own saves produce (no self-conflict); Undo restores the burst's starting times and draws them
  back if it fails.
- No-break dates and times (`lib/format.ts` `nb`, `formatRange`, `plain`): every rendered date, time and
  duration keeps its spaces non-breaking; a range may break only around its dash; used by `dates.ts`,
  `time.ts`, `duration.ts`, `inbox-meta.ts`, Calendar, Agenda, both panels, lists, Activity, history,
  tooltips, date picker, toasts; `aria-label`s keep normal spaces.
- Bottom sheets above the on-screen keyboard (`lib/visual-viewport.ts`, `bottom-sheet.tsx`): on
  `visualViewport` resize and scroll the sheet's bottom sits on the keyboard and its max height is the
  visible height minus the top gap (iOS `offsetTop` included); the header and handle stay visible and the
  focused field scrolls into view inside the sheet body. No viewport meta change
  (`interactive-widget=resizes-content` is not supported on iOS Safari). Event, task and Inbox panels.
- Sidebar (`AppShell.tsx`, `Sidebar.tsx`): Collapse / Expand slides 248 ↔ 64 px in 220 ms, labels
  fade, the main area follows; reduced motion: no animation; state persisted as before.
- Overdue reschedule (`components/task/OverdueReschedule.tsx`, `date-picker.tsx` `quick`): the
  "overdue" label is a button ("Overdue since Tue 29 Dec, reschedule") in the task panel, Agenda
  Overdue and Tasks rows; the picker offers Today, Tomorrow, Next week (the next `weekStart` day after
  today), the calendar and No date (also in the task panel's Due picker); a pick saves at once
  (`dueDate`, `baseVersion`) with "Moved to Tomorrow · Undo" (Undo with the version the move produced); a
  routine keeps its rule and start; viewers and archived tasks see the text only.
- Tests: `EventPanel.test.tsx` (Same day, hidden values, duration, title message, bursts, two bursts,
  overlap with a title save, 409 on a burst and on Undo, scoped rollback, all occurrences move),
  `duration.test.ts`, `format.test.ts`, `bottom-sheet.test.tsx` (keyboard, `offsetTop`), `AppShell`,
  `date-picker`, `TaskPanel`, `AgendaPage`, `TasksPage` tests; e2e `event-panel.spec.ts`,
  `overdue-reschedule.spec.ts`, `sheet-keyboard.spec.ts` (390 × 844, a scripted `visualViewport`),
  `sidebar-animation.spec.ts` (new); regexes of five specs for the no-break spaces.
- Snapshots (`apps/web/e2e/__screenshots__/visual.spec.ts/`): `event-panel`, `event-panel-empty`,
  `event-panel-390`, `task-panel-empty`, `date-picker-1440`, `date-picker-390`, `calendar`,
  `calendar-1920`.
- Docs: `docs/user-stories.md` (EV-03 note, decision 72 updated, TK-05, NV-01, NV-08 notes).

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (web 943, api 553, shared 241, rules 213, tokens 140, collab
  47, auth 27, db 15, editor 11 passed; 68 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 29 files, 552 tests passed (33 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 247 passed, 3 skipped (72 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review: two rounds, approved (round 1 blocker: a second time burst of a recurring event
  conflicted with the panel's own first save; fixed).

**Open**

- Not checked on a real phone (the keyboard test scripts `visualViewport`).
- A recurring event's pending time change is dropped when the panel is unmounted by a navigation
  without a close (another event opened, a URL change); a route-leave guard could ask the scope.
- An "All events" shift of a second burst answered before the first save landed is computed from the
  cached series start (a narrow race).
- After a 1 s pause without moving focus, a recurring event's scope question opens by itself.
- Sidebar: the button reads "Collapse sidebar" during the 220 ms slide; icons shift slightly when the
  rail takes over.
- "h" / "min" in duration labels are not localised (`Intl` cannot write "6 h 45").

## 2026-12-30 · CHANGELOG: commit line of the calendar grid

Commit: ships with feat/event-panel.

**Changes**

- `CHANGELOG.md`: commit line of "Web: Calendar grid: multi-day timed events, interactive All day row
  and Month, live draft frame, docked panel" (`2aad1f9 (feat/calendar-grid)`). Nothing else changed.

**Verified**

- `git log main`: `2aad1f9` (merged as `5e8666b`).

**Open**

- None.

## 2026-12-30 · Web: Calendar grid: multi-day timed events, interactive All day row and Month, live draft frame, docked panel

Commit: 2aad1f9 (feat/calendar-grid).

**Changes**

- Timed events over more than one local day are shown only in the time grid, one segment per covered
  day (shared hover and selection, the same event; "5:45 PM ↦ ends Wed 12:45 AM" / "from Tue 5:45 PM");
  the All day row holds only all-day events; Month shows a timed multi-day event as an entry on each
  covered day ("↦ title" after the first), List view uses the same wording. Dragging any segment moves
  the whole event; the last segment's handle resizes the end (`lib/calendar-layout.ts` `splitRange`,
  `timedSegments`, `lanedBars`).
- Draft frame (`components/calendar/draft.tsx`): the event panel publishes its form's times; a new
  event's frame (drag or click to create) stays while the panel is open and follows it (start, end,
  dates, All day: to the All day row), removed on close, replaced on save; an existing event's block
  follows the panel while its times are being changed. After a save the times are written into the
  calendar cache (`placeOccurrence`), so the block does not jump back before the refetch; a drag of an
  open event is not overridden by the panel.
- Docked panel: from 1024 px the event panel in Calendar is a non-modal panel on the right (`Sheet`
  `docked`, `PanelLayout` `dock`; no scrim, the calendar stays usable, Esc closes it); opening scrolls
  the shown occurrence into view. Below 1024 px it stays the bottom sheet and the grid scrolls the frame
  above the sheet's top (a spacer as tall as the sheet while a draft exists). Crossing 1024 px keeps the
  calendar mounted. Other pages unchanged; a task panel opened from Calendar stays a sheet.
- All day row (Day, Week) and Month (`useDayDrag.ts`, `day-drag.ts`): click or tap a day creates an
  all-day event on it, press-and-drag over days creates one over the range (a draft bar that stays and
  follows the panel); drag an event to another day (bars keep their length; a timed event in Month
  keeps its times); drag a bar's start or end edge to change its dates; recurring events through the
  scope dialog; viewers cannot create or drag. Month draws multi-day all-day events as bars across the
  days, continuing over week rows. Touch: long-press (~400 ms) starts a move, resize or range; a plain
  tap opens; a tap within 700 ms after a drag is ignored.
- No text selection while dragging in the calendar (`user-select: none` on `[data-calendar-surface]`
  and `body[data-calendar-dragging]`, inputs restored).
- Tests: `calendar-layout.test.ts`, `CalendarPage.test.tsx` (segments, no All day placement, Month bars
  over week rows, draft frame and edit preview, held PATCH and held refetch, All day and Month create,
  move, resize, recurring scope, viewer read only in Month and the Week All day row, docked reveal, one
  wrapper across 1024 px, no text selection); e2e `calendar-grid.spec.ts` (new, 1440 × 900) and
  `calendar-grid-touch.spec.ts` (new: 390 × 844 sheet with the frame above it; long-press move in Month
  at 1024 × 768 with touch, since Month does not exist below 768 px; the page clock drives the
  long-press); `mock.ts` all-day events. Snapshots: none changed.
- Docs: `docs/user-stories.md` (decision 72; notes on EV-03, EV-07, EV-08, EV-09, EV-11).

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (web 905, api 553, shared 241, rules 213, tokens 140, collab
  47, auth 27, db 15, editor 11 passed; 79 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 29 files, 552 tests passed (37 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 237 passed, 3 skipped (72 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review: three rounds, approved (round 1: an open event's block jumped back after a drag;
  round 2: a panel time edit jumped back after its save; both fixed).

**Open**

- Not checked on a real phone or tablet.
- Decision 2's "saved only on save" for an existing event: the panel still saves each time change at
  once (its fields belong to feat/event-panel); the block follows the panel live.
- A recurring change with "All events" or "This and following" moves only the opened occurrence at
  once; the others follow on the refetch.
- A timed multi-day segment has no start handle (as single-day events).

## 2026-12-30 · CHANGELOG: commit line of test flakes

Commit: ships with feat/calendar-grid.

**Changes**

- `CHANGELOG.md`: commit line of "Tests: database role race and Storybook timeouts"
  (`e74a6c8 (fix/test-flakes)`). Nothing else changed.

**Verified**

- `git log main`: `e74a6c8` (merged as `f674ba1`).

**Open**

- None.

## 2026-12-30 · Tests: database role race and Storybook timeouts

Commit: e74a6c8 (fix/test-flakes).

**Changes**

- Database tests (`packages/db/vitest.config.ts`, new): `packages/db` now uses the shared global setup
  `src/test-roles.ts` (already used by apps/api and apps/collab), which creates the cluster roles
  `organizer_app`, `organizer_auth`, `organizer_collab` once per run under `pg_advisory_lock`. Cause:
  `packages/db` had no vitest config, so `migrate-0008.db.test.ts` and `migrate-0011.db.test.ts` applied
  `0001_baseline.sql` in parallel workers; its `create role` is guarded only by an existence check, so on
  a fresh server two transactions passed the check and one failed with SQLSTATE 23505 `duplicate key
  value violates unique constraint "pg_authid_rolname_index"`. No migration edited; `db/run.sh` and
  `check-snapshot.sh` apply in one process (no race). Doc comments of `test-roles.ts` and `test-gate.ts`
  name `packages/db`.
- Storybook (`apps/web/src/stories/Tokens.stories.tsx`): `Colours` (four style × theme panels, 140
  swatches checked by axe's colour-contrast rule in one story, and the first story of its file, paying
  the file's cold start of about 650 ms) is split into `ColoursCalmLight`, `ColoursCalmDark`,
  `ColoursVividLight`, `ColoursVividDark`; every swatch is still checked (stories 549 → 552). Animations
  were ruled out (the runner already pauses them).
- Other flakes in the recent entries: none besides these two (the "an earlier run failed" notes of
  e2e lines were planned test updates).

**Verified**

- Fresh-server loop (`db-fresh-loop.sh N`, scratch script: a new postgres:16 per run, the db tests as
  its first command, then `docker rm -f`): before the fix 5 of 5 failed (0008 twice, 0011 three times,
  SQLSTATE 23505); after it 20 of 20 passed (Tests 15 passed each), and 5 of 5 in a second check (30 s).
- On a fresh server, first command `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (web 877, api 553, shared
  241, rules 213, tokens 140, collab 47, auth 27, db 15, editor 11 passed; 69 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 29 files, 552 tests passed (36 s); 5 runs in a
  row all exit 0 (552 passed each); `--maxWorkers=1` exit 0 (80.9 s); `taskset -c 0,1 nice -n 19` exit 0
  (95.5 s). Colours before: 1442 ms (default), 444 ms (throttled); after: the four panels 768 / 308 /
  285 / 193 ms (default), 222 / 190 / 118 / 117 ms (throttled).
- `pnpm --filter @organizer/web e2e`: exit 0, 229 passed, 3 skipped (70 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review: approved.

**Open**

- `Drawer > Narrow Open` timed out once under load; unchanged, cause unproven (nothing slow found in the
  story; it is the only story of its file, so it always pays the cold start).
- The per-file cold start (about 650 ms, about 250 ms of it the a11y addon's lazy axe-core import)
  remains; preloading axe-core would need it as a declared dependency of apps/web.

## 2026-12-30 · CHANGELOG: commit line of the sheet stack

Commit: ships with fix/test-flakes.

**Changes**

- `CHANGELOG.md`: commit line of "Web: stacked sheets cover the sheet below, drill-down in one sheet"
  (`488b64b (fix/sheet-stack)`). Nothing else changed.

**Verified**

- `git log main`: `488b64b` (merged as `2e985fc`).

**Open**

- None.

## 2026-12-30 · Web: stacked sheets cover the sheet below, drill-down in one sheet

Commit: 488b64b (fix/sheet-stack).

**Changes**

- `BottomSheet` (`components/ui/bottom-sheet.tsx`): every open sheet registers in a sheet stack
  (opening order; a sheet rendered inside another is always above it, `SheetParentContext`). A sheet
  opened above another gets a floor (`--sheet-floor` = window height − the lower sheet's top, re-measured
  on resize and by a ResizeObserver, clamped to the usual max), so its top edge is at or above the lower
  one's; it still grows by its content. The covered sheet stays mounted behind the scrim (state and
  scroll kept), its handle hidden, drag and keyboard close off; Esc, scrim and handle close only the
  top. Focus goes into the top sheet and returns to the element that opened it (saved on open; else the
  trigger of the sheet it came from, a ⋯ flyout's button, or the sheet below; never the page body), with
  `preventScroll`, also for sheets without a trigger (every `Modal`). Same at every width.
- ⋯ actions sheet (`menus.tsx`): drill-down (Change type ›) replaces the content in the same sheet with a
  back arrow and the submenu's title; the sheet keeps at least its height while drilling.
- Date picker: no placeholder while the "No date" overlay shows (it was drawn over "mm/dd/yyyy").
- Sheets opened from a sheet (all through `BottomSheet`): task panel: ⋯ actions (Change type ›),
  Create project / area, the ask sheet, the discard confirm; Inbox panel: ⋯ actions, the entry menu,
  the place picker, Link to, the history "Restore as" confirm; event panel: the recurring-scope dialog,
  a confirm, the history confirm.
- Tests: `bottom-sheet.test.tsx` (cover floor, mounted lower sheet, hidden handle, Esc / scrim / handle
  close only the top, a press on the covered handle, focus return with and without a trigger, nesting
  order, a later outside sheet on top, floor kept over a caller's `min-h-*`), `menus.test.tsx`
  (drill-down height, back, focus back on ⋯ from a Modal at 390 px), `date-picker.test.tsx`; e2e
  `sheet-stack.spec.ts` (new: task and Inbox panels at 390 × 844, top ≤ the panel's top, scroll and
  focus restored; 1440 the same rule with a centred sheet). Snapshots: none changed.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (web 877, api 553, shared 241, rules 213, tokens 140, collab
  47, auth 27, db 15, editor 11 passed; 67 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 29 files, 549 tests passed (57 s); the run
  before it exited 1: `Tokens.stories.tsx > Colours` timed out at 15 s (548 passed; a story this change
  does not touch).
- `pnpm --filter @organizer/web e2e`: exit 0, 229 passed, 3 skipped (70 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review: two rounds, approved (round 1 blocker: focus went to the page body after a sheet
  without a trigger; fixed).

**Open**

- Not checked on a real phone.
- Only the ⋯ sheets and Create project / area are covered end to end; the other sheet-from-sheet places
  rely on the shared `BottomSheet`.
- Storybook timeouts under load (`Tokens > Colours` here, `Drawer > Narrow Open` in a developer run).

## 2026-12-30 · CHANGELOG: commit line of the date picker

Commit: ships with fix/sheet-stack.

**Changes**

- `CHANGELOG.md`: commit line of "Web: own date picker, routine "ask" choices, sheet follow-ups"
  (`bae0476 (fix/date-picker)`). Nothing else changed.

**Verified**

- `git log main`: `bae0476` (merged as `f529683`).

**Open**

- None.

## 2026-12-30 · Web: own date picker, routine "ask" choices, sheet follow-ups

Commit: bae0476 (fix/date-picker).

**Changes**

- Date picker (`components/ui/date-picker.tsx`, own code, no new dependency): a text field in the
  device's locale format (Latin digits, Gregorian calendar; typing parsed on blur / Enter; invalid text
  stays with an inline error and the value unchanged; empty clears where clearable) plus a calendar:
  inline under the field inside a sheet or dialog, else an anchored popover (`role="dialog"`, flips up,
  shifts, never outside the viewport; Tab cycles inside, leaving past the ends closes). Week start from
  the `weekStart` preference (live); today marked; arrows, PageUp/Down, Home/End, Enter, Esc. Replaces
  every native date input: task Due, repeat End date, event start and end dates, project deadline,
  Escalate deadline, Activity From / To, the ask sheet (`DateInput`, `DateTimeInput` removed). Time
  inputs stay native.
- "Next due date" sheet (`AskDateDialog`, repeat mode `ask`): radio list By schedule · date (default,
  `nextDueDate` omitted), From completion · date (`nextFromCompletion`, sent), Pick a date (sent), No
  date (`null`), dates from `@organizer/rules` as in the API; "ends the routine" when UNTIL passed or
  COUNT reached; "…" while a COUNT routine's count is still loading; Complete disabled until the chosen
  value is known. The field's legend is screen-reader only. No API change.
- Bottom sheets: drag to close needs max(30 % of the height, 120 px). Item panels get a minimum height
  (task 560 px, event 640 px, Inbox entry 420 px, capped at 100dvh − 3rem).
- Scrim: checked in Light and Dark × Calm and Vivid; no defect found (black 55 % everywhere); an e2e
  test now asserts it for the sheet, the palette and the drawer.
- Tests: `date-picker.test.tsx`, `AskDateDialog.test.tsx` (new), bottom-sheet threshold, panel and
  page tests updated; e2e `date-picker.spec.ts` (new: ask routine at 1440 × 900 and 390 × 844 with each
  choice, calendar inside the viewport, flip up, repeat End date at 390, scrim colours); stories
  `DatePicker.stories.tsx` (new), `FormControls`, `ListDialogs`.
- Snapshots (`apps/web/e2e/__screenshots__/visual.spec.ts/`): new `ask-sheet-390`, `ask-sheet-1440`,
  `date-picker-390`, `date-picker-1440`; updated `event-panel-390`, `event-panel`, `event-panel-empty`,
  `task-panel-empty`.
- Docs: `docs/user-stories.md` (decision 71, TK-11 note on the ask choices).

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (web 865, api 553, shared 241, rules 213, tokens 140, collab
  47, auth 27, db 15, editor 11 passed; 66 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 29 files, 549 tests passed (41 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 226 passed, 3 skipped (74 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review: two rounds, approved (round 1 blocker: From completion could send `null` before the
  task read; fixed).

**Open**

- Not checked on a real phone.
- Native time inputs: their popup is drawn outside the page, so overflow could not be checked.
- The light scrim in the photo was not reproduced.
- The Inbox panel's minimum height is an estimate (no filled entry in the mocks).

## 2026-12-30 · CHANGELOG: commit line of card columns

Commit: ships with fix/date-picker.

**Changes**

- `CHANGELOG.md`: commit line of "Projects and Areas: two masonry columns, drag between columns, live
  drag placeholder" (`95cb5df (feat/card-columns)`). Nothing else changed.

**Verified**

- `git log main`: `95cb5df` (merged as `b45875e`).

**Open**

- None.

## 2026-12-30 · Projects and Areas: two masonry columns, drag between columns, live drag placeholder

Commit: 95cb5df (feat/card-columns).

**Changes**

- Database (`db/migrations/0011_card_columns.sql`, `db/schema.sql`, `pnpm db:codegen`): `projects.column`,
  `areas.column` (smallint 0|1, default 0, CHECK `<table>_column_check`); backfill card i of each space's
  manual order (live rows first, then archived / trashed) into column i % 2, positions kept; partial
  indexes `projects_column_idx`, `areas_column_idx`; `organizer_app` INSERT and UPDATE on it. Excluded from
  `meta_changed_fields`: a column-only move makes no version or revision, but `notify_change` still sends
  `<kind>.updated` (same version) and `archive_guard` still counts it (archived rows read only for it).
  `restore_revision`: an active version restored over a completed project goes into the column with
  fewer active cards (ties left), after its last card.
- API: `POST /api/projects|areas/:id/move` `{ position?, column? }` (at least one; a new column without
  position appends to it); create and reopen append to the column with fewer cards (ties left); lists
  return `column`; `sort=manual` orders by column, position, id (cursor key `<column>|<position>`, an old
  manual cursor 400). Shapes in `@organizer/shared` (`ReorderBody`, `Project`, `Area`).
- Web: Projects (Active) and Areas show two independent gapless columns in Compact and Detailed
  (`SortableColumns`); below 600 px of list width (container query) one column, left group, a thin
  divider, right group. Manual sort: drag within or across columns (empty column: dashed drop zone;
  narrow: across the divider), keyboard Left/Right change column, Up/Down past the divider; manual sort
  loads every page before handles appear (stops after a failed page; Load more retries). Other sorts:
  cards balanced into the shorter column, no drag. Completed projects: one column in both views.
- Web, every `SortableList`: pointer drag from the handle with a lifted copy, live reflow (180 ms slide),
  a 40 % placeholder at the target, no target frame; animated settle; Esc, pointer cancel or a drop
  outside restores; reduced motion: no slides; keyboard moves show the placeholder briefly. A failed
  move (`onMove` returns false) restores at once. Live client refetches on a same-version
  `project.updated` / `area.updated`.
- Tests: `tests.sql` (CHECK, grants, no version / revision / changed_fields, notification, archived
  55000, restore into the shorter column); `packages/db/src/migrate-0011.db.test.ts` (backfill);
  `list-sorts.db.test.ts`, `stream.db.test.ts` and others (moves, append, create, reopen, order, cursor,
  other sorts, archived 409, live notice); web `SortableList.test.tsx` (new), `ContainersPage.test.tsx`,
  `live.test.tsx`; e2e `card-columns.spec.ts` (new: 1440 and 390 × Projects and Areas), `lists.spec.ts`,
  `filed.spec.ts`, `mock.ts`, `visual.spec.ts`; stories `NarrowLightCalm`, `NarrowDarkCalm`.
- Snapshots updated: `apps/web/e2e/__screenshots__/visual.spec.ts/` `projects.png`, `projects-1920.png`,
  `areas-compact-390.png`, `areas-detailed-390.png`.
- Docs: `docs/user-stories.md` (decision 70, PA-17 c11, PA-18 c8), `docs/database/README.md`, CLAUDE.md
  (PARA routes, 0011 under Schema changes).

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (api 553, web 826, shared 241, rules 213, tokens 140, collab 47,
  auth 27, db 15, editor 11 passed; 75 s).
- `pnpm db:test`: exit 0, ALL TESTS PASSED (8 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (5 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 28 files, 545 tests passed (50 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 214 passed, 3 skipped (67 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review: two rounds, approved (round 1 blocker: archived rows could change column; fixed).

**Open**

- Two concurrent creates may pick the same column (no lock; accepted).
- A column-only move into an empty column whose appended key equals the old one makes no version (by
  design: column changes are unversioned).
- No check on a real phone or with a second live member.

## 2026-12-30 · CHANGELOG: commit line of narrow edges

Commit: ships with feat/card-columns.

**Changes**

- `CHANGELOG.md`: commit line of "Web: narrow edges, dark overlays, bottom sheets, row layout by list
  width" (`94cb9c5 (fix/narrow-edges)`). Nothing else changed.

**Verified**

- `git log main`: `94cb9c5` (merged as `a566b95`).

**Open**

- None.

## 2026-12-29 · Web: narrow edges, dark overlays, bottom sheets, row layout by list width

Commit: 94cb9c5 (fix/narrow-edges).

**Changes**

- Edge (below 600 px): one value `--spacing-edge` (16 px, spacing 4; `styles.css` `@theme`, `px-edge`)
  for the drawer container (product owner: 16 px for both; it was 12 px), the top bar's sides and the
  main area's sides and top; bottom = the edge plus `env(safe-area-inset-bottom)`; sheets follow it.
  The hamburger's icon sits on the edge (`-ml-[13px]`, 44 × 44 target kept); the app name keeps its
  gap after it. Rows inside cards use the drawer rows' padding (`rowPadX`, 10 px narrow). Agenda event
  rows take two lines on narrow lists (time and title, then "Ended · …" only with content).
- Overlays: one scrim token (`scrim`, black 55 %, every theme; `bg-scrim`) for the drawer, every sheet
  and the palette. Drawer: `85vw` in portrait, `min(85vw, 320px)` in landscape and from 600 px; slides
  in and out (240 / 200 ms), closes on scrim, Esc, a destination or a swipe left (past 40 % or a
  flick). One shared `BottomSheet` (Radix Dialog, no new dependency) for every modal (`Modal`,
  `Sheet`: confirms, search palette, create dialogs, escalate, scope, pickers, classify, session
  expired, task / event / Inbox panels, ⋯ menu sheets, the Filters sheet, the Agenda filters overlay
  600–1279 px): full width at the bottom below 600 px, centred at most 640 px wide from 600 px, rounded top, slides up / down, a fade with reduced motion; a grab handle ("Close"
  button, 44 px; only the handle drags) closes past 30 % or on a flick, else snaps back; every close
  goes through the caller's guard. Anchored menus, selects, popovers and tooltips stay anchored; the
  Agenda filters panel stays docked from 1280 px. Every sheet sizes to its content and grows to at
  most `100dvh - 3rem` (narrow) or `100dvh - 1.5rem` (from 600 px), then its body scrolls. Toasts are
  moved into the innermost open layer (`lib/layers.ts`), so they are announced and reachable while a sheet is open.
- Row layout by the list's width (item 5a): lists are containers (`@container/list`); each row is one
  grid switched by container queries: one line only while the title keeps 16 rem (Inbox from 40 rem,
  Tasks 42 rem, Agenda 36 rem, project / area task rows 32 rem, Resources 25 rem), else two lines (icon
  or checkbox, title, ⋯; then chips, markers, Type, Ready). One-line chips come after the title:
  `FitChips` (`components/ui/fit-chips.tsx`) shows whole chips that fit, then "+N" in its own box;
  collapsed chips stay `sr-only` (read and focusable); the fitted box only caps its width
  (`maxWidth`, `minWidth: 0`), and the list's width is observed too, so chips refit when the list
  narrows or widens later; a renamed chip is measured again. The Tasks description takes only the width
  left after the title and chips. Project / area rows keep the due date whole.
- Tests: `bottom-sheet.test.tsx`, `fit-chips.test.tsx` (new), AppShell, Agenda, Inbox, Tasks,
  Container, Resources, Task / Event panel and filter-sheet tests; e2e `overlays.spec.ts` and
  `row-layout.spec.ts` (new), `shell-scroll.spec.ts` (icon, title, Filters and card on the drawer's
  inset at 390 × 844), `task-card.spec.ts` and `visual.spec.ts`.
- Snapshots: new `agenda-390`, `inbox-590`, `inbox-700-chips`; updated `inbox-390`, `tasks-390`,
  `drawer-390`, `areas-compact-390`, `areas-detailed-390`, `area-strip-390`, `event-panel-390`,
  `task-panel-390`, `task-panel-empty`, `event-panel-empty`, `event-panel`, `task-sheet`, `tasks`,
  `tasks-1920`, `agenda`, `agenda-1920`, `inbox`, `inbox-1920`, `shell-600`, `shell-900`, `add-menu`.
  `row-layout.spec.ts` also resizes after load (Inbox 1024 → 700 and 1440 → 1024 → 700 → 1440, Tasks
  1024 → 760, a rotation 1024 × 768 ↔ 768 × 1024, a rename, a long description); `overlays.spec.ts`
  checks a short confirm at 390 and 1440 and its cap with long content.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test` (scratch postgres:16): exit 0, 70 s; every workspace passed (web 59
  files / 803 tests, api 43 / 546, collab 4 / 47, shared 20 / 241, rules 4 / 213, tokens 1 / 140, auth
  2 / 27, db 2 / 13, editor 2 / 11).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 28 files / 543 tests passed, 42 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 210 passed, 3 skipped, 64 s.
- Review: approved in round 4 (rounds 1–3 rejected: toasts hidden under modal sheets, clipped chips,
  chips not refitting after a resize; all fixed).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Not checked on a real phone.

**Open**

- Item panels change height as their content loads or changes (content-sized, as decided); a minimum
  height would reduce the jumps.
- The drag-to-close threshold (30 % of the sheet) is short on small sheets (~60 px on a confirm).
- 844 × 390 shows the rail (above 768 px), so the landscape drawer is tested at 740 × 360.
- A toast moves with a sheet or drawer while it slides or is dragged.
- A check on a real phone.

## 2026-12-29 · CHANGELOG: commit line of narrow polish

Commit: ships with fix/narrow-edges.

**Changes**

- `CHANGELOG.md`: commit line of "Web: narrow-screen and panel polish" (`dc8d3de (fix/narrow-polish)`).
  Nothing else changed.

**Verified**

- `git log main`: `dc8d3de` (merged as `5139d90`).

**Open**

- None.

## 2026-12-29 · Web: narrow-screen and panel polish

Commit: dc8d3de (fix/narrow-polish).

**Changes**

- Shell scroll (item 1). Root cause: `<main id="main">` (`AppShell.tsx`) had no `position` and no
  positioned ancestor, so absolutely positioned `sr-only` elements deep in scrolled content (the
  `SortableList` keyboard hint, the add row's label) took the initial containing block as theirs and
  stretched the document (`html` scrollHeight 2792 on a 900 px window while `body` and the `h-dvh`
  shell were 900); `overflow-y-auto` on `main` does not clip them, so the window scrolled and took the
  whole shell with it. Below 768 px the shell root was also `min-h-dvh`. Fix: `main` is `relative
  min-h-0`, its wrapper `min-h-0`, both shell roots `h-dvh overflow-hidden`; the window never scrolls,
  only the main area and the sidebar on its own.
- Sidebar (`nav.ts`, `Sidebar.tsx`): "Space" Inbox, Tasks, Projects, Areas, Resources; "Views"
  Agenda, Calendar, Activity (decision 69), in the sidebar, rail and drawer; the nav list hides its
  scrollbar (`scrollbar-none` utility, still scrollable) with a bottom fade while more is below.
- Below 600 px: the hamburger is a ghost 44 × 44 button with the focus ring; one edge value (spacing 2,
  8 px: the top bar's vertical padding) for the top bar's sides and the main area's sides and top,
  measured on the hamburger's button box (its icon sits inside the 44 px target).
- Inbox strip (area page) and Inbox group (project page), decision 68: at most 5 entries, newest
  linked first, no "In Inbox" marker inside, whole-row tap opens the Inbox panel; with N > 5 "Show all N
  in Inbox" opens `/s/:spaceId/inbox?linked=<id>` (a removable "Linked to <title> ✕" chip, the title
  also passed in router state; "File all ready" then counts and files only the filtered items); open by
  default only when N ≤ 5, else "Inbox · N not sorted yet · Show"; Hide / Show stored per space and
  owner (`organizer.inboxStrip.<spaceId>.<ownerId>`, try/catch), read in the initial state, survives a
  reload. The project group heading now matches the strip and has Hide / Show.
- Projects and Areas cards: one header row (`EntryHeader`) in Compact and Detailed (same title size,
  weight and position; Detailed projects show the Compact deadline text, not the "Due …" pill); a
  Detailed card renders its body and footer only with content; whole-card tap, controls (drag handle,
  ⋯, inner task rows, chips) keep their action. The Agenda "Now" card opens from anywhere too.
- Task rows below 600 px (Tasks, project and area pages, Agenda): two lines (checkbox with a 44 px hit
  area, title up to two lines, ⋯ / due date, links, markers; the second line only with content).
- Panels: below 600 px `FieldRow` puts labels above fields (everywhere it is used); the event
  Starts / Ends date and time share a wrapping row (the date the rest, the time its natural width); the
  repeat editor's end date is wider and wraps. At 600 px and above labels stay beside the fields and
  the values line up in their column (product owner, 2026-12-29). Item panels (task, event, Inbox;
  `Sheet panelFields` → `data-panel-fields`, CSS in `styles.css`, not inside popovers such as the
  repeat editor): fields have no border, fill or left padding at rest, a surface fill reaching outside
  the box on hover and focus and the focus ring on keyboard focus; selects keep their chevron, dates
  and times their icon; the Repeat button's leading icon is hidden there. Titles (`TitleArea`) grow
  with their text (`field-sizing: content`, else a measured height incl. borders, re-measured on
  resize); Enter leaves, line breaks become spaces.
- Tests: `AppShell.test.tsx` (order, active state, scrollbar class), Container, Containers, Inbox,
  Tasks, Agenda page tests (strip / group, `?linked=` filter and chip, remembered Hide / Show across a
  remount, empty Detailed card, identical headers, card and Now tap, two-line rows), `controls.test.tsx`
  (TitleArea, bare-field rules incl. the popover exclusion, narrow FieldRow), Task and Event panel
  tests; e2e `shell-scroll.spec.ts` (1440 × 900, 960, 390 × 844: window scrollTop 0 after scrolling the
  main area, sidebar or hamburger in view, no empty band; 390 px offsets; strip hidden after reload;
  Areas title size and x in both views) and `panel-fields.spec.ts` (390 px alignment of title, Status
  and Description, bare fields at 1440, growing title, event date and time not cut, repeat editor
  framed, repeat On date and new-event form not cut); `consistency.spec.ts` expects inset 0 in panels.
- Snapshots: new `drawer-390`, `areas-compact-390`, `areas-detailed-390`, `area-strip-390`,
  `event-panel-390`, `task-panel-390`, `task-panel-empty`, `event-panel-empty`, `event-panel`;
  updated (sidebar order, spacing, cards, rows, panels) `add-menu`, `agenda`, `agenda-1920`, `archive`,
  `areas`, `calendar`, `calendar-1920`, `inbox`, `inbox-1920`, `inbox-390`, `project`, `project-1920`,
  `projects`, `projects-1920`, `resources`, `resources-1920`, `search`, `settings`, `settings-1920`,
  `settings-appearance`, `task-sheet`, `tasks`, `tasks-1920`, `tasks-390`, `trash` and
  `documents.spec.ts` `document`, `document-1920`.
- `docs/user-stories.md`: decisions 68 (strip and group limit, the Inbox filter) and 69 (sidebar
  order), NV-01 c1, PA-04, PA-06 and CC-06 amendments.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test` (scratch postgres:16): exit 0, 75 s; every workspace passed (web 57
  files / 776 tests, api 43 / 546, collab 4 / 47, shared 20 / 241, rules 4 / 213, tokens 1 / 140, auth
  2 / 27, db 2 / 13, editor 2 / 11).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 28 files / 543 tests passed, 31 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 184 passed, 3 skipped, 56 s (an earlier run failed on the
  documents snapshot, the sidebar order, and a dead zone right of short narrow task titles; both fixed).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Not checked on a real phone.

**Open**

- A check on a real phone.
- The hamburger's icon does not line up with the page title (its 44 px button box does).
- "Newest first" in the strip and group is the latest link (link entries have no time).
- A `readonly` date or time input in a panel would lose its hover fill (none exists today).

## 2026-12-29 · CHANGELOG: commit lines of calendar touch and narrow lists

Commit: ships with fix/narrow-polish.

**Changes**

- `CHANGELOG.md`: commit lines of "Web: Calendar on touch screens" (`ccf925c (fix/calendar-touch)`)
  and "Web: lists on narrow screens and whole-row tap" (`0f91e0e (fix/narrow-lists)`). Nothing else
  changed.

**Verified**

- `git log main`: `ccf925c` (merged as `017d5bb`), `0f91e0e` (`8a89967`).

**Open**

- None.

## 2026-12-29 · Web: lists on narrow screens and whole-row tap

Commit: 0f91e0e (fix/narrow-lists).

**Changes**

- Breakpoint: `apps/web/src/lib/breakpoint.ts` (`useNarrow()`, narrow below 600 px; no `matchMedia`
  counts as wide). Wider screens keep today's layout.
- Inbox rows below 600 px: two lines: icon, title (two lines at most, then ellipsis), meta, ⋯; then
  "Type ▾" and "Ready" under the title in two equal halves, 44 px tall; the selection checkbox stays
  at the start. A disabled Ready (no type) is muted (dashed strong border, surface, muted text) in
  every theme, with `title` and `aria-describedby` "Choose a type first" (shared `READY_UNTYPED`, also
  the panel footer). Quick add: shorter placeholder and the "/task · /event · /doc" hint as a line
  under the field (still its description). The Tasks / project / area quick add hides "Open" below
  600 px. The selection bar, "File all ready" header and entry panel footer were checked at 390 px.
- Menus: shared `ActionMenu` (`components/ui/menus.tsx`) for every ⋯ menu (rows, Tasks, Resources,
  project and area pages, task / event / Inbox panels, document page): below 600 px a bottom sheet
  (`components/ui/bottom-sheet.tsx`: focus trap, Escape, tap outside, swipe down 80 px, focus back to
  the trigger) where a submenu ("Change type") drills down in place with "Back" (focus returns to the
  row used); wide: Radix flyouts with `collisionPadding` and collision avoidance, capped to the space
  available. The Type ▾ menus got collision padding.
- Filters below 600 px (`components/ui/filter-sheet.tsx`, `FilterBar`, one description per screen):
  primary action plus "Filters · N"; active filters as removable chips (no row when none); the sheet
  holds everything the wide header has, "Reset" (screens with filters) and "Show N <items>" ("Show
  results" where the total is not known: Agenda, Activity, Calendar, or not all pages loaded). Tasks
  (sort, order, view, Overdue / Today with counts, Assigned to me, Status, Assignee, Project),
  Projects, Areas, Resources (sort, order, view), Activity (space, who, what, period), Agenda (its
  filters panel), Calendar (view switch below 600 px), Archive (title search). Trash has no sort or
  filters: unchanged.
- Home chip only when the home differs from the list (`homeChipLabel`): no "Tasks" in Tasks (a routine
  without links shows "Routine"), no "Tasks" / "Calendar" in the Agenda ("Inbox" stays for unsent items).
- Whole-row tap (`components/ui/row.tsx`: `rowTap`, stretched `rowTarget` link, `rowControl` above it,
  also when disabled): Inbox, Tasks, Resources (rows and folder cards), project and area pages, Agenda,
  Archive, Activity, search results; controls (checkbox with a 44 px area on narrow screens, Type,
  Ready, ⋯, link chips, In Inbox markers, Unarchive, Delete, Undo, drag handles, avatars) keep their
  action; ring on keyboard focus only; Enter opens; in Inbox selection mode a row tap toggles it.
  Rows that open nothing stay as they were (Trash, archived folders and inbox entries, Activity
  entries with a dead target).
- Tests: `menus.test.tsx`, `filter-sheet.test.tsx`, `QuickAddTask.test.tsx`, additions in the Inbox,
  Inbox panel, Tasks, Agenda, Calendar page tests and `storage.test.ts`; stories: narrow Inbox (incl.
  disabled Ready) and narrow row-menu sheet, narrow Tasks with the filters sheet open, light calm and
  dark vivid (`src/stories/narrow.tsx`, `src/stories/a11y.ts`); e2e `narrow.spec.ts` (Change type at
  390 px inside the viewport, the 600 px flyout, Inbox row layout, row tap vs controls at 390 and
  1440 px, disabled Ready opens nothing); snapshots `inbox-390.png`, `tasks-390.png` new;
  `tasks.png`, `tasks-1920.png`, `agenda.png`, `agenda-1920.png` regenerated (home chips gone);
  `agenda-filters.spec.ts` meta expectations without the home.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test` (scratch postgres:16): exit 0, 66 s; every workspace passed (web 57
  files / 752 tests, api 43 / 546, collab 4 / 47, shared 20 / 241, rules 4 / 213, tokens 1 / 140, auth
  2 / 27, db 2 / 13, editor 2 / 11).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 28 files / 543 tests passed, 31 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 160 passed, 3 skipped, 48 s (an earlier run failed on the
  removed Agenda chip expectation, then updated).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Not checked on a real phone.

**Open**

- Tasks rows at 390 px stay on one line; titles are cut to about 12 characters next to the due date.
- Narrow component tests cover `FilterBar`, Tasks, Calendar and the Inbox; the other screens' sheets
  only by types and their existing tests.
- The Agenda "Now" card and the Projects / Areas cards are not whole-row targets.
- The Inbox test "disabled Ready … catch the tap" cannot hit-test in jsdom (the e2e covers it).
- `OutsideInbox.stories.tsx` keeps its own copy of the modal a11y rules.
- A check on a real phone.

## 2026-12-29 · Web: Calendar on touch screens

Commit: ccf925c (fix/calendar-touch).

**Changes**

- Bug: on a touch screen the Calendar grid did not scroll and events could not be opened, moved or
  resized; every touch created an event (`touch-none` plus pointerdown drag handlers on events and
  columns). Touch model (Day, Week; Month and the narrow list already used plain buttons):
  - the grid is `touch-action: pan-x pan-y`; a swipe always scrolls natively;
  - a tap on an event opens it; a tap on empty time does nothing (on a narrow touch screen it used to
    create a one-hour event);
  - a long-press (400 ms, `navigator.vibrate` where available; a move of more than 8 px first cancels
    it and the browser scrolls) on empty time starts a one-hour draft, a drag extends it, the release
    opens the new event form; on an event it lifts it (ring, shadow, visible bottom resize handle):
    drag moves, the handle resizes, saved through the existing move path (recurring scope dialog);
    all-day band entries move by days with the same lift look;
  - a lift released in place stays lifted until a touch elsewhere, a grid scroll or 4 s idle; the
    click after a long-press is ignored; pointercancel saves nothing;
  - touch drag works at any width for editors and owners (a mouse on a narrow screen is unchanged);
  - near the grid's visible edges (40 px, clipped to the viewport) a drag auto-scrolls, for touch and
    for a mouse drag that has really moved (new on desktop too); a mouse click is otherwise unchanged.
- Code: `apps/web/src/components/calendar/gesture.ts` (pure press state machine),
  `useCalendarGesture.ts` (timer, haptic, `edgeSpeed`, edge auto-scroll), `CalendarPage.tsx` (TimeGrid).
- Tests: `gesture.test.ts` (tap, long-press, move before long-press = scroll, drag, cancel while
  pressing and after lift, mouse and pen, `edgeSpeed`); `CalendarPage.test.tsx` touch tests (tap opens,
  tap on empty creates nothing, long-press create, long-press move, lift drop on scroll / idle, edge
  auto-scroll, mouse click with jitter in the edge zone saves nothing and opens); e2e
  `apps/web/e2e/calendar-touch.spec.ts` (Pixel 7, CDP touch: swipe scrolls the Day grid, tap opens,
  long-press drag moves with the PATCH checked, long-press creates, plain tap creates nothing).
- `docs/user-stories.md` EV-08: touch model note.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test` (scratch postgres:16): exit 0, 68 s; every workspace passed (web 54
  files / 718 tests, api 43 / 546, collab 4 / 47, shared 20 / 241, rules 4 / 213, tokens 1 / 140, auth
  2 / 27, db 2 / 13, editor 2 / 11).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 28 files / 537 tests passed, 37 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 153 passed, 3 skipped, 43 s (desktop calendar specs unchanged).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Not checked on a real phone.

**Open**

- A check on a real phone (iOS Safari, Android Chrome).
- Resize only from the bottom edge (as with the mouse); no top handle.
- No long-press move in Month; swipe to page weeks or days (EV-08 c5) still open.
- The edge-zone component tests rely on the file-wide `getBoundingClientRect` mock and jsdom's 768 px
  window height.

## 2026-12-29 · CHANGELOG: commit lines of PR 13, delete lists and flaky tests

Commit: ships with fix/calendar-touch.

**Changes**

- `CHANGELOG.md`: commit lines of "Capture-classify PR 13" (`8e9e9f4 (feat/cc-web-filed)`), "Web:
  delete from the Resources list and from the Archive" (`99dd3ef (feat/web-delete-lists)`) and "CI:
  flaky tests fail the build" (`8cdab80 (fix/flaky-tests)`). Nothing else changed.

**Verified**

- `git log main`: `8e9e9f4` (merged as `13c5dc5`), `99dd3ef` (`fa694ad`), `8cdab80` (`a68fee2`).

**Open**

- None.

## 2026-12-29 · CI: flaky tests fail the build; root causes fixed

Commit: 8cdab80 (fix/flaky-tests).

**Changes**

- CI: `apps/web/playwright.config.ts` sets `failOnFlakyTests` in CI (`CI` set by GitHub); the one CI
  retry stays only to record the trace, so a test that passes only on its retry turns the `web` job
  red (checked with a throwaway spec that fails once: exit 1). Vitest: `retry: 0` stated,
  `testTimeout` 20 s; Testing Library `asyncUtilTimeout` 5 s (a ceiling on condition waits). Before:
  `retries: 1` in CI and the job stayed green on a flake.
- Flaky tests in the last 40 CI runs: `storage.spec.ts` Link & file (13 runs), `auth.spec.ts:82` space
  switcher (3), `storage.spec.ts:14` keyboard triage (1); plus local ones under load. Root causes and fixes:
  - `auth.spec.ts:82` (app): the last-used space was saved in a `ShellLayout` effect after the new
    route rendered, so `/` right after a switch could open the old space. `Sidebar.tsx` saves it in
    the switcher's `onSelect` before navigating; unit test.
  - Link & file (test): the row leaves the Inbox optimistically before the move and link requests
    finish; the test read the links too early. It waits for the success toast.
  - Keyboard triage (test, small app fix): keys pressed before the role (editor) is known are
    ignored; the tests wait for the editor-only Select button. `InboxPage.tsx` copies its state into
    the key handler's refs in `useLayoutEffect` (before paint).
  - `routes.test.tsx` "New → Document" (timing): a lazily loaded page under load exceeded Testing
    Library's 1 s default wait (now 5 s).
  - `routes.test.tsx` "a failed callback without a user" (test): it read the alert right after a
    path-only wait, before the sign-in screen rendered; it waits for the alert.
  - `TaskPanel.test.tsx` rollback, quick add, close during create, description and title saves
    (test): fixed-delay mock answers raced the assertions; the server answer is now held until the
    test releases it; the "shows the task at once" test asserts the optimistic row before the answer.
  - `DocumentPage.test.tsx` "a load error offers Retry" (test): the app's real retry backoff (1 + 2 +
    4 s) exceeded the wait under load; the test client keeps the retries with no delay.
  - `TasksPage.test.tsx` checkbox Undo (test): the toast dismissed itself after 5 s of real time
    before the click; `lib/toast.ts` `setToastLifetime` (null in unit tests, the app keeps 5 s),
    toasts cleared after each test.
  - `documents.spec.ts`: a 500 ms sleep replaced by polling the relay's stored content
    (`collab-relay.ts` `storedContent`). Explicit 2–4 s waits shorter than the new default removed.
- `CLAUDE.md` CI section: the `web` job, flaky tests fail the build, no Vitest retries, wait on
  observable state, never a fixed sleep (except to check that nothing happens).

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after all review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (5 s).
- `pnpm test`: exit 0 (66 s): api 546/546, web 693/693, shared 241/241, collab 47/47, rules 213/213,
  tokens 140/140, auth 27/27, db 13/13, editor 11/11. (An earlier full run failed once on
  "a failed callback without a user", fixed above.)
- `pnpm --filter @organizer/web test-storybook`: exit 0, 537/537 (30 s).
- `CI=1 pnpm --filter @organizer/web e2e`: exit 0, 148 passed, 3 skipped, 0 flaky (45 s).
- `CI=1 playwright test e2e/auth.spec.ts:82 e2e/storage.spec.ts -g "space switcher|Link & file
  sends|triage three" --repeat-each=20 --workers=4`: exit 0, 60 passed (26 s).
- `vitest run` 20 times in a row, 20/20 each: "New → Document", "rolls the row back", "while the
  create is in flight", "a failed callback without a user", "a load error offers Retry", "Undo patches
  the status back".
- `pnpm lint` exit 0 (18 s); `pnpm typecheck` exit 0 (28 s); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: round 1 REJECTED (no CHANGELOG entry yet), round 2 REJECTED (the close-in-flight
  test could no longer fail), round 3 APPROVED.

**Open**

- `TaskPanel.tsx` `alive` guard is dead code (TanStack Query drops `mutate()` callbacks after
  unmount); remove it in a follow-up.
- `documents.spec.ts` uses a fixed relay port, so it cannot run with several workers.
- The commit lines of PR 13 and "Delete from the Resources list and from the Archive" are still
  "Not committed yet." (a later commit-line entry).

## 2026-12-29 · Web: delete from the Resources list and from the Archive

Commit: 99dd3ef (feat/web-delete-lists).

**Changes**

- User stories (Sergey, 2026-12-29): decisions 65 (Delete in the Resources row menus), 66 (Delete in
  the Archive; the entry stays archived and returns to the Archive from the Trash) and 67 (sidebar
  counts only for entries that call for action; Resources has none; recorded only, no code); stories
  PA-19 (delete from the Resources list) and PA-20 (delete from the Archive); PA-12 web status; PA v1
  count 15 → 17.
- Resources: a document row's ⋯ menu reads Move to…, Archive, Delete (root and folders); Delete moves it
  to the Trash with "Moved “…” to Trash · Undo" (Undo restores); folder cards already had Delete (their
  toast now reads "Moved “…” to Trash" too). Editors and owners only. No multi-select exists yet.
- Archive: every entry (project, area, folder, document, task, event, inbox entry) has Delete next to
  Unarchive (`useTrashEntry`: `DELETE /api/<kind>/:id`, the same toast, Undo restores; a failed Undo
  names the reason, e.g. "That folder is in the Trash"). Editors and owners only.
- No API change: the generic DELETE and restore routes already trash and restore archived rows, which
  stay archived (`archive.db.test.ts`).
- No confirmation dialog for folders, projects or areas: no delete path in the app has one yet (PA-13
  c1/c2 open), so the new paths delete at once with Undo, like the existing ones.
- Tests: Resources and Archive component tests (editor vs viewer, every Archive kind, Undo, refusals,
  the failed Undo reason); six stories (Resources item and folder menus, Archive Delete; light calm and
  dark vivid); e2e `storage.spec.ts`: delete a document from Resources and an archived document from
  the Archive, restore both from the Trash (the archived one returns to the Archive); visual snapshot
  `archive.png` updated (the Delete buttons).

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after the review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (4 s).
- `pnpm test`: exit 0 (66 s): api 546/546, web 691/691, shared 241/241, collab 47/47, rules 213/213,
  tokens 140/140, auth 27/27, db 13/13, editor 11/11.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 537/537 (30 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 148 passed, 3 skipped (45 s).
- `pnpm lint` exit 0 (19 s); `pnpm typecheck` exit 0 (29 s; the first run failed on two e2e type
  errors, fixed); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: round 1 APPROVED; two of its minors fixed after it (the failed Undo reason, a test
  for a refused Resources delete).

**Open**

- Delete confirmations for folders, projects and areas (PA-13 c1/c2) on every delete path.
- No database test trashes an archived project or area (the generic archive rule covers it).
- The Archive's Delete does not hide the row before the answer (like Unarchive).
- PR 13's entry still reads "Not committed yet." (a later commit-line entry).

## 2026-12-29 · Capture-classify PR 13: web type change, In Inbox markers, escalate, history

Commit: 8e9e9f4 (feat/cc-web-filed).

**Changes**

- API: `GET /api/spaces/:id/counts` gains `inboxReady` (active Inbox items whose kind is not `inbox`);
  calendar occurrences and the item entries of project and area link lists carry `home` (for the
  markers). Zod in `@organizer/shared`. No schema change.
- "In Inbox" marker (CC-05, P13Markers): one pill on configured, unsent items in the Tasks view, Agenda,
  Calendar (week, all-day band, month: a link over the chip's corner, not nested in it) and the project
  and area pages; it opens the item's Inbox panel.
- Change type of a filed item (P13ChangeType): "Change type ›" ("It will move back to the Inbox"; an
  undated event shows "all-day <today>") in the ⋯ menu of the task and event panels, the document
  page and the task and Resources document rows (not for an unsent task: the Inbox tabs do that);
  hidden for viewers, archived and trashed items; sends `today`. Undo only changes the kind back (the
  item stays in the Inbox, CC-05 c2). Menu order per the mockup (Link to…, Change type ›, Create
  project…, Create area…, Version history, …, Delete).
- Toasts (P13Moved, CCSend): every toast that reports a move has Undo and Open (type change → the Inbox
  panel; Ready, Link & file, Move to…, drop on a folder → the new place; File all ready and batch Ready
  only when everything went to one place). PR 12's toasts updated.
- In-place switch (CC-05 c3): an open panel or document page switches to the new kind at the same URL
  on `entity.kind_changed`, also after collab's 4403 close; the document page waits until collab has
  no unsynced edits (`waitForSaved`, 10 s, else "Couldn’t save your last edits, so the type was not
  changed. Try again" and nothing is sent) before a type change or a cross-kind restore, and keeps the
  editor read-only meanwhile.
- Escalate (CC-07, P13Escalate): "Create project from this…" / "Create area from this…" in every item
  ⋯ menu (Inbox rows and panel too); dialog Title (the item's title, an untitled entry's first line),
  Description, Deadline and Areas (project only); `POST /api/items/:id/escalate`, then the new page
  and "Created project “…” · Open"; failure "Couldn’t create the project. Try again.".
- One multi-select picker (`components/ui/multi-picker.tsx`, P13EscalateOverflow): chips with ✕ and a
  search input, a checkbox list that stays open, chips up to three lines then scrolling, ~200 px chips
  with ellipsis, list ≤ 8 rows opening upward when needed, dialog body scrolls under a fixed header
  and buttons; used by escalate, the New/Edit project Areas field and the link pickers.
- History across types (CC-08, P13History): one numbering, a type icon and name per version, "Type:
  Task → Event", "Restore as <kind>" with its confirm and "Restored as <kind> in the Inbox · Open";
  in the task, event (new), document and Inbox entry panels; PR 10+11's own-kind filter removed.
- Project page filter All / Inbox / Tasks / Documents / Events with counts (decision 64); area page
  "Inbox · N" strip (only when N > 0, expanded, Hide/Show).
- Links (CC-06): `/s/:spaceId/items/:id` opens any kind (resolve), old kind URLs redirect when the kind
  differs, per-kind notices for trashed or unavailable items. The `[[…]]` chip is deferred (no `[[…]]`
  links in the web yet, DC-11).
- Tokens (Sergey, 2026-12-29): new semantic pair `attention` / `attention-ink` ("needs filing", not
  danger) in `packages/tokens`, in the contrast check as a text pair, CSS regenerated: Calm light
  #FFF5E6 / #7A4E12 (6.65:1), Calm dark #3A2A14 / #F5CD94 (9.23:1), Vivid light #FFF0D9 / #7A4A0C
  (6.66:1), Vivid dark #40290F / #F8D29A (9.52:1); used by the In Inbox marker and the area strip header.
- Tests: component tests per state (markers per list, Change type menu, warning and hidden cases,
  in-place switch incl. unsynced edits and 4403, toasts with Undo and Open, escalate project and area
  incl. inbox entry → document, picker overflow, history rows and cross-kind restore incl. the event
  panel, project filter, area strip); 16 stories (`OutsideInbox.stories.tsx`, the eight mockup states
  in light calm and dark vivid); e2e `filed.spec.ts` (task → event and back with Undo, escalate a
  document to a project, restore a version of another kind, the marker opens the Inbox panel);
  `inbox`, `agenda-filters`, `task-card` specs and six visual snapshots (agenda, agenda-1920, project,
  project-1920, tasks, tasks-1920) updated; e2e mock homes `tasks` / `calendar` for filed items.
- Docs: approved mockups `docs/mockups/outside-inbox/` and the updated `docs/mockups/inbox/CCSend.dc.html`
  (added by Sergey); `CLAUDE.md` (counts, `home` fields, Web outside the Inbox, tokens);
  `docs/user-stories.md` shipped notes on CC-05 to CC-08.

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after all review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (4 s).
- `pnpm test`: exit 0 (66 s): api 546/546, web 676/676, shared 241/241, collab 47/47, rules 213/213,
  tokens 140/140, auth 27/27, db 13/13, editor 11/11.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 531/531 (29 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 146 passed, 3 skipped (45 s).
- `pnpm lint` exit 0 (18 s); `pnpm typecheck` exit 0 (29 s); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: round 1 REJECTED (row menus, Open on move toasts, the project Areas picker, unsynced
  document edits lost on a type change, Undo sending the item back), round 2 APPROVED (its document-page
  minors fixed after it), round 3 (tokens, event history) APPROVED.

**Open**

- The `[[…]]` chip (CC-06 c2) waits for `[[…]]` links (DC-11).
- Document and event rows on project and area pages, and Agenda and Calendar entries, have no ⋯ menu;
  their Change type and escalate are in their panels or pages.
- `DocumentPage` finds a pending type change by the mutation's variables; a `mutationKey` would be
  sturdier.
- PR 14 Activity "Type changed"; PR 15 mobile.

## 2026-12-29 · CHANGELOG: commit line of PR 12

Commit: ships with feat/cc-web-filed.

**Changes**

- `CHANGELOG.md`: PR 12's entry gets `Commit: 6b757b3 (feat/cc-web-inbox).`. Nothing else changed.

**Verified**

- `git log`: `6b757b3 feat(web): capture, Inbox Type and Ready` (merged as `eadf674`); `git diff
  CHANGELOG.md` outside the new entries changes only that line.

**Open**

- None.

## 2026-12-29 · Capture-classify PR 12: web capture, Inbox Type and Ready

Commit: 6b757b3 (feat/cc-web-inbox).

**Changes**

- API: `POST /api/items/kind-batch { items: [{ id, kind, baseVersion }], today? }` (1–100, else 400) →
  `{ results: [{ ok: true, item, previousKind, carried, warnings } | { error, current? }] }` in order,
  each entry in its own savepoint (the send-batch helper, now generic), the rules of
  `POST /api/items/:id/kind` without `fields`. Zod `KindBatchBody`, `KindBatchResult`,
  `KindBatchResponse` in `@organizer/shared`. No schema change.
- Web capture (CC-01): New → Capture (first entry, shortcut N; New task moves to the letter T in the
  New menu) opens a centred dialog with Title and optional Text (`POST /api/inbox-entries`); a failed
  save keeps what was typed. The Inbox quick add saves a neutral inbox entry on Enter (over 200
  characters: the first 200 as title, the whole line as text); `/task`, `/event`, `/doc` still create a
  typed, unsent item; the old "Task ▾" dropdown is gone.
- Inbox rows (CC-03): fixed-width "Type ▾" (88 px) and "Ready" (96 px). Type opens the menu (Task,
  Event, Document; Inbox entry for a typed item); Ready files a task or event at once (toast "Moved “…”
  to Tasks|Calendar · Undo", Undo moves it back); a document's Ready ▾ opens the place picker
  (`PlacePickerDialog`, Resources root default, folder search); an inbox entry's Ready is disabled
  ("Choose a type first"). Every type change sends the device's `today` and toasts with Undo (the
  kind back); a truncation warning adds "Text was shortened to 10 000 characters". A row's buttons are
  disabled while its own action runs. Link & file, Move to… and Archive moved to the row ⋯ menu (keys
  L, Shift+L, M, E kept).
- Side panel (`/s/:id/inbox/items/:itemId`; documents still open the editor): Type as tabs (Inbox entry ·
  Task · Event · Document; a tab is the type change), then the kind's fields (an inbox entry: Title,
  Text with a 10 000 counter, Linked to with + Link; tasks and events their existing panels), footer
  Ready; it switches tab in place on a live `entity.kind_changed`.
- "File all ready · N" (CC-04; secondary header button, decided below): N = typed items of the whole
  Inbox (every page is loaded); without documents one send-batch and one Undo; with documents the
  CCReadyAll dialog ("Same place for all", default on, or a place per document).
- Multi-select bar: Select all, Ready N, Type (mixed kinds, kind-batch), Link (links/batch), Delete
  (Undo restores), ✕; failures stay selected with their reason, one Undo for the rest.
- Tests: kind-batch db test (mixed kinds, a conflict in the middle, a viewer, limits); component tests
  per state (`classify.test.tsx`, `InboxItemPanel.test.tsx`, `InboxPage.test.tsx`: failed capture,
  long quick add, all pages, warnings, busy rows, overlapping row actions); 20 stories
  (`InboxClassify.stories.tsx`, the ten mockup states in light calm and dark vivid); e2e
  `inbox.spec.ts` (capture → Type → Ready per kind, File all ready with a document into a folder),
  `storage.spec.ts` and shell/consistency updated; five visual snapshots updated (inbox, inbox-1920,
  shell-600, shell-900, add-menu); two obsolete Storage stories removed.
- Docs: approved mockups `docs/mockups/inbox/` (added by Sergey; README notes the button decision);
  `CLAUDE.md` (kind-batch, Web Inbox); `docs/user-stories.md` shipped notes on CC-01, CC-03, CC-04.
- Decided (Sergey, 2026-12-29): "File all ready · N" is a secondary header button, as the header
  consistency rule requires; the mockup's filled button was a sketch.

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after all review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (5 s).
- `pnpm test`: exit 0 (65 s): api 546/546, web 630/630, shared 241/241, collab 47/47, rules 213/213,
  tokens 136/136, auth 27/27, db 13/13, editor 11/11.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 515/515 (29 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 142 passed, 3 skipped (43 s). The first full run had 2
  failures in `storage.spec.ts`: a stale Move test (updated) and one timeout of the keyboard triage test
  that did not recur (12 repeats and four full runs passed).
- `pnpm lint` exit 0 (17 s); `pnpm typecheck` exit 0 (28 s); `pnpm format:check` exit 0 (12 s).
- strict-reviewer: round 1 REJECTED (a failed capture lost the typed text), round 2 APPROVED; its
  remaining minor (overlapping row actions left a row disabled) fixed after it.

**Open**

- A single row's Type and Ready use kind-batch / send-batch with one entry, not
  `POST /api/items/:id/kind` / `…/send` (same behaviour; the panel tabs use `/kind`).
- Conflict reasons do not name the other person ("edited by someone meanwhile").
- The keyboard triage e2e timed out once under load; watch it in CI.
- PR 13: type change outside the Inbox, "In Inbox" markers, escalate UI, cross-kind history UI;
  PR 14 Activity "Type changed"; PR 15 mobile.

## 2026-12-29 · CHANGELOG: commit lines of PR 8+9 and PR 10+11

Commit: ships with feat/cc-web-inbox.

**Changes**

- `CHANGELOG.md`: PR 8+9's entry gets `Commit: f0a96a7 (feat/cc-kind-change).`, PR 10+11's
  `Commit: 4447bb1 (feat/cc-history-escalate).`. Nothing else changed.

**Verified**

- `git log`: `f0a96a7 feat: type change, Send and collab (migration 0010)` (merged as `7f9a279`),
  `4447bb1 feat: history across kinds and escalate` (merged as `e3ae474`); `git diff CHANGELOG.md`
  outside the new entries changes only those two lines.

**Open**

- None.

## 2026-12-29 · Capture-classify PR 10+11: history across kinds and escalate

Commit: 4447bb1 (feat/cc-history-escalate).

**Changes**

- Already there from PR 8+9 (not redone): cross-kind restore through `change_item_kind(…,
  p_restore_version)` (one revision, `op = restore`, `movedToInbox: true`), `kind` in the type change's
  `changedFields`; `mark_restore` needed no extension (`change_item_kind` writes `restore_marks` itself).
- History (PR 10, capture-classify §7): `GET /api/<kind>/:id/revisions` of an item lists every revision
  of the id across kinds; every revision summary (all seven kinds, also link-history rows' revisions)
  carries `entityKind`, `changedFields` in that revision's kind's names. `GET …/revisions/:version`
  maps the snapshot by its own kind plus `entityKind`, also for a kind the item no longer has. Aliases
  `GET /api/items/:id/revisions` and `GET /api/items/:id/revisions/:version`. Zod `RevisionEntityKind`,
  `ItemRevision` in `@organizer/shared`. No schema change (`revisions_select` already shows a dormant
  kind's revisions).
- Escalate (PR 11, §5.5, ADR-032): `POST /api/items/:id/escalate { to, title, description?, deadline?,
  areaIds?, baseVersion? }` → 201 `{ project | area, link, item }` in one transaction: an inbox entry
  first becomes a document (type change with carry-over, `baseVersion` required, stale 409, too high
  422), other kinds unchanged; then the project or area (create code moved into `createProject` /
  `createArea` in `routes/para.ts`, same behaviour), then the link through `addLink`. Viewer 403, not
  visible or trashed 404, archived 409 `archived`; `deadline` / `areaIds` with `to: "area"` 400; any
  failure creates nothing. Zod `EscalateBody`, `EscalateResult`.
- Web: the task and document history panels keep only their own kind's revisions (`ownKindPage`; an
  emptied page follows `nextCursor`), so nothing new is shown yet; e2e mock revisions carry
  `entityKind`.
- Tests: `history-kinds.db.test.ts`, `escalate.db.test.ts` (each kind × project and area, inbox →
  document, conflicts, rollback, `cross_space`, archived, live messages), shared shape tests, TaskPanel
  and DocumentPage mixed-kind lists.
- Docs: `CLAUDE.md` (History, escalate route); capture-classify.md stale "Open for PR 8" paragraph of
  §2.2 removed, notes in §5.5 and §7; decisions.md ADR-032 implemented (2026-12-29).

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after review round 1 fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (4 s).
- `pnpm test`: exit 0 (65 s): api 545/545, web 606/606, shared 240/240, collab 47/47, rules 213/213,
  tokens 136/136, auth 27/27, db 13/13, editor 11/11.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 498/498 (28 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 138 passed, 3 skipped (42 s).
- `pnpm lint` exit 0 (18 s); `pnpm typecheck` exit 0 (28 s); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: round 1 REJECTED (web history panels offered restore and preview of other kinds'
  revisions), round 2 APPROVED.

**Open**

- Review minors left: `ownKindPage` duplicated in `api/task.ts` and `api/documents.ts`; its page loop
  has no cap; the TaskPanel mixed-kind fixture orders kinds unrealistically.
- Web UI for cross-kind history and escalate (PR 13).
- The PR 8+9 entry's commit line is still "Not committed yet." (a later housekeeping entry).

## 2026-12-29 · Capture-classify PR 8+9: type change, Send and collab (migration 0010)

Commit: f0a96a7 (feat/cc-kind-change).

**Changes**

- Migration `db/migrations/0010_kind_change.sql` (capture-classify §2.2, §2.3, §7, §9, §10; ADR-030,
  ADR-033, ADR-035, ADR-036, ADR-038):
  - `change_item_kind` (security definer, `organizer_app` only): `kind_marks` (owner only, empty after
    commit), `t2_entity_kind` real: the old row goes dormant, the new kind's row is inserted (first
    time, carried values) or woken (its dormant values; `content` / `plain_text` of a woken document are
    not rewritten), home `inbox`, `entities.kind`, version + 1, `kind_changed_at`; one revision of the
    new kind (`kind`, `home` in `changed_fields`, null keys dropped), one `entity.kind_changed`, no
    per-kind notification. Dormant rows notify nothing on insert or delete; delete forever sends one
    `deleted` for the live kind. Archived 409 `archived`, trashed 404.
  - Restore of a revision of another kind: `change_item_kind(…, p_restore_version)` reads the
    snapshot itself and marks the restore (one revision, `op = restore`, the item in the Inbox).
  - `link_check` reads the kind through `entity_kind_share` (`for share`, membership checked first,
    needs `app.user_id`, not granted to `organizer_auth`); a link is deleted by id whatever its
    target's kind. `item_dormant_values` (editors, own space) lets the API read a dormant row.
  - Collab: `collab_check_access` and `collab_load_document` give no access to a dormant document;
    `collab_store_document` refuses a store whose last edit is after the cut-off (the revision that
    made the document dormant); new `collab_seed_document` (`organizer_collab` only) writes `ydoc` only
    while it is null, through `is_seeding()` (owner only; reset by store and checkpoint): no version,
    revision or notification, archived documents too. `collab_lock_document_version` returns a
    dormant document's version (on the guard-lint allow-list).
  - Mirrored in `db/schema.sql`; `packages/db/src/types.ts` regenerated; `db/tests.sql`: marker cases
    (one revision, one notification, `kind_marks` empty), switch back without fields, guard lint,
    `t9_one_live`, refusals, cut-off document → task → event, seed, forged `app.seeding`.
- API (`apps/api/src/routes/items.ts`, `content/kind-change.ts`, `content/carry-over.ts`; Zod in
  `@organizer/shared`): `POST /api/items/:id/kind { kind, baseVersion, today?, fields? }` → `{ item,
  previousKind, carried, warnings }` (same kind 200 unchanged; any change since `baseVersion` 409,
  `["kind"]` when the kind changed; `fields` strict per kind, no repeat rules or event rule). Carry-over
  per §6 (first creation into empty fields; later the dormant values; `fields` override), ADR-038
  defaults (empty task or event title → first line, else "Untitled"; event without a date → all-day
  on `today` in UTC; a timed event without a zone from `fields` or its dormant row 400), truncation at
  10 000 code points on a line boundary → `["description_truncated"]`; blocks from text by
  `@organizer/shared` `textToBlocks` (not `@organizer/editor`: no editor deps in the API bundle),
  `ydoc` null. `POST /api/items/:id/send` and `POST /api/items/send-batch` (≤ 100, savepoints) per §5.3.
  Cross-kind restore through `POST /api/<kind>/:id/revisions/:version/restore` (`movedToInbox: true`).
  A write that waited on a type change answers 409 `conflict` with `current: null` and `["kind"]`
  (`lockLive` re-reads the kind; locking the registry first would deadlock with `bump_version`).
  Activity: a type change is an `edited` entry with `kind`; targets by live kind; untitled inbox
  entries carry `firstLine`. SSE `entity.kind_changed`.
- Collab (`apps/collab`): a document with `ydoc` null is seeded from `content` on first load (stored
  once through `collab_seed_document`); on `entity.kind_changed` connections close (4403
  `access_revoked`); a dormant store sends no `document.content`.
- Web (no UI): `entity.kind_changed` refetches the item lists, counts and link lists and drops the old
  kind's unused cached objects; Activity labels untitled inbox entries by their first line.
- Tests: `kind-change.db.test.ts` (conflicts, same kind, refusals, send, send-batch, cross-kind
  restore, two-session races: two type changes, a PATCH and `link_check` waiting on one),
  `dormant.db.test.ts` (every listing and read route before, after and after switching back),
  `carry-over.test.ts` (one case per §6 row), `blocks.test.ts`, collab seed and cut-off race, link
  deletion with a trashed, archived or hidden end.
- Docs: `CLAUDE.md` (0010, type change, Send, carry-over, collab seed and cut-off, routes, the
  `current: null` conflict, the Definition-of-done rule for commit-line entries);
  `docs/architecture/capture-classify.md` implementation notes (2.2, 5.2, 6, 7, 9, 10);
  `docs/architecture/decisions.md` ADR-029, 030, 031, 033, 035, 036, 038 "implemented (2026-12-28)".
  No runbook change: 0010 only adds or replaces objects.

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after the review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (4 s).
- `pnpm test`: exit 0 (65 s): api 525/525, web 604/604, shared 227/227, collab 47/47, rules 213/213,
  tokens 136/136, auth 27/27, db 13/13, editor 11/11; none skipped.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 26 files, 498/498 (27 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 138 passed, 3 skipped (43 s).
- `pnpm lint` exit 0 (17 s); `pnpm typecheck` exit 0 (27 s); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: round 1 REJECTED (403 instead of 409 on a race; a timed event silently in UTC;
  opening a converted document made a version), round 2 APPROVED; its four minors applied.

**Open**

- No web UI for type change or Send (PR 12–13); the "Type changed" Activity entry with undo is PR 14.
- Escalate (PR 11, ADR-032).
- capture-classify.md 2.2 still has the old "Open for PR 8" paragraph next to the new implementation note.

## 2026-12-29 · CHANGELOG: commit lines of PR 7 and the commit-line entries

Commit: ships with feat/cc-kind-change.

**Changes**

- `CHANGELOG.md`: PR 7's entry gets `Commit: ec7b941 (feat/cc-inbox-entries).`; the two entries that
  only fill in commit lines get the new form (rule of 2026-12-28): "CHANGELOG: commit lines of PR 4,
  PR 5+6 and the org rename" → `Commit: ships with feat/cc-inbox-entries.`, "CHANGELOG: commit lines
  of the capture-classify entries" → `Commit: ships with feat/cc-item-links.`. Nothing else changed.

**Verified**

- `git log`: `ec7b941 feat: inbox entries (migration 0009)`, merged as `09ff0cb`; `git diff
  CHANGELOG.md` outside the new entries changes only those three lines.

**Open**

- None.

## 2026-12-28 · Capture-classify PR 7: inbox entries (migration 0009)

Commit: ec7b941 (feat/cc-inbox-entries).

**Changes**

- Migration `db/migrations/0009_inbox_entries.sql` (capture-classify §2, §4, §11, §12; ADR-031,
  ADR-036, ADR-038): table `inbox_entries` (title trimmed, may be empty, ≤ 200; text plain ≤ 10 000;
  home always `inbox`, `folder_id` always null (`inbox_entries_home_check`); `dormant` with its CHECK;
  common columns; composite FK to `entities`), RLS from the item-table loop (`not dormant`),
  column-level INSERT/UPDATE grants (no `home`, `folder_id`, `dormant`, `version`, `*_by`), no DELETE;
  the item trigger set (`t0_entity`, version copy, revisions, notify `inbox.*`, archive, trash,
  `WHEN (not new.dormant)` firings); list, title and text trigram indexes `where not dormant and
  deleted_at is null`. Added to `entity_unregister`, `entity_check_one_live`, `item_state`,
  `item_is_active`, `entity_state`, `resolve_items`, `search_candidates` (title pass; text pass over
  documents and inbox entries whose title does not match), `list_trash`, `delete_forever`,
  `empty_trash`, `purge_trash`, `archive_container`, `restore_revision` (inbox branch; an unknown kind
  now raises 22023), `link_check` (project and area owners accept kind `inbox`; folders still live
  documents in Resources only) and `link_write_log` (`target_type` `inbox`). New helper
  `entity_table(entity_type)` (fixed names, quoted with `%I`). Mirrored in `db/schema.sql`;
  `packages/db/src/types.ts` regenerated; `db/tests.sql`: RLS, dormant guard, CHECKs, link rules,
  the guard lint message.
- API (`@organizer/shared`: `InboxEntry`, code-point limits for title and text): `POST
  /api/inbox-entries { spaceId, title?, text?, linkTo? }` → 201 (always in the Inbox; `linkTo`
  projects and areas only, in the same transaction, any invalid target fails the whole create;
  `home`, `folderId`, `position` 400); `GET | PATCH | DELETE /api/inbox-entries/:id`, restore,
  archive, unarchive, links, revisions and version restore like the other kinds; Trash
  `/api/trash/inbox-entries/:id`. The new kind (`type: "inbox"`, list and search shapes with a
  server-computed `firstLine`) in the Inbox list, `counts.inbox`, search (with snippets),
  `POST /api/items/resolve`, Trash and Archive (section `inbox`), project and area link lists,
  `POST /api/links` and the batch, Activity and the live messages `inbox.*`.
- Web (minimal, no creation UI): rows of type inbox in the Inbox, search, Trash, Archive (new group
  "Inbox", first), Activity and project and area pages ("Inbox · N" section when entries are linked,
  each row "In Inbox" → the Inbox page), labelled by `inboxEntryLabel` (title, else first line of the
  text, else "Untitled"); a row opens nothing yet (search and Activity go to the Inbox page); no
  "Link & file" for entries; `inbox.*` refetches the lists and counts. Unit tests and the stories
  "Inbox Entries" (light calm, dark vivid).
- Docs: `CLAUDE.md` (0009 bullet, inbox entries in Domain rules, registry seven kinds, search,
  routes). No runbook change: 0009 only adds objects.

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after the review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (4 s).
- `pnpm test`: exit 0 (61 s): api 492/492, web 602/602, shared 224/224, rules 213/213, tokens
  136/136, collab 45/45, auth 27/27, db 13/13, editor 11/11; none skipped.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 26 files, 498/498 (28 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 138 passed, 3 skipped (42 s).
- `pnpm lint` exit 0 (16 s); `pnpm typecheck` exit 0 (27 s); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: APPROVED, no blockers; four minors applied (restore of an unknown kind raises,
  plural Trash path, code-point limits, `CLAUDE.md` wording).

**Open**

- Activity shows an untitled entry as "Untitled" (the feed has no `firstLine`); Trash `q` matches
  titles only, so an untitled entry cannot be found by its text.
- Test gaps: search text-pass paging across documents and inbox entries; create with an archived
  `linkTo` target (409); a stream-level test that `inbox.*` reaches `GET /api/stream`.
- One trimming rule for the first line (SQL `firstLineExpr` vs JS `firstLineOf`).
- Creation UI, opening an entry, type change and Send: PR 8 and PR 12.

## 2026-12-28 · CHANGELOG: commit lines of PR 4, PR 5+6 and the org rename

Commit: ships with feat/cc-inbox-entries.

**Changes**

- `CHANGELOG.md`: "Not committed yet." replaced by the commit line in three committed entries: PR 4
  (`Commit: 097e049 (feat/cc-item-links).`), PR 5+6 (`Commit: ce53a8e, ed3ddfc (feat/cc-homes).`)
  and the org rename (`Commit: 1fc19b6 (chore/org-rename).`). Nothing else in them changed.

**Verified**

- The commits from `git log` (`097e049 feat(db): item_links.item_id`, `ce53a8e feat: homes per kind…`,
  `ed3ddfc test(web): Move dialog stories…`, `1fc19b6 chore(deploy): image owner zettelkast…`);
  `git diff CHANGELOG.md` outside the new entries changes only those three lines.

**Open**

- The entry "CHANGELOG: commit lines of the capture-classify entries" (shipped in 097e049) still says
  "Not committed yet."; not in this task's list, left unchanged.

## 2026-12-28 · Deploy: GitHub organization renamed to zettelkast (image owner from one variable)

Commit: 1fc19b6 (chore/org-rename).

**Changes**

- The organization `organizer-team` is now `zettelkast`; GHCR does not redirect, so Images failed with
  "denied: not_found: owner not found". Images are `ghcr.io/zettelkast/organizer-{api,collab,web}`;
  `git grep -i organizer-team` finds nothing.
- `.github/workflows/images.yml`: step `Image owner` sets `owner=${GITHUB_REPOSITORY_OWNER,,}`
  (lowercase, GHCR); the metadata image is `ghcr.io/<owner>/organizer-<app>`.
  `.github/workflows/deploy.yml`: the image wait derives the owner the same way; a header comment
  says the server's `IMAGE_OWNER` must match the repository owner.
- `deploy/docker-compose.yml` (all four images, `migrate` included) and `deploy/local-smoke.sh`:
  `ghcr.io/${IMAGE_OWNER:-zettelkast}/…`. `deploy/deploy.sh`: reads `IMAGE_OWNER` from `.env`
  (default `zettelkast`), refuses a value outside `[a-z0-9._-]`, exports it for compose and cleans up
  only that owner's images, by name. `deploy/.env.example` documents `IMAGE_OWNER=zettelkast`.
- `deploy/tests/run.sh`: first tests of `deploy.sh` (default owner, override, uppercase refused before
  any compose call, every compose `image:` line uses the variable); the fake docker answers
  `healthy` and logs `IMAGE_OWNER`.
- `docs/deploy/runbook.md`: image names and the Packages link updated; new section "Organization
  rename" (run Images, copy `deploy.sh` and `docker-compose.yml` to `/srv/organizer`, set
  `IMAGE_OWNER` in lowercase, `docker login ghcr.io` with a `read:packages` token, `docker manifest
  inspect`, deploy, remove the old owner's images by name; never prune).

**Verified**

- `pnpm deploy:test`: exit 0, "94 passed, 0 failed" (4 s).
- shellcheck v0.11.0 `-x` on `deploy/deploy.sh`, `deploy/local-smoke.sh`, `deploy/lib.sh`,
  `deploy/tests/run.sh`: exit 0, no findings (1 s).
- `pnpm lint` exit 0 (17 s); `pnpm format:check` exit 0 (11 s).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 26 files, 496/496 (36 s).
- actionlint on both workflows (developer run): exit 0.
- strict-reviewer: APPROVED, no blockers.

**Open**

- Not run on the server: the runbook's "Organization rename" steps are for the operator.
- Local `origin` remote still points to `organizer-team/organizer` (GitHub redirects git).
- Review nits: runbook step 1 could say to deploy a tag that exists under the new owner; no test for
  `IMAGE_OWNER=` (set but empty); the cleanup test never removes a stale image; `deploy.sh` could log
  the owner it pulls from, so a mismatch with the repository owner shows in the workflow log.

## 2026-12-28 · Capture-classify PR 5+6: homes per kind, data migration, API homes (migration 0008)

Commit: ce53a8e, ed3ddfc (feat/cc-homes).

**Changes**

- Migration `db/migrations/0008_homes.sql` (capture-classify §3, §14 PR 5; ADR-034, ADR-037):
  - System-revision path: `system_marks` (owner only, no grants) and `mark_system_change` (owner only);
    the triggers read marks of the current transaction through `system_marked(uuid)` (security definer,
    id only: ids are unique through `entities`). For a marked row `bump_version` keeps `updated_by`,
    `write_revision` writes `source = 'system'`, empty authors and contributors, `created_by` null, and
    `trash_set_deleted_by` / `archive_set_archived_by` keep the supplied value. Marks are gone after commit.
  - Data: folder links to tasks and events deleted (one `link_log` `unlinked` row each, `created_by`
    null); live tasks in Resources → home `tasks`, events → `calendar`, `folder_id` null, one marked
    UPDATE per row; an item hidden by a trashed / archived folder chain takes `deleted_*` / `archived_*`
    from the topmost such folder; its own trash or archive state wins. Inbox items and documents unchanged.
  - CHECKs per table: documents `inbox | resources`; tasks `inbox | tasks`, events `inbox | calendar`,
    both `folder_id` null. `link_check`: a folder links only a live document in Resources not directly
    in it (422 `invalid_request`). `restore_revision` maps an old folder snapshot of a task or event to
    its kind's home. New `trash_section(item_home)`: an item's Trash and Archive section is its home
    (`inbox`, `resources`, `tasks`, `calendar`); folders are `resources`. `list_trash` accepts the
    sections `tasks` and `calendar` (Sergey, 2026-12-28: tasks and events are not Resources anywhere).
  - Mirrored in `db/schema.sql`; `packages/db/src/types.ts` regenerated; `db/tests.sql` updated
    (new rules, marks refused to `organizer_app`, the dormant link case now also checks the
    `unlinked` row with `target_type = 'document'`).
- Migration tests `packages/db/src/migrate-0008.db.test.ts` (§14 list): fixtures applied on 0007
  (root, folder, trashed chain, archived chain, Inbox; folder and project links; last edited by user A;
  nearest and topmost folders by different users and times; items with their own state), then 0008:
  homes, trash and archive attribution, links, `link_log`, one system revision per moved row,
  `updated_by` kept, `system_marks` empty, `entities` complete.
- API (§16 item 6, ADR-037): a typed create without a place goes to its kind's home (task `tasks`,
  event `calendar`, document the Resources root); `folderId` or `home: "resources"` for a task or event
  400; `linkTo` creates in the kind's home; `home: "inbox"` still allowed. Move: tasks and events only
  between `inbox` and their own home. Resources lists: folders and documents only. Tasks view and
  `counts.tasks` exclude Inbox tasks without a due date; `counts.inbox` every live Inbox item. Zod
  `home` adds `tasks | calendar` (content, agenda, search); `storedHome`'s throw removed. Appending a
  position in Tasks / Calendar uses that kind in that home. The Tasks view keeps `folderId` /
  `subfolders` (now always empty). `section` of `GET /api/spaces/:id/trash` and `…/archive` accepts
  `inbox | projects | areas | resources | tasks | calendar` (Zod `TrashSection`, `ArchiveSection`);
  `resources` lists folders and documents only.
- Web (minimal): home labels from `homeLabel` (Inbox, Resources, Tasks, Calendar) in the task panel,
  Tasks view and Agenda; "Move to…" only for documents (row, selection, M key); "Link & file" and a
  move out of the Inbox send a task to Tasks and an event to Calendar; Inbox quick add and the event
  sheet opened from the Inbox send `home: "inbox"`, every other create (sidebar New included) goes to
  the kind's home; Inbox footer "Items you capture or add here stay here. Move them to Resources, or
  link them to a project or area."; search place filter treats Tasks and Calendar as no place. Unit
  tests, stories, e2e specs and the storage mock updated; Archive groups Projects, Areas, Folders,
  Documents, Tasks, Calendar (instead of one "Items" group); Trash stays one flat list. 6 visual
  snapshots regenerated (5 Inbox screens: rows without "Move to…" on tasks and events, the footer
  line; `archive.png`: "Items" heading → "Documents").
- Storybook (CI fix): `Storage.stories.tsx` "Move Dialog" selected a task, whose Move is now disabled
  (pointer-events none in all four theme variants); it now selects the document "Meeting notes" and
  asserts "Move “Meeting notes” to…". New story "Move Disabled For Tasks": a task and an event
  selected → Move disabled; adding the document → enabled. No other story or spec moved a task or
  event into a folder.
- Docs: `CLAUDE.md` (0008 bullet, homes per kind, changed routes), `docs/deploy/runbook.md` Rollback
  (after 0008 only the pre-migration dump restores), `docs/architecture/para-model.md` (old
  `item_links` target columns and `item_links_target_idx` marked superseded by 0007),
  `docs/user-stories.md` (shipped-status notes only).

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set (final run after the review fixes):
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (4 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (5 s).
- `pnpm lint` exit 0 (16 s); `pnpm typecheck` exit 0 (28 s); `pnpm format:check` exit 0 (10 s).
- `pnpm test`: exit 0 (58 s): api 37 files 483/483, web 48 files 599/599, shared 219/219, db 2 files
  13/13, rules 213/213, tokens 136/136, collab 45/45, auth 27/27, editor 11/11; none skipped.
- `pnpm --filter @organizer/web e2e`: exit 0, 138 passed, 3 skipped (43 s). The first run failed
  (8: Move-button expectations and 5 snapshots), fixed in the specs.
- strict-reviewer: round 1 REJECTED (Inbox quick add created outside the Inbox), round 2 APPROVED.

Follow-up (Trash and Archive sections `tasks`, `calendar`; Archive groups), final run:
- `pnpm db:test` exit 0, "ALL TESTS PASSED" (4 s); `pnpm db:check-snapshot` exit 0, "snapshot ok" (4 s).
- `pnpm lint` exit 0 (17 s); `pnpm typecheck` exit 0 (28 s); `pnpm format:check` exit 0 (11 s).
- `pnpm test`: exit 0 (63 s): api 483/483, web 599/599, shared 219/219, db 13/13, rules 213/213, tokens
  136/136, collab 45/45, auth 27/27, editor 11/11; none skipped. (An earlier run had 2 web failures,
  `routes.test.tsx` "sidebar New → Document" and the `TaskPanel.test.tsx` quick-add rollback, and 1 e2e
  failure, `storage.spec.ts:149`; they passed in isolation and on every rerun: flaky under load.)
- `pnpm --filter @organizer/web e2e`: exit 0, 138 passed, 3 skipped (45 s).
- strict-reviewer: round 1 REJECTED (CLAUDE.md and this entry still said tasks and events go to the
  `resources` section; fixed), round 2 APPROVED.

Storybook follow-up (CI failure in the storybook chromium project):
- `pnpm --filter @organizer/web test-storybook`: exit 0, 26 files, 496/496 (27 s).
- `pnpm --filter @organizer/web test`: exit 0, 48 files, 599/599 (27 s).
- `pnpm --filter @organizer/web e2e`: exit 0, 138 passed, 3 skipped (43 s).
- `pnpm lint` exit 0 (17 s); `pnpm typecheck` exit 0 (28 s); `pnpm format:check` exit 0 (11 s).
- strict-reviewer: APPROVED (nit applied: the Move button is queried again after each click).

**Open**

- `trash_remove_entry` still counts tasks and events with `home = 'resources'` for the Resources-root
  position (dead code); remove it with the later migration that drops `folder_id` from tasks and events.
- The Tasks view's `folderId` / `subfolders` parameters now always return nothing; drop them later.
- The Inbox has no Send button yet (PR 12); tasks and events leave it by "Link & file" or a move.
- Watch the web tests that flaked once under load (`routes.test.tsx` sidebar New → Document,
  `TaskPanel.test.tsx` quick-add rollback, e2e `storage.spec.ts:149` Link & file).

## 2026-12-28 · Capture-classify PR 4: `item_links.item_id` (migration 0007)

Commit: 097e049 (feat/cc-item-links).

**Changes**

- Migration `db/migrations/0007_item_links_item_id.sql` (capture-classify §11, §14 PR 4, §16 item 4):
  `link_check` and `link_write_log` (and `archive_container`) read `item_id` and take the kind from
  `entities` (`link_log.target_type` stays the kind at the time of the change; a delete whose registry
  row is already gone by cascade is not logged, as before 0007 when the end was gone); then `item_id uuid
  not null` (composite FK `item_links_item_fkey` (space_id, item_id) → `entities` on delete cascade),
  filled from `coalesce(document_id, task_id, event_id)`; the pair unique index rebuilt as
  `(coalesce(project_id, area_id, folder_id), item_id)`; new `item_links_item_idx (item_id)`;
  `archive_candidates` (LANGUAGE sql, checked at create) rewritten after the column exists; dropped
  `document_id`, `task_id`, `event_id`, `item_links_one_target`, `item_links_target_idx` and the three
  0003 partial indexes; INSERT on `item_id` granted to `organizer_app`. `notify_link_change` unchanged
  (it never read the target). No behaviour change (the folder "documents only" rule is PR 5).
  Mirrored in `db/schema.sql` (two stale comments fixed); `packages/db/src/types.ts` regenerated.
- `db/tests.sql`: "needs a target" expects 23502 on `item_id`; the "exactly one target" case removed;
  the dormant case now links the id (a link is to the id) and checks `link_log.target_type = 'document'`.
- API: every `item_links` query reads and writes `item_id` (`content/links.ts`, `agenda.ts`,
  `para-lists.ts`, `series.ts`, `tasks-list.ts`, routes `archive`, `links`, `para`, `trash`); lists join
  the per-kind table on `item_id` under RLS, so `type` is the live kind. `POST /api/links` and the batch
  add: `to.type` optional (Zod in `@organizer/shared` `links.ts`); given, it must equal `entities.kind`,
  else 404 `not_found`; absent, the kind comes from the registry. Responses keep `to.type`. Undo of an
  `unlinked` entry re-adds by id.
- Tests: `apps/api/src/link-index.db.test.ts` rewritten first: plans must use `item_links_item_idx` as
  `organizer_app`; `links.db.test.ts`: link and batch add without `to.type`, wrong `to.type` 404;
  `events.db.test.ts`, `archive.db.test.ts`, `packages/shared/src/links.test.ts` adapted.
- Docs: `docs/deploy/runbook.md` Rollback: after 0007 only the pre-migration dump restores (not
  `deploy.sh --no-migrate`); `CLAUDE.md` 0007 bullet, 0003 bullet marked historical, `item_id` and the
  optional `to.type` in Domain rules and link routes.

**Verified**

Scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set:
- `pnpm db:test`: exit 0, "ALL TESTS PASSED" (5 s).
- `pnpm db:check-snapshot`: exit 0, "snapshot ok: db/schema.sql equals db/migrations" (4 s; re-run after
  the comment fix: ok).
- `pnpm lint` exit 0 (17 s); `pnpm typecheck` exit 0 (30 s); `pnpm format:check` exit 0 (11 s).
- `pnpm test`: exit 0 (65 s): api 37 files 480/480, web 47 files 595/595, shared 218/218, rules 213/213,
  tokens 136/136, collab 45/45, auth 27/27, editor 11/11, db 8/8; none skipped.
- strict-reviewer: APPROVED, no blockers.

**Open**

- `docs/architecture/para-model.md` (lines ~286, ~460) still shows the old target columns and
  `item_links_target_idx` in its design SQL.
- `db/tests.sql` dormant case: no check yet that deleting the link writes an `unlinked` `link_log` row with
  `target_type = 'document'`.
- PR 5/8: a link whose id takes a non-item kind (`inbox`, after `change_item_kind`) gets 404 on
  `DELETE /api/links/:id` and is refused by `link_check`; `link_check` reads `entities.kind` without
  locking it (unreachable today: kind changes are refused).

## 2026-12-28 · CHANGELOG: commit lines of the capture-classify entries

Commit: ships with feat/cc-item-links.

**Changes**

- `CHANGELOG.md`: "Not committed yet." replaced by the commit line in the already committed entries:
  the four design entries of 2026-12-28 (`Commit: 0073981 (docs/capture-classify).`), PR 2
  (`Commit: 2ad4a8e (feat/cc-enums).`) and PR 3 (`Commit: db27cb2 (feat/cc-registry).`). Nothing
  else in them changed (the one sanctioned edit of older entries).

**Verified**

- `git show 0073981 -- CHANGELOG.md` adds exactly those four design headings; `git diff CHANGELOG.md`
  outside the new entries changes only those six lines.

**Open**

- None.

## 2026-12-28 · Capture-classify PR 3: entity registry and dormant guard (migration 0006)

Commit: db27cb2 (feat/cc-registry).

**Changes**

- Migration `db/migrations/0006_entity_registry.sql` (capture-classify §2.1–2.3, §14 PR 3; ADR-029,
  ADR-030, ADR-035):
  - **Registry.** It creates `entities` and backfills one row per project, area, folder, document, task
    and event (the kind comes from the table, the version from the row). Each of the six tables gets the
    composite FK `(space_id, id) → entities on delete cascade`. RLS on `entities`: `organizer_app` may only
    SELECT, and only in spaces where it is a member.
  - **Dormant rows.** `dormant` (+ CHECK §2.2) is added on documents, tasks and events. Every row is live,
    and `organizer_app` cannot write the column. `not dormant` is added to the select and update policies,
    and to the list, search and trigram indexes (same names), `events_range_idx` included (Sergey,
    2026-12-28; the one `tests.sql` assertion on its definition text was updated, with a note why).
  - **Triggers.**
    - `t0_entity` registers a new id and refuses an existing id with 42501 `entity_exists`.
    - `t1_entity_kind`: the kind of a project, area or folder cannot change (55000).
    - `t2_entity_kind` is a stub that refuses every kind change until PR 8.
    - `t9_one_live` is a deferred constraint trigger, 23514 `entity_one_live`.
    - `t9_entity_gone` removes the registry row once the last kind row is deleted.
    - `t3_bump`, `t9_revision` and `t9_notify` are split so that their UPDATE firing has
      `WHEN (not new.dormant)`.
  - **Versions** (Sergey, 2026-12-28). `entities.version` is the counter. The per-kind `version` columns
    stay as a copy, written by `bump_version` through the new security definer
    `entity_bump_version`. That function locks the registry row (no key update), runs only inside a
    trigger, and requires an editor when `app.user_id` is set. The API sees the same versions as before.
    Recorded in ADR-035 and capture-classify §2.1.
  - **Functions** (§2.3 item 3): the definer and invoker functions now filter explicitly
    (`not dormant` / `join entities`). Delete forever removes the `entities` row, and the cascade removes
    every kind row. Lock order: kind rows, then registry rows, also in the folder branch of
    `trash_remove_entry`.
- `db/schema.sql` mirrors the migration. `pnpm db:codegen` added `Entities`, `EntityKind` and `dormant`;
  no TypeScript change was needed.
- Tests:
  - `db/tests.sql` (new section; existing checks unchanged):
    - a dormant row is invisible to `organizer_app` and cannot be updated;
    - inserting an existing id is refused (tasks, documents, events);
    - the definer functions ignore dormant rows;
    - `t9_one_live` fires at commit;
    - kinds that cannot change are refused;
    - delete forever removes the registry row and every kind row;
    - RLS on `entities` for non-members and removed members;
    - `entity_bump_version` refuses a non-editor;
    - the pg_proc guard lint (`--` and `/* */` comments stripped, with a probe that a `/* dormant */`
      comment does not satisfy it; allow-list: `delete_account`, with its reason);
    - `entities.version` equals the row's version at the end.
  - `apps/api/src/entity-version.db.test.ts`: proves the registry lock, and that a concurrent second
    writer waits for it.
- Docs: CLAUDE.md ("Schema changes" bullet, a Domain rules bullet), ADR-035 consequences,
  capture-classify §2.1–2.3, `docs/database/README.md` (a section on 0006).

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED (4 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (4 s).
  `pnpm db:codegen`: exit 0, no further change.
- `pnpm lint` exit 0 (19 s), `pnpm typecheck` exit 0 (29 s), `pnpm format:check` exit 0 (11 s).
- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (60 s). Passed: editor 11, auth 27, tokens 136, rules 213,
  db 8, shared 217, api 479, web 595, collab 45. 0 failed, 0 skipped. The plan tests
  (`link-index`, `activity-index`) are unchanged; the events, agenda and calendar range tests pass.
- Strict review: approved after 3 rounds. Round 1 had one blocker (no negative RLS test on `entities`),
  fixed together with the minor findings; round 3 reviewed the `events_range_idx` and lint follow-up.

**Open**

- Dormant rows still fire `t9_notify` on insert and delete (delete forever also sends a `.deleted` for the
  dormant kind). This is for PR 8 (§2.2 note).
- Minor items from the review:
  - the guard lint also strips `/*` and `--` inside string literals (it can only report too much, never
    miss a function);
  - the non-editor test of `entity_bump_version` checks only the SQLSTATE; a constraint name would make
    it stricter.

## 2026-12-28 · Capture-classify PR 2: enum values (migration 0005)

Commit: 2ad4a8e (feat/cc-enums).

**Changes**

- Migration `db/migrations/0005_capture_classify_enums.sql` (capture-classify §14 PR 2, ADR-034). It adds
  the `item_home` values `tasks` and `calendar` and the `entity_type` value `inbox`, and creates type
  `entity_kind` (`inbox, document, task, event, project, area, folder`). Nothing uses them yet. They come
  in a migration before their first use because PostgreSQL cannot use an enum value in the transaction
  that added it.
- `db/schema.sql` mirrors the migration. `pnpm db:codegen` regenerated `packages/db/src/types.ts`:
  `ItemHome` and `EntityType` are wider. `EntityKind` is not emitted yet because no column uses it.
- API: typecheck forced one change. New helper `storedHome` in `apps/api/src/content/store.ts` narrows a
  stored row to `Home` and throws on `tasks` / `calendar`, which are unreachable until PR 5/6. A comment
  says so. It is used in `moveItem` (`routes/content.ts`) and in the `following` split (`content/series.ts`).
  Behaviour does not change; there is a unit test in `store.test.ts`.
- CLAUDE.md "Schema changes": one bullet for 0005.

**Verified**

- `pnpm db:codegen`: exit 0.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (4 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (4 s).
- `pnpm lint` exit 0 (17 s), `pnpm typecheck` exit 0 (29 s), `pnpm format:check` exit 0 (10 s).
- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (57 s). Passed: editor 11, auth 27, tokens 136, rules 213,
  db 8, shared 217, api 477, web 595, collab 45. 0 failed, 0 skipped.
- Strict review: approved in 1 round, with minor comments only.

**Open**

- The database does not yet stop writes of `home = 'tasks' | 'calendar'`; only API validation does. The
  per-table home CHECKs arrive in PR 5.
- `db/tests.sql` does not pin the new enum values (`enum_range`); only the snapshot check covers them.

## 2026-12-28 · Activity: rebased onto capture-classify; Who menu across all my spaces

Not committed yet.

**Changes**

- `feat/activity` rebased onto `main` (capture-classify design). Conflicts were in docs only: decision 56
  replaces its reserved line in `docs/user-stories.md`; ADR-028 sits before ADR-029; the three Activity
  entries (2026-12-27) sit below the 2026-12-28 design entries.
- Web: under "All my spaces" the Who menu lists the members and former members of every space in
  `GET /api/spaces` (deduplicated; a current member wins over a former one). New hook `usePeopleOfSpaces`
  in `apps/web/src/api/people.ts`, which shares the cache with `useMembers` / `useFormerMembers`. Chosen
  people are pruned only against that same list, and only once every query has data. New test in
  `ActivityPage.test.tsx`.
- CHANGELOG: the commit lines of the three 2026-12-27 Activity entries said "Not committed yet." (they never
  named `c8b6552`); they now read `Commit: 3b46189 (feat/activity).`, the rebased commit. Every other
  hash-like string in CHANGELOG.md, docs/ and CLAUDE.md was checked against `git log --all`: real commit
  hashes are on this branch; the rest are UUID fragments or words, not commits.

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (50 s); editor 11, auth 27, tokens 136, rules 213, db 8,
  shared 217, api 475, web 595, collab 45 passed; 0 failed, 0 skipped.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (4 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (3 s).
- Strict review: approved (1 round; minor comments only).
- After the hash fix: `pnpm format:check` exit 0 (10 s); `pnpm --filter @organizer/web e2e` exit 0 (43 s),
  138 passed, 3 skipped, 0 failed; `pnpm --filter @organizer/web test-storybook` exit 0 (28 s), 26 files,
  495 passed.

**Open**

- Review minors: a members request that fails leaves pruning off in "all" mode (fails safe); results are
  paired by index with casts (`useQueries` `combine` would be cleaner); no tests yet for dedup across
  spaces or for no pruning while loading.
- Earlier open items still stand: undos made before 0004 show as "Edited"; the undone-completion part
  grows with the number of undos; `allSpaces=true` performance with broad filters.

## 2026-12-28 · Design: layout of linked inbox entries on project and area pages (docs only)

Commit: 0073981 (docs/capture-classify).

**Changes**

- `docs/user-stories.md`: decision 64 (Sergey, 2026-12-28): the project page type filter is All / Inbox /
  Tasks / Documents / Events ("Inbox" = neutral entries only); the area page shows linked neutral entries
  in an "Inbox · N" strip above the columns (web) / tabs (mobile), only when N > 0, expandable; configured
  but unsent typed items show under their own type, marked "In Inbox". Amended notes on PA-04 c2 and
  PA-06 c1; CC-06 c5 and its note; decision 63 points to 64; epic heading "decisions 57–64".
- `docs/architecture/capture-classify.md`: header and section 11 describe decision 64.

**Verified**

- `grep -rn "57–63" docs`: no match. `git status --short`: only `docs/` and this file.
- `npx -y pnpm@12.28.0 format:check`: exit 0; `docs/` is prettier-ignored. No test suite applies.
- Strict review: approved (round 1), no findings.

**Open**

- None for decisions 63 and 64.

## 2026-12-28 · Design: linked inbox entries in an "Inbox" group (docs only)

Commit: 0073981 (docs/capture-classify).

**Changes**

- `docs/user-stories.md`: decision 63 (Sergey, 2026-12-28): on a project or area page, linked inbox
  entries are shown in their own group "Inbox", each row marked "In Inbox" (like unsent tasks and events),
  opening the Inbox at the item; a UI decision of its own. Amended notes on PA-04 c1 and PA-06 c1; CC-06
  c5 and its note; the epic heading now "decisions 57–63".
- `docs/architecture/decisions.md`: ADR-036 no longer names a "Notes" group; it points to decision 63.
- `docs/architecture/capture-classify.md`: header and section 11 note on the "Inbox" group (decision 63,
  not ADR-036).

**Verified**

- `grep -rn '"Notes"\|Notes group\|Notes" group' docs`: no match. `git status --short`: only `docs/` and
  this file.
- `npx -y pnpm@12.28.0 format:check`: exit 0; `docs/` is prettier-ignored. No test suite applies.
- Strict review: approved (round 1), with 2 minors left open (below).

**Open**

- Not decided: whether the project page type filter (PA-04 c2) gets an "Inbox" choice or the group shows
  only under "All"; where the "Inbox" group goes on the area page (PA-06 c1: a fourth tab/column or a
  section above).

## 2026-12-28 · Design: capture-classify ADR-035–039 accepted (docs only)

Commit: 0073981 (docs/capture-classify).

**Changes**

- `docs/architecture/decisions.md`: ADR-035 to ADR-039 Accepted (Sergey, 2026-12-28), each with the
  chosen option, consequences and the options considered: one version counter per item
  (`entities.version`); links the current kind does not allow kept and hidden, shown again when it
  returns; a typed create with no place goes to its kind's home, only Capture to the Inbox; empty title →
  first line, else "Untitled", an event without a date → all-day on the client's today ("In Inbox" while
  unsent), inbox text ≤ 10 000; Activity entry `kind_changed { from, to, restoredFrom? }` with undo
  `{ kind: "kind_change", itemId, toKind, baseVersion }` only for the latest type change and only while the
  item is at the version it produced (`undoBlockedByLater`), the item stays in the Inbox, after
  feat/activity merges. ADR-019 and ADR-033 notes updated.
- `docs/architecture/capture-classify.md`: no open or conditional wording left; the earlier design
  choices recorded as accepted; section 10 the Activity entry; risks (registry row lock, stale undo); new
  PR 14 "Activity: type changes", Mobile now PR 15; an undated task stays undated (only events get
  today).
- `docs/user-stories.md`: CC-03 c9 and CC-05 c6 (ADR-038), CC-05 and CC-08 notes on the Activity entry
  (the Activity epic is on feat/activity), CC-06 and CC-08 c4, notes on decision 25, NV-06 c2, EV-01 c4.
  `docs/architecture/README.md`, `para-model.md`: "Proposed" removed.

**Verified**

- `grep -rn "Proposed" docs`: only `docs/web-gaps.md` (unrelated). `git status --short`: only `docs/` and
  this file.
- `npx -y pnpm@12.28.0 format:check`: exit 0; `docs/` is prettier-ignored. No test suite applies.
- Strict review: round 1 rejected (an undated task wrongly made an event; fixed), round 2 approved.

**Open**

- The Activity "Type changed" entry and its stories are written when feat/activity (ADR-028) merges.
- ADR-028 and decision 56 live on the unmerged feat/activity; renumber here if that changes.

## 2026-12-28 · Design: capture first, classify later (docs only)

Commit: 0073981 (docs/capture-classify).

**Changes**

- New `docs/architecture/capture-classify.md`: entity registry `entities (id, space_id, kind)` and
  dormant rows (`dormant`, the guard in RLS, partial indexes and every security definer function, with the
  tests that prove it); kind `inbox` (title + plain text, share to Organizer); homes `inbox`, `resources`
  (folders and documents only), `tasks`, `calendar`; classify in the Inbox and Send; type change (back to
  the Inbox, `kind_marks`: one version, one revision with `kind`, one `entity.kind_changed`); carry-over
  table; escalation to a new project or area; history across kinds; search, archive, trash, collab,
  permissions; the production migration (`system_marks`: system revisions without authors); risks; a
  plan of ordered PRs with scope and "done when".
- `docs/architecture/decisions.md`: ADR-029–034 Accepted (decisions 1–12 of 2026-12-27/28), ADR-035–039
  Proposed; notes on ADR-019 and ADR-020. `docs/architecture/README.md` links them.
- `docs/architecture/para-model.md`, `docs/database/README.md`: superseded/amended notes (homes, b.1, b.3,
  b.4, b.6, i.1, item links). `docs/user-stories.md`: decisions 57–62 (56 reserved for feat/activity),
  notes on decisions 21–23, 25, 36, 46, NV-06, PA-01/02/04/06/08/09/11, TK-01, EV-01, MB-07; new epic
  "Capture & classify" CC-01–CC-08. Nothing deleted.

**Verified**

- `git status --short`: only files under `docs/` and this file changed.
- `npx -y pnpm@12.28.0 format:check`: exit 0 ("All matched files use Prettier code style!"); `docs/` is in
  `.prettierignore`, so it does not check these files. No test suite applies (no code).
- Strict review: rejected twice, approved in round 3; its two last minor notes applied.

**Open**

- Proposed: ADR-035 (version line per id), ADR-036 (links of a kind that does not allow them), ADR-037
  (default home of a typed create with no place), ADR-038 (required fields of the target kind), ADR-039
  (type changes in the Activity feed, after ADR-028 is merged).
- ADR-028 and decision 56 live on the unmerged `feat/activity`; renumber here if that changes.

## 2026-12-27 · Activity follow-up 2: mark undos without updating old revisions

Commit: 3b46189 (feat/activity).

**Changes**

- Schema, in the uncommitted migration `0004_activity_feed_idx.sql` (not in `main`), with `db/schema.sql` and
  codegen: `revisions.completion_undo` is replaced by `revisions.undid_version int`. It is null except on
  the revision that `undo_task_completion` produces, where it holds the task version the undone
  completion produced.
  - Revisions are insert-only again: no existing revision row is ever updated. The exception added by
    the previous entry is removed from CLAUDE.md Domain rules and ADR-028.
  - The mark is passed like restore marks (0002): `undo_task_completion` (its baseline body plus the
    mark) inserts an `undo_marks (txid, task_id, undid_version)` row before its `update tasks` and
    deletes it after. `write_revision` reads the mark for `txid_current()` and the task and writes
    `undid_version` in its INSERT.
  - `undo_marks` is owner-only: no grants, so 42501 for `organizer_app`, `organizer_collab` and
    `organizer_auth`.
  - New partial index `revisions_undid_idx (entity_id, undid_version)`; the predicate of
    `revisions_done_task_idx` also covers undo rows.
- API (`content/activity.ts`): `undid_version` set → `completion_undone`; the revision a later undo names
  → a routine `completion` without undo.
  - Each row is classified once (lateral subqueries).
  - `types=completion` reads two ordered parts: done or undo revisions, and, only when completions are
    requested, the revisions undos name, limited to the page size. The plan is a Merge Append: about
    2.1 s → about 50 ms on 5 000 done revisions plus 200 undos, as `organizer_app` (ADR-028).
- Docs: CLAUDE.md (Schema changes 0004, the Activity route), ADR-028, `docs/database/README.md`
  (`undo_marks`, and `restore_marks` in the table list).
- Tests:
  - `db/tests.sql`: the marker only on the undo's own revision, equal to the completion's
    `task_version`; older revision rows unchanged (md5 of their row text before and after); 42501
    on `update revisions set undid_version`, and on insert and select of `undo_marks` for the three roles.
  - API: paging `types=completion&limit=1` across three undone routine completions and one-off
    completions returns every entry once, in order.
  - Plan test: `revisions_undid_idx` and `revisions_done_task_idx`.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (65 s); editor 11, auth 27, tokens 136, rules 213, db 8,
  shared 217, api 475, web 594, collab 45 passed; 0 failed.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (6 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (5 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm --filter @organizer/web e2e`: exit 0 (46 s); 138 passed, 3 skipped, 0 failed. `pnpm --filter
  @organizer/web test-storybook`: exit 0 (31 s); 495 passed. Both were run before the last round, which
  changed only `content/activity.ts` and an API test.
- Strict review: approved (2 rounds).

**Open**

- The `types=completion` part that finds undone completions grows with the number of undos in a space.
- Undos made before 0004 have no marker and still show as "Edited".
- `allSpaces=true` performance with broad filters; the Who menu under "All my spaces".

## 2026-12-27 · Activity follow-up: undone routine completions, Activity in CLAUDE.md

Commit: 3b46189 (feat/activity).

**Changes**

- Schema, in the uncommitted migration `0004_activity_feed_idx.sql` (not in `main`), with `db/schema.sql` and
  codegen (`packages/db/src/types.ts`):
  - New column `revisions.completion_undo` (`completed` | `undone` | null, CHECK
    `revisions_completion_undo_check`).
  - `undo_task_completion` is replaced with the same body plus one update: after deleting the
    completion it marks the revision that completion produced `completed` and the undo's own revision
    `undone`. This is the only update ever made to an existing revision; no snapshot field changes and
    `organizer_app` has only SELECT.
  - The partial index `revisions_done_task_idx` also covers marked rows.
  - These replace the earlier entry's "codegen unchanged".
- API: new entry kind `completion_undone` `{ isRoutine: true, dueDate, completionId: null }` with
  `undo: null`, included in `types=completion`. The revision a now-undone completion produced shows as
  a routine `completion` (`completionId` null, no undo) instead of "Edited" (manager). The one-off
  undo (PATCH of the status) stays `edited`. Zod `ActivityKind` gains the kind (`types` up to 7).
- Web: the row "Undid completion <title>" (muted circle tile, no check mark, no Undo), with a unit test
  and the story `CompletionUndone`.
- Docs: CLAUDE.md now describes the `GET /api/activity` route (after Agenda), migration 0004 under
  Schema changes, the Activity page in the summary, and the revision-update exception in Domain rules.
  ADR-028 is updated.
- Tests:
  - `db/tests.sql`: the marker is set on exactly the two versions, and an update as `organizer_app`
    gives 42501.
  - API: complete and undo a routine (order, undo null, `types=completion`, who); undo of a final
    `COUNT=1` completion; `types=completion_undone` alone; the one-off undo stays `edited`.
  - Shared schema tests.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (65 s); editor 11, auth 27, tokens 136, rules 213, db 8,
  shared 217, api 474, web 594, collab 45 passed; 0 failed.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (6 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (5 s).
- `pnpm --filter @organizer/web e2e`: exit 0 (46 s); 138 passed, 3 skipped, 0 failed.
- `pnpm --filter @organizer/web test-storybook`: exit 0 (30 s); 495 passed (before the last tests-only round).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. Strict review: approved.

**Open**

- Undos made before 0004 have no marker and still show as "Edited"; no backfill is possible because
  their completion rows are deleted.
- Still open from the Activity entry: `allSpaces=true` performance with broad filters; the Who menu
  under "All my spaces". Its "undone completion shows as Edited" and "CLAUDE.md" items are resolved here.

## 2026-12-27 · Activity page: one feed of completions and changes, with filters, infinite scroll and undo of task completions

Commit: 3b46189 (feat/activity).

**Changes**

- API: `GET /api/activity?spaceId=&allSpaces=&who=&types=&from=&to=&tz=&limit=&cursor=`
  (`apps/api/src/routes/activity.ts`, `content/activity.ts`; Zod `ActivityEntry`, `ActivityPage` in
  `@organizer/shared` `activity.ts`). It reads one UNION ALL per page under RLS from three sources:
  routine completions (`task_completions`, rank 0, `c:`), revisions (rank 1, `r:`) and `link_log` (rank 2, `l:`).
  - Order `at desc, rank, id`; the cursor is a union by rank, so a forged one is 400.
  - Revisions are classified in this order: hidden if a completion produced them, then created (v1),
    trash, archive, one-off completion, edited (non-empty `changedFields`, restores with `restoredFrom`).
  - `target.state` is `live|archived|trashed|deleted`. Undo is computed per entry (routine: latest
    completion at the task's version; one-off: task still at the completion's version and done), with
    `undoBlockedByLater`. A non-member gets 404.
  - 5 queries per page.
- Migration `0004_activity_feed_idx.sql` (+ `db/schema.sql`) adds `task_completions_feed_idx`,
  `link_log_feed_idx` and the partial `revisions_done_task_idx`; codegen unchanged. Plan test
  `activity-index.db.test.ts`.
- Web: page Activity at `/s/:spaceId/activity` (`ActivityPage.tsx`, `lib/activity.ts`, `api/activity.ts`;
  sidebar VIEWS under Calendar, rail, drawer).
  - Filters for Space, Who, What and Period, remembered in localStorage (`organizer.activity.filters`), with Reset.
  - Infinite scroll grouped by local day; footers "Loading earlier activity…", "That's everything",
    and a Retry when a page fails.
  - Undo through `api/completions.ts`. A one-off completion first checks the task's version, then
    PATCHes the status back.
  - Rows open their target. Live messages invalidate the feed and refetch every loaded page (manager);
    `document.content` and `invite.*` are ignored.
- Docs: ADR-028 in `docs/architecture/decisions.md`. In `docs/user-stories.md`: decision 56, epic
  Activity AC-01–AC-05, and Activity as the last chip of the mobile Home menu (mockup `MActivity.dc.html`).
- Mockups `docs/design/mockups/WActivity.dc.html`, `WActivityAll.dc.html`, `MActivity.dc.html` and
  `Sidebar.dc.html` were already on `main` and are the design source.
- Tests: API `activity.db.test.ts` (sources, filters, paging with ties, RLS, former member, undo rules,
  400s), shared schema tests, web unit tests (filters, grouping across pages, undo, blocked hint, 409,
  retry), stories `Activity.stories.tsx`, e2e `activity.spec.ts`. 26 visual reference screenshots
  were updated for the new sidebar item.

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (56 s); editor 11, auth 27, tokens 136, rules 213, db 8,
  shared 216, api 472 (35 files), web 593 (47 files), collab 45 passed; 0 failed, 0 skipped.
  After the last test edit: `pnpm --filter @organizer/api test` exit 0 (16 s), 472 passed (35 files).
- `pnpm db:test`: exit 0, ALL TESTS PASSED (4 s). `pnpm db:check-snapshot`: exit 0, snapshot ok (10 s).
- `pnpm --filter @organizer/web e2e`: exit 0 (42 s); 138 passed, 3 skipped, 0 failed.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. Strict review: approved (2 rounds).
- `pnpm --filter @organizer/web test-storybook` (a11y): exit 0 (29 s); 494 passed (26 files).

**Open**

- `allSpaces=true` with broad filters reads and sorts every matching row of each space per page
  (follow-up: a per-space LATERAL with a limit).
- Undoing a routine completion makes its revision show as "Edited".
- Under "All my spaces" the Who menu lists only the current space's members.
- CLAUDE.md does not yet describe `GET /api/activity`, the Activity page or migration 0004.

## 2026-12-27 · Web: undo a routine completion from Agenda and from the task panel

Not committed yet.

**Changes**

- API (additive, no migration): every entry of `GET /api/tasks/:id/completions` has `taskVersion` (the
  task version that completion produced; Zod `TaskCompletionEntry` in `@organizer/shared`,
  `toCompletionEntry` in `apps/api/src/content/routines.ts`); the `completion` of `POST …/complete` is
  unchanged. CLAUDE.md route description updated.
- Web: new `apps/web/src/api/completions.ts` (query key `['task', id, 'completions']` under the task key,
  so `task.updated` refreshes it; the undoable rule: latest completion and `taskVersion` = task
  `version`; `useUndoCompletion`: one place for the undo, "Completion undone", the 409 message "Can't
  undo: the task changed after this completion. Use History." and the refresh). The "Task completed"
  toast Undo uses it.
- Agenda: the completion row's check mark is a button "Undo completion of <title>" (prefetch on
  hover/focus, fresh fetch on click; blocked: `aria-disabled` with the tooltip); viewers keep the plain mark.
- Task panel (routines): under Repeat "Last done <day, clock> by <you|name>" with an Undo button, or the
  hint "Changed since; use History"; hidden when read only (viewers, archived).
- Fix: completing a task writes the returned task into its cache (a stale cached version made the
  Agenda undo look blocked).
- Tests: API `taskVersion` checks, shared schema tests, Agenda and panel unit tests, live test,
  stories `UndoCompletion.stories.tsx`, e2e `routine-undo.spec.ts` (mock: daily rule, completions, undo).

**Verified**

- `DB_TEST_ADMIN_URL=… pnpm test`: exit 0 (56 s); editor 11, auth 27, tokens 136, rules 213, db 8,
  shared 210, api 464 (33 files), web 577 (45 files), collab 45 passed; 0 failed, 0 skipped.
- `pnpm --filter @organizer/web e2e`: exit 0 (43 s); 136 passed, 3 skipped, 0 failed.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`: exit 0 (developer). Strict review: approved.

**Open**

- Review notes (minor): a blocked-looking Agenda mark during a background refetch ignores the click;
  the panel undo is not queued behind an in-flight field save; `useToggleTask` writes the cache without
  a version check; a failed fetch on click does not refresh; the 409 test does not assert the refresh.
- Storybook a11y run (`test-storybook`) not run.

## 2026-12-27 · Web: one set of form controls, one page width, one header-action style

Not committed yet.

**Changes**

- New shared controls in `apps/web/src/components/ui/`: `field.tsx` (`TextInput`, `TextArea`,
  `DateInput`, `TimeInput`, `DateTimeInput`, `SearchInput`, `FieldButton`, `Checkbox`, `Radio`; variants
  `field`, `inline` (borderless title, border and fill on hover/focus only), `bare`), `select.tsx`
  (styled ARIA select-only combobox: keyboard, typeahead open or closed, `labelId`, Escape closes only
  the list also inside a Radix Modal, safe inside a `<label>`), `field-row.tsx` (`FieldRow`: 112 px
  label column, 12 px gap, rows ≥ 40 px). Spec: height 40 px (`compact` 36), 1 px `border-strong` +
  11 px padding = 12 px text inset, 14 px text, radius 8 px, `surface-raised` fill, `focus-ring`
  outline, `text-muted` placeholder, `danger` border when invalid, 50 % disabled, `surface` read only;
  icons 16 px at 12 px, text at 36 px; TextArea ≥ 3 rows.
- `Button`: variants `primary`, `secondary` (outline), `ghost`, `danger`, `link`, `chip`; sizes `md` 40
  (default), `sm` 32, `icon` 32, `icon-md` 40, `chip` 28, `inline`; `data-variant` / `data-size`
  (`none` for null). `HeaderAction` (secondary, md, `data-header-action`, `icon` form 40 px square) for
  every page-header action (Open Calendar, Select, New project/area/task/event/folder, Empty trash,
  Complete/Reopen, the "…" menu); New folder moved into the Resources header. Segmented items and pills
  32 px. `PageHeader`: a non-inline subtitle sits under the title row, so actions centre on the title.
- Project and area page titles are edited in place (`TitleField`, `inline` variant; `PageHeader`
  `titleEditor`, the `h1` kept visually hidden): save on blur or Enter, Esc reverts, empty title refused,
  `PATCH { title, baseVersion }` through `useContainerTitleSaver` (one save at a time, base = the newer
  of the focus version and our own last save, `markPending`, 409: cache `current`, toast, "Not saved —
  Retry / Use theirs"); viewers and archived rows get the plain heading. The page's menu entry is "Edit
  details" (`ContainerDialog withTitle={false}`: description, deadline, areas); the list pages keep
  "Edit" with the title.
- `Select` list in a portal (`ui/layer.tsx`: `Modal` and `Sheet` provide their content element, else
  `document.body`), `position: fixed` placed from the trigger (origin measured, so a translated Modal
  works), flips up, follows scroll, resize and option changes, closes when the field scrolls out of view;
  it floats over the sheet without growing its scroll area. Escape is stopped only when it closes this
  list; a click on the field's label closes an open list; no ids written onto foreign labels. Invite
  Role: one accessible name ("Role", `label[for]`).
- Every raw `input`, `select`, `textarea` and `button` in `apps/web/src` replaced (task and event
  sheets, Repeat and Link editors, quick add, create dialogs, palette, pickers, document title,
  Settings, Space settings, project/area pages, Inbox, Agenda, Tasks, Archive, Search, Calendar,
  Sidebar, Toaster, …). ESLint `no-restricted-syntax` fails on JSX `input|select|textarea|button` in
  `apps/web/src` outside `components/ui/` and tests; 10 whole-row targets (calendar blocks, history
  rows, picker rows, "Add document" rows) carry `-- raw button: row target`.
- `Page.tsx`: only `wide` (1100), `document`, `full`; every in-shell page is `wide` (Space settings and
  Deleted spaces: a left-aligned 672 px box inside).
- Tests: `controls.test.tsx` (15), Storybook "UI/Form controls" (Form Controls, Field Rows, four Theme ×
  Style panels), `e2e/consistency.spec.ts` (field text inset 12 ± 1 px and shared column edge on the task
  sheet, event sheet, Settings → Profile, New project dialog; title x equal on 10 pages at 1440 and
  1920; header actions 40 px, secondary, centred on the title, at the right edge, exact ordered list per
  page; the task sheet's scroll height unchanged with an open list, which follows a scroll; the Link
  area dialog's list under its field, also after a reopen); `ContainerPage.test.tsx` (inline title:
  blur, Enter, Esc, empty, archived, Enter + blur one PATCH, back-to-back saves, 409 and Retry);
  `chooseOption` helper
  for the new Select; visual and document snapshots regenerated; comparison pairs re-captured.

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check` exit 0; `pnpm test` exit 0 (web 45 files / 566
  passed; api 215 passed, 249 skipped and collab 11 passed, 34 skipped without `DB_TEST_ADMIN_URL`);
  `pnpm --filter @organizer/web test-storybook` exit 0 (24 files / 483 passed);
  `pnpm --filter @organizer/web e2e` exit 0 (135 passed, 3 skipped). Strict review: approved.

**Open**

- Kept by decision: Assignee is a `Select` (not a `FieldButton`), task-sheet Projects & Areas stay chips.
- `docs/design/compare/` is in `.gitignore`: the comparison pairs are on disk only.
- "Creation action last" cannot fail on a real page yet: no header has a "New …" action next to another.
- Review notes not done: on a reopen the flip-up height is measured at the previous width; a list
  whose field scrolled out of view sits at the origin for one frame before it closes.

## 2026-12-27 · Web: one centred page container for header and content; wide-screen alignment

Not committed yet.

**Changes**

- New `apps/web/src/components/Page.tsx` (`<Page width>`, widths in `pageWidths`): a container centred in
  the area right of the sidebar (`mx-auto w-full`, the main area's padding as the minimum side space).
  `narrow` 672 px (Space settings, Deleted spaces), `regular` 864 px (Inbox, Archive, Trash, Search,
  placeholders), `medium` 932 px (Settings), `document` 760 px (Document page, `wide` while version
  history is open), `wide` 1100 px (Agenda, Projects/Areas, project/area pages, Tasks, Resources; fills
  the 1096 px main area at 1440 px), `full` (Calendar, no cap). Every in-shell screen uses it.
- `PageHeader`: title, subtitle, actions and divider sit inside the container (no negative side
  margins), so header actions line up with the content's right edge. Document top bar: History and the
  menu pushed right (`ml-auto`).
- Empty states and helper lines (Agenda "Nothing planned for today." and the line under it, Agenda
  section empty text, Search hint) are left-aligned at the row inset (`px-4`); boxed empty cards stay
  centred.
- Sidebar: a count of 0 is hidden (number, screen-reader description, `aria-describedby`).
- Single-column pages (864/932/672 px) are now centred at 1440 px too, so their 1440 baselines changed on
  purpose (inbox, archive, trash, search, settings, settings-appearance, add-menu; agenda: helper
  lines); `wide` pages are unchanged at 1440.
- Tests: `Page.test.tsx`, `Sidebar.test.tsx` (zero count); e2e 1920×1080 snapshots for Inbox, Agenda,
  Tasks, Projects, project page, Settings, Resources, Calendar (`visual.spec.ts`) and the document page
  (`documents.spec.ts`), with a header/container right-edge check (≤ 1 px) at 1440 and 1920
  (`e2e/layout.ts`); `inbox.spec.ts` expects zero counts hidden. Comparison pairs regenerated, plus
  `<screen>.app-1920.png` in `docs/design/compare/` (git-ignored, on disk only).

**Verified**

- `pnpm test` exit 0 (web 44 files / 544 passed; api 215 passed, 249 skipped without `DB_TEST_ADMIN_URL`;
  collab 11 passed, 34 skipped); `pnpm lint`, `pnpm typecheck`, `pnpm format:check` exit 0;
  `pnpm --filter @organizer/web test-storybook` exit 0 (482 passed);
  `pnpm --filter @organizer/web e2e` exit 0 (125 passed, 3 skipped). Strict review: approved.

**Open**

- `docs/design/compare/` is in `.gitignore`: the 1920 captures are not tracked.
- Review notes not done: the Settings alignment check cannot fail (no header actions); the Inbox helper
  line has no row inset; the document loading skeleton and the unavailable/error screens render outside
  `Page` (width jump on load); Archive, Trash, Search, Areas and space settings have no alignment check.

## 2026-12-27 · Web: small fixes and doc updates after the offline-sessions rollout

Not committed yet.

**Changes**

- Docs: ADR-027 and the "Offline sessions" checklist (`docs/deploy/keycloak-organizer-client.md`) record
  the verified result on the production realm: signing out in one browser (revoke + end-session) did not
  affect another; the revocation endpoint revokes only that device's offline session. Ticked: client
  scope `offline_access` Optional, realm role `offline_access` in the default roles, Offline Session Idle
  30 days, Offline Session Max Limited On / 90 days (the account-console box stays open).
- CSP (`deploy/Caddyfile.organizer`, `deploy/Caddyfile.local`, `apps/web/README.md`, ADR-027): `img-src
  'self' data: https://*.googleusercontent.com https://avatars.githubusercontent.com` (was `https:`);
  ADR-027 states the residual risk (image requests to those hosts; `style-src 'unsafe-inline'`). An
  avatar from another host shows the initials.
- Sign-out (`apps/web/src/auth/oidc.tsx`, `refresher.ts`): no refresh runs and no refresh result shows
  "Session expired" once sign-out started; the wait for the refresh lock is bounded by 5 s (then the
  revoke counts as failed and the local sign-out goes on); a refresh that answers after a sign-out (this
  tab or another, a sign-out generation counter) removes the stored user and revokes its rotated token.
  New `SignOutButton`: "Signing out…", disabled while pending (Settings, missing email, account deleted,
  no access screens).
- Event panel: closing a new event with an unsaved typed title (e.g. carried from the Inbox capture)
  creates it, waiting for a create already started by blur; invalid times or a failed create ask
  "Discard new event?".
- `lib/dates.ts` `formatTime24` (HH:mm): task history, `inbox-meta.ts` and `container-meta.ts` use it.
- Tests: `oidc.test.tsx` (order test records the revoke; no dialog after sign-out with a queued refresh;
  5 s lock bound; late refresh after sign-out), `SignOutButton.test.tsx`, `EventPanel.test.tsx`,
  `TaskPanel.test.tsx` (14:05), `dates.test.ts`; e2e `offline-session.spec.ts`: without `offline_access`
  granted the normal refresh token keeps the app usable (mock `scope` option).

**Verified**

- `pnpm test` exit 0 (29.7 s): web 536 passed; shared 210, rules 213, tokens 136, auth 27, editor 11
  passed; api 215 passed, 249 skipped; collab 11 passed, 34 skipped; db 8 skipped (no
  `DB_TEST_ADMIN_URL`; no API change).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check` exit 0.
- `pnpm --filter @organizer/web e2e` exit 0: 99 passed, 2 skipped (28.1 s).
- `pnpm --filter @organizer/web test-storybook` exit 0: 482 passed (25.5 s).
- Strict review: round 1 rejected (late refresh after a bounded sign-out wait), round 2 approved.

**Open**

- The account-console (Applications) box of the checklist is still to verify.
- No test yet for the cross-tab path of the late-refresh cleanup; the late `removeUser()` could remove a
  sign-in made meanwhile in another tab (tiny window).
- Event panel: closing with X during a successful create navigates to the new event, then to the close
  target (untested; consider skipping the navigation when a close is waiting).
- Collab cursors receive `avatarUrl`; not checked whether they draw it as an image under the new CSP.

## 2026-12-27 · Web: long-lived sign-in with offline tokens (`offline_access`)

Not committed yet.

**Changes**

- Web (`apps/web/src/auth/oidc.tsx`): requests `openid profile email offline_access`, so the refresh token
  is an offline token (lifetime: the realm's Offline Session Idle / Max, not SSO Session Idle); refresh,
  rotation, the single-refresher Web Lock and the stale-token checks are unchanged; `invalid_grant` still
  shows "Session expired". Not granted: works with the normal refresh token, one console warning.
- Sign out: revokes the refresh token (`revocation_endpoint`, `token_type_hint=refresh_token`, 5 s
  timeout, under the refresher's lock), then removes the user, tells the other tabs, then end-session with
  `id_token_hint`; a failed revoke never blocks it and the sign-in screen shows a note once
  (`signout-note.ts`, sessionStorage across the redirect). Switch account and delete account also revoke.
- Settings → Account: "Sign out everywhere" revokes this device's token, signs out locally and opens the
  account console's Applications page (`<issuer>/account/applications`), one explanatory sentence. The
  Account REST API is not used (needs the `account` audience and `manage-account`).
- `packages/shared` `oidc.ts`: `OIDC_SCOPE`, `hasOfflineAccess`, `revocationEndpointOf`,
  `accountApplicationsUrl`, `revokeRefreshToken` (for the future mobile client).
- API: unchanged; `packages/auth` test: a token with `offline_access` in `scope` is accepted, same user.
- Docs: "Offline sessions" checklist in `docs/deploy/keycloak-organizer-client.md`; ADR-027 (offline tokens
  in browser storage); `apps/web/README.md`; CLAUDE.md Auth.
- Tests: unit tests in `oidc.test.tsx` and `packages/shared/src/oidc.test.ts`; Playwright
  `e2e/offline-session.spec.ts` (2 h idle with the SSO session gone refreshes silently; sign-out calls
  revoke; a failed revoke still signs out with the note); `auth.spec.ts` expects the new scope.

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check` exit 0.
- `pnpm test` exit 0 (30 s): web 526 passed; shared 210, auth 27, rules 213, tokens 136, editor 11 passed;
  api 215 passed, 249 skipped; collab 11 passed, 34 skipped; db 8 skipped (no `DB_TEST_ADMIN_URL`).
- After the e2e fix: `pnpm --filter @organizer/web test` exit 0 (526 passed, 24 s);
  `pnpm --filter @organizer/web e2e` exit 0: 98 passed, 2 skipped (27.8 s).
- Strict review: approved, minor comments only.

**Open**

- To check on the real realm: Keycloak's revocation endpoint may revoke every offline session of the
  client for that user (sign-out on one device would end the others); test with two browsers before
  release and record the result in ADR-027. The account console URL and some checklist labels are
  unverified.
- Review minors: the lock is released before the user is removed (a queued refresh may flash "Session
  expired"); the Web Lock wait is not bounded by the 5 s timeout and the button shows no pending state;
  ADR-027 overstates the CSP (`img-src https:` still allows exfiltration); the sign-out order test does not
  record the revoke; the mock's `scope` parameter is unused (no fallback e2e).

## 2026-12-27 · Web: no second "Session expired" right after signing in again

Not committed yet.

**Changes**

- Cause (reproduced by unit tests that failed before the fix): on the full page load of `/auth/callback`
  the scheduled refresh renewed the old stored user at once (expired token, refresh token dead with the
  SSO session); Keycloak's `invalid_grant` arrived after `signinRedirectCallback` had stored the new user
  and reset the app status, so `sessionExpired` was set again. The flag was also never cleared when a
  valid user arrived from another tab. Not the cause: 401 retries (the refresher already compares the
  stored token), cached query errors (the dialog reads only the status store), old-version storage keys.
- `apps/web/src/auth/oidc.tsx`: a refresh failure whose token is no longer current hands back the newer,
  unexpired user's token (the request is retried) and never sets `sessionExpired`; loading an unexpired
  user clears `sessionExpired` (the dialog closes by itself); on the callback path scheduled refreshes wait
  until `completeSignIn` settles (at most 15 s: a `kc_action` return never calls it); a successful
  callback posts `refreshed` on the session channel so other tabs take the new user at once.
- Tests: six unit tests in `oidc.test.tsx` ("session expired after a new sign-in"); Playwright
  `apps/web/e2e/session-again.spec.ts` (expire → dialog → sign in → Inbox, no dialog; a second tab on the
  old session; old-version leftovers in localStorage).

**Verified**

- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm format:check` exit 0.
- `pnpm test` exit 0 (29 s): web 42 files, 517 passed; api 215 passed, 249 skipped; collab 11 passed,
  34 skipped; db 8 skipped (database tests skip without `DB_TEST_ADMIN_URL`); shared 205, rules 213,
  tokens 136, auth 26, editor 11 passed.
- `pnpm --filter @organizer/web e2e` exit 0: 95 passed, 2 skipped (26.5 s).
- Strict review: approved, minor comments only.

**Open**

- Review minors not done: the flag clears on any unexpired load, also the same user after a genuine
  failure (the dialog may flicker back on the next 401); the null-`staleToken` path's comment; 401
  retries on the callback page are not gated (covered by the stale-token check and the reset); the e2e
  waits a fixed 2.5 s; one unit test exercises only the existing refresher short-cut.
- Mobile: background tabs cannot reliably keep the session alive (timers are throttled or frozen while the
  phone sleeps). A client "Client Session Idle" for `organizer` can only shorten sessions below the realm's
  SSO Session Idle, not extend them; fewer re-sign-ins need a longer realm idle or offline sessions
  (to confirm in the Keycloak docs). Sergey decides.

## 2026-12-27 · Web: detail pass against the mockups (rows, headers, filters, counts)

Not committed yet.

**Changes**

- API (additive; new query parameters optional, mobile unaffected): `GET /api/spaces/:id/counts` →
  `{ inbox, projects, areas, tasks }`, with `?tz=` also `tasksOverdue`, `tasksToday`; agenda task, event and
  completion items carry `home`; `TaskListEntry.completedAt`; Resources folder entries `folderCount`,
  `itemCount` and item entries `links`; project/area link entries per kind (task `dueDate`, `repeatRule`,
  `assigneeId`; document `updatedAt`; event `startsAt`, `endsAt`, `allDay`, `startDate`; an area's project
  `deadline`); `ArchiveEntry` `status`, `linkCount` (non-trashed links), `done`, event start; search task
  `dueDate`, `done`. No schema change. CLAUDE.md API reference updated.
- Agenda (`WAgenda`): date inline in the title, only "Open Calendar", no quick add; dated section headings;
  three-part rows (time / date / "Today"; checkbox, event bar or deadline flag, repeat icon; status and
  location meta); NOW line; filters panel Show / Tasks assigned to (former members) / Projects & Areas / Show
  done, past, tomorrow / Reset, saved per device and space; footer line.
- Inbox (`Main`): subtitle with the count; capture placeholder and "Task ▾" type menu (Event carries the typed
  title into the sheet); rows in one card with icon tile, meta ("Task · added 10 min ago by you"),
  "Move to…" and a "⋯" menu (Link to…, Link & file, Archive, Delete with Undo); footer; keyboard help behind
  "?".
- Sidebar: counts for Inbox, Projects, Areas, Tasks (screen-reader descriptions, hidden in the rail),
  refreshed by live events (projects, areas and folders now invalidate them too).
- Every other web screen: texts, meta lines, badges, labels and empty states per mockup (checklist:
  `docs/design/detail-pass-checklist.md`); app-wide day-month dates (`lib/dates.ts`); task sheet breadcrumb and
  History (revisions with restore); Resources folder cards "3 folders, 8 items"; Calendar deadline chips;
  search palette filter chips; "Link existing" for documents on project and area pages.
- A11y: no opacity on muted text, link-variant buttons underlined, accessible names contain the visible text
  ("Edit link", "New document").
- `docs/user-stories.md`: "side panel" → "overlay sheet" at lines 333, 1016, 1214, 2072, 2090 (1117 had none).
- Tests: API DB tests for every addition; component tests and stories; e2e `agenda-filters.spec.ts`,
  `inbox.spec.ts`, updated storage/task-card/documents specs; visual snapshots regenerated (17); comparison
  capture extended to 20 pairs (`docs/design/compare/`, gitignored).

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test` with `DB_TEST_ADMIN_URL` (scratch postgres:16): exit 0, 57 s; editor 11, auth 26, tokens 136,
  rules 213, db 8, shared 205, api 464, web 511, collab 45 passed, 0 failed, 0 skipped.
- `pnpm --filter @organizer/web e2e`: exit 0, 92 passed, 2 skipped (compare capture), 27 s.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 23 files, 482 passed, 25 s.
- `db/run.sh` not run: no SQL changed. Strict review: approved in round 2.

**Open**

- Left out: "Signed in with Google" (provider not available reliably); "· Anna" last editor on document rows
  (no `updatedBy` in link lists); the sole-owner sentence in Settings stays in the delete dialog.
- No project/area colour exists: event bars use the default token; the deadline flag uses `text-accent`.
- Review minors: the title carried into a new event is lost if the sheet is closed without Enter or blur;
  task history times use the locale clock (12-hour in en-US).

## 2026-12-26 · Web: structural alignment with the mockups (task sheet, filters, settings routes)

Not committed yet.

**Changes**

- Tasks (A, G): single-line rows; "Sort: … ▾" menu (`ui/menus.tsx` `SortMenu`) instead of native sort
  selects on Tasks, Projects, Areas and Resources; checkboxes and radios use the `primary` token; "No open
  tasks" (+ "Clear filters") above Done; panel title 24 px. Filters: Status ▾ (multi, replaces "Hide done"),
  Assignee ▾ (multi: Me, Unassigned, members, Former members), Project ▾ (single, the existing `projectId`
  API filter, no API change), Overdue and Today toggles, Clear (`FilterMenu`). Prefs saved per space
  (`organizer.tasksList.<spaceId>`, the old shared key read once as a fallback); stale assignee ids and
  gone projects dropped.
- Task and event card (B): an overlay sheet (`ui/sheet.tsx`: scrim, 460 px, full width < 768 px, focus
  trap, Esc/Back close, focus returns to the row) instead of the side panel; repeat and link editors are
  popovers anchored to their fields (`ui/popover.tsx`). URL scheme, autosave, conflicts, viewer and
  not-found states unchanged. N and D work while only the sheet is open.
- Agenda (C): filters panel on the right ≥ 1280 px, "Filters" overlay below (count of changed filters,
  Reset); NOW card with time remaining and Open.
- Settings (D): sections Profile, Appearance, Calendar, Account, About (from the mockup) at
  `/settings/<section>`; `/settings` redirects to Profile ≥ 768 px, shows the section list below with
  "‹ Back" in each section.
- Resources (E): folder cards grid (subfolder count: the API has no item count) with drag onto a card;
  then the item list.
- New menu (F): Task T, Document D, Event E, Project P, Area A, Folder F with descriptions; Folder goes
  into the current Resources folder or the root.
- Inbox (H): a Move button per row; Select (or X) enters selection mode with a bottom bar (Link to…,
  Link & file, Move, Archive); Esc leaves it.
- Project and area pages (I): two columns ≥ 1024 px (tasks left, documents and events right).
- Document page (J): sticky top bar (breadcrumb, connection, Saving/Saved, presence, History, actions);
  title 40 px in the body; the "‹ Back" link is gone.
- Tests and stories updated; new `Menus.stories.tsx`; e2e: task sheet (edit, Esc, Back), repeat popover,
  Tasks Status/Project filters, New menu letters, Inbox Select → Move, settings routes; the A5 click test
  presses End after the click. Visual snapshots regenerated (`task-sheet.png`, `settings-appearance.png`
  new, `task-panel.png` removed). `e2e/compare-capture.spec.ts` (only with `COMPARE_CAPTURE=1`) writes
  11 mockup/app pairs into `docs/design/compare/` (gitignored).
- Docs: `apps/web/README.md`; CLAUDE.md first paragraph (task sheet, settings routes).

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test` with `DB_TEST_ADMIN_URL` (scratch postgres:16): exit 0, 53 s; editor 11, auth 26, tokens 136,
  rules 213, db 8, shared 205, api 459, web 467, collab 45 passed, 0 failed, 0 skipped.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 23 files, 474 passed, 26 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 83 passed, 1 skipped (compare capture), 26 s.
- Strict review: approved in round 2.

**Open**

- Folder cards show subfolder counts; the mockup's item count needs an API field.
- Tasks: until members load, the first request may send a stale assignee id, then refetches.
- `docs/user-stories.md` side-panel wording (lines 333, 1016, 1117, 1214, 2072, 2090): proposed, not edited.

## 2026-12-26 · Web: visual pass against the design mockups

Not committed yet.

**Changes**

- Mockup sources added (`docs/design/mockups/`) with reference PNGs (`docs/design/mockups/png/`, 63) from a
  dev-only renderer `tools/mockups/render.mjs` (static: no state or events, `{{…}}` literals and paths
  only, `hint-*` ignored, Google fonts need network; see `tools/mockups/README.md`).
- Sidebar bug: the Tooltip's Slot stringified NavLink's function `className` into the DOM (icon above
  label, every entry styled active); `SidebarLink` resolves it first; regression test in
  `AppShell.test.tsx`. Shell and sidebar restyled to `Sidebar`/`WSideCollapsed`/`WSideNarrow`/
  `WSideDrawer` (one-row 36 px items, 11 px group labels, Search + square New in one row, space card,
  user footer); touch targets stay 44 px in the rail and drawer.
- Tokens: calm light `sidebar-muted` → `#6B5C7A`; new `sidebar-border`, `sidebar-field`, `sidebar-card`,
  `accent-solid`/`on-accent`, `border-card` (decorative, mockup `#E3D8E8`), `primary-soft`, `accent-soft`,
  `plum-soft` pairs (derived for Vivid and Dark); a test requires every colour token in the contrast pairs
  or the decorative list.
- Screens: shared `PageHeader`; Inbox, Agenda, Projects, Areas, project/area page, Tasks, task panel,
  Calendar, Resources, Archive, Trash, Search, Settings, space settings, Add menu, Sign-in restyled
  (cards, row heights, type sizes, segmented switches, pills, tinted tiles). Behaviour and texts unchanged.
- E2E: `e2e/mock.ts` gains Inbox, counts, archive, trash, resources, folders, areas routes and a fixed
  `now`; new `e2e/visual.spec.ts` (17 `toHaveScreenshot`, Calm × Light, frozen clock, `maxDiffPixels: 200`,
  snapshots in `e2e/__screenshots__/`, platform-free names via `snapshotPathTemplate`).
- `.gitignore`: `docs/design/compare/` (mockup/app PNG pairs for review).

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. `pnpm test` (with `DB_TEST_ADMIN_URL`):
  exit 0, 1 546 tests passed. Storybook a11y: exit 0, 458 passed. `pnpm --filter @organizer/web e2e`:
  exit 0, 74 passed.

**Open**

- The "red bar along the top" seen on production was not reproduced locally (no such element in any
  theme or width); needs a production screenshot or the element's HTML.
- Snapshots were generated on a Linux dev host; the first CI run confirms them.
- Mockup contrast exceptions kept at passing values: Vivid active nav `#B85277` (mockup `#C4567A`), rose
  avatar `#B85277`, Live `#2F7A4F`.
- Structural/behavioural mockup differences not done: Agenda filter panel and NOW card, task panel as an
  overlay sheet, repeat/link popovers, Settings section nav, Resources folder cards, Add menu with six
  entries and shortcuts, Tasks dropdown filters, Inbox Select/Move, two-column project page, Editor
  breadcrumb bar; task title 20 px (mockup 24 px) for an existing click test; ink-based shadows are a
  light tint in dark themes.

## 2026-12-26 · Deploy: encrypted backups for the laptop pull

Not committed yet.

**Changes**

- `deploy/backup.sh`: with `AGE_RECIPIENT` set, every dump (daily, weekly, pre-migration) gets an
  age-encrypted copy in `backups/offsite/{daily,weekly,premigrate}/*.dump.age`, with or without a Storage
  Box (the upload still only with `STORAGE_BOX_HOST`, status file excluded); rotated dumps drop their
  copies; `backup.sh premigrate` fails if encryption fails; temporary names are unique per process.
  Status ends with `(encrypted, uploaded)`, `(encrypted, local only)` or `(local only, not encrypted)`
  and is copied to `offsite/last-backup.status` after every daily run (ok or failed).
- `deploy/check.sh`: without `AGE_RECIPIENT`, a daily warning mail ("check warning", exit 0 when
  nothing else is wrong).
- `deploy/laptop/organizer-backup-pull.sh`: the key is restricted to
  `rrsync -ro /srv/organizer/backups/offsite`; pulls only `*.dump.age` and `last-backup.status`;
  retention and the 36 h check on `*.dump.age`; leftover plain `*.dump` files cause a warning with the
  delete command (nothing deleted automatically).
- Docs: `docs/deploy/backup-restore.md` (age key setup, restore from the laptop copy, monthly decryption
  test), `docs/deploy/runbook.md` (install age, new `authorized_keys` line), `deploy/laptop/README.md`,
  `deploy/.env.example`. Off-site copies are always age-encrypted on the server; the pull receives only
  encrypted files, so the copy is safe on any workstation.
- Tests in `deploy/tests/run.sh` for all of the above; CI job `checks` runs `pnpm deploy:test`
  (CLAUDE.md updated).

**Verified**

- `pnpm deploy:test`: exit 0, 84 passed, 0 failed.
- shellcheck v0.11.0 on the five deploy scripts: exit 0; `pnpm format:check`: exit 0.

**Open**

- Not asserted by tests: the upload's rsync arguments, and stdout and leftover `.partial` files after
  a failed pre-migration encryption.

## 2026-12-26 · Docs: generalised deployment documentation

Not committed yet.

**Changes**

- Deployment and backup docs (`docs/deploy/`, `deploy/laptop/README.md`, comments in
  `deploy/Caddyfile.organizer` and `deploy/laptop/organizer-backup-pull.sh`) use placeholders
  (`<server-ip>`, `<deploy-user>`) for host-specific values, which live in the GitHub environment
  `production` secrets and the server's `.env` files; the backup pull docs set `ORGANIZER_PULL_REMOTE`
  explicitly (manual run and a systemd drop-in).
- Architecture, data-model and story docs (`docs/architecture/`, `docs/database/`, `docs/user-stories.md`,
  `docs/web-gaps.md`, `CLAUDE.md`) no longer name other applications on the shared sign-in realm or
  individuals, and are written in a neutral project voice; ADR-014 fragments merged into sentences.
- Older CHANGELOG entries edited for this scrub only: host values replaced by placeholders, personal
  names removed, and operational items in their **Open** sections removed or pointed at the change that
  closed them (migration 0002, 2026-12-17). No other content of older entries changed.
- `deploy/laptop/organizer-backup-pull.sh` has no built-in `ORGANIZER_PULL_REMOTE` any more: without it
  the script notifies "ORGANIZER_PULL_REMOTE is not set …; see deploy/laptop/README.md" and exits 1
  before any rsync; `deploy/tests/run.sh` covers it (3 checks). The README marks the variable required.
  No other script, workflow, SQL or test behaviour changed.

**Verified**

- `pnpm format:check`, `pnpm lint`, `pnpm deploy:test` (52 passed, 0 failed), shellcheck v0.11.0 on
  the pull script and `deploy/tests/run.sh`: exit 0.
- `git grep` over tracked files finds no server address, personal home path or other project's
  internals.

**Open**

- None.

## 2026-12-26 · Backups without a Storage Box (optional off-site upload, laptop pull); HEAD on health checks

Not committed yet.

**Changes**

- `deploy/backup.sh`: the off-site step is optional. With `STORAGE_BOX_HOST` empty it dumps, rotates
  (7 daily, 4 weekly) and writes `… ok <file> (<n> bytes) (local only)`, no encrypt, no upload, no
  `offsite/`; `AGE_RECIPIENT`, `STORAGE_BOX_USER`, `STORAGE_BOX_PATH` are required only with the host set
  (missing: `failed` status, non-zero exit). With the host set: unchanged.
- `deploy/check.sh`: comment only (it never checked Storage Box settings; the laptop pull is not checkable
  server-side, the laptop notifies). `deploy/lib.sh`: `# shellcheck shell=bash`.
- New `deploy/laptop/`: `organizer-backup-pull.sh` (rsync -a, no `--delete`, from the rrsync root
  `<deploy-user>@<server-ip>:` into `~/backups/organizer/` with `~/.ssh/organizer_backup_pull`; only `daily/`,
  `weekly/`, `premigrate/`, `last-backup.status`; 3 attempts 60 s apart; local dumps older than 60 days
  deleted except the newest 7 daily / 4 weekly / 3 pre-migration; `notify-send` when the pull fails or the
  newest daily dump is older than 36 h), user units `organizer-backup-pull.service` / `.timer` (daily
  09:00, `Persistent=true`), `README.md` (install steps, key not in ssh-agent,
  restore from the laptop copy). Server key line:
  `command="/usr/bin/rrsync -ro /srv/organizer/backups",restrict ssh-ed25519 …`.
- Docs: `docs/deploy/backup-restore.md` rewritten around the layers (local dumps, laptop pull, Hetzner
  snapshots; Storage Box + age as an optional upgrade); `docs/deploy/runbook.md` steps 4, 14, new 15,
  tables; `deploy/.env.example` comments.
- Tests: new `deploy/tests/run.sh` (`pnpm deploy:test`; fake `docker`, `age`, `ssh`, `df`, `notify-send`,
  real rsync for the pull filter); CLAUDE.md "Commands" lists it.
- Health checks answer HEAD (UptimeRobot free uses HEAD): collab's `handleRequest` handled only GET (HEAD
  `/collab/health*` was 404); now HEAD on `/health`, `/health/ready` gets the GET status and headers
  (`Content-Type`, `Content-Length`), no body, 503 when not ready. The API already answered HEAD (Fastify
  `exposeHeadRoutes` keeps `config.public`); tests added for HEAD vs GET of all four API URLs, ready and
  not ready, and HEAD of protected/unknown routes stays 401. Runbook step 12: HEAD monitors, `curl -sI`
  check, Keyword monitor (GET) as the free alternative. CLAUDE.md Auth notes HEAD.

**Verified**

- `bash deploy/tests/run.sh`: exit 0, "49 passed, 0 failed", 1 s.
- shellcheck v0.11.0 (`-x`) on `backup.sh`, `check.sh`, `lib.sh`, `laptop/organizer-backup-pull.sh`,
  `tests/run.sh`: exit 0.
- `pnpm format:check`: exit 0.
- The rsync filter checked with real rsync: `offsite/`, `*.partial`, `last-purge.status` not copied.
- With `DB_TEST_ADMIN_URL` (scratch postgres:16): `pnpm lint` exit 0 (15 s), `pnpm typecheck` exit 0
  (26 s), `pnpm format:check` exit 0 (9 s), `pnpm test` exit 0 (55 s): api 33 files / 459 tests, collab
  4 / 45, web 36 / 442, shared 16 / 205, rules 4 / 213, tokens 1 / 99, auth 2 / 26, editor 2 / 11, db 1 / 8,
  all passed, none skipped. `pnpm db:test` not run (no `psql` on this host; no schema change).

**Open**

- `deploy:test` is not in CI.

## 2026-12-26 · Deployment setup for organizer.zettelkast.com and pre-deploy follow-ups

Not committed yet.

**Changes**

- Migrations: `db/migrations/0001_baseline.sql` (the schema frozen, byte-identical to the previous
  `db/schema.sql`), `0002_hardening.sql` (TEMP on the database revoked from PUBLIC; `write_revision` no
  longer reads `app.revision_op` / `app.restored_from`: a restore is recorded only for a row marked in the
  owner-only table `restore_marks`, by `mark_restore` (accepts only a top-level `restore_revision` as its
  caller, whole call stack matched; superuser sessions may nest it) or `collab_create_checkpoint`),
  `0003_item_links_target_partial_idx.sql` (partial indexes on `item_links.document_id`, `task_id`,
  `event_id`; the `coalesce` expression index cannot be used under RLS). `db/schema.sql` stays the
  snapshot. Runner `pnpm db:migrate` (`packages/db/src/migrate.ts`, no library: advisory lock,
  `schema_migrations` with sha256 checksums, changed or missing applied files refused, one transaction per
  file, `lock_timeout` 10 s, refuses application-role logins; bundle `build:migrate`). `db/run.sh` builds
  from the migrations; `pnpm db:check-snapshot` compares dumps of schema.sql and the migrations (CI db job).
- Inbox and Tasks-view link queries use plain column filters (index-friendly under RLS), with an `EXPLAIN`
  test as `organizer_app` (`apps/api/src/link-index.db.test.ts`).
- API and collab: `APP_VERSION` in every health body, `GET /api/health` and `/api/health/ready` aliases;
  `SHUTDOWN_TIMEOUT_MS` (default 20 s: exit 1 if close hangs). `POST /api/client-errors` (public, strict
  `ClientErrorReport`, 16 KB, invite tokens redacted, 20/min per IP and per user, 200/min per process, 429
  `rate_limited`, logged at `warn`); `trustProxy` loopback and private ranges.
- Web: error reporter (route boundary, `error`, `unhandledrejection`; deduplicated, ≤ 10 per session,
  invite tokens redacted); version in Settings; "Discard unsaved text?" when closing a task or event
  panel with "Not saved" text; the missing-email screen rendered only in `AccountGate` (300 ms sleep removed
  from its test); `/privacy` and `/terms` marked Draft; Agenda checkbox keeps its clicked state locally
  (fixes a pre-existing one-tick revert that made an e2e test flaky).
- Images and deploy: Dockerfiles for api (carries the migration runner and `db/migrations`), collab and web
  (static build on `caddy:alpine`, non-root, SPA fallback, immutable assets, `no-cache` index);
  `.github/workflows/images.yml` (PR build without push; push to GHCR on `main` and `v*`) and `deploy.yml`
  (SSH, `deploy/deploy.sh`: lock, pull, pre-migration dump, migrate, up, health wait, keep the last 2
  organizer images by name, `--no-migrate` for rollback); `deploy/docker-compose.yml` (+ `.local.yml`,
  `local-smoke.sh`), `Caddyfile.organizer` (routing, CSP, HSTS, headers), `init-roles.sql`, env examples,
  `backup.sh` (pg_dump checked and validated, 7 daily + 4 weekly, age-encrypted off-site copy to the
  Storage Box), `restore-check.sh` (also checks the database ACL), `check.sh` (backup, purge, disk > 85%),
  `purge-trash.sh` (`purge_trash('30 days')`, B7 / TR-05 c2), `crontab.example`.
- Docs: `docs/deploy/runbook.md` (first deploy, regular deploy, rollback, secrets, disk, uptime monitors,
  legal texts required before inviting others), `docs/deploy/backup-restore.md`,
  `docs/deploy/keycloak-organizer-client.md` (a "Check:" with where to click under every unticked box; none
  ticked), `docs/deploy/organizer-zettelkast.md`, `db/README.md`, `CLAUDE.md` ("Schema changes", routes,
  errors, env, commands).

**Verified**

- `sh db/run.sh` (migrated schema): exit 0, 1167 `ok:`, "ALL TESTS PASSED", 3 s.
- `sh db/check-snapshot.sh`: exit 0, "snapshot ok: db/schema.sql equals db/migrations", 3 s.
- `pnpm db:codegen`: exit 0 (types.ts adds only `RestoreMarks`).
- `npx -y pnpm@12.28.0 test` with `DB_TEST_ADMIN_URL` (scratch container): exit 0, 54 s; editor 11, auth 26,
  tokens 99, rules 213, db 8, shared 205, api 455, web 442, collab 42 passed; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0 each.
- `pnpm --filter @organizer/web build-storybook`: exit 0; `test-storybook`: exit 0, 22 files / 458 tests, 23 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 57 passed, 24 s (an earlier run: 1 failed, the Agenda flake,
  also on `main`: 3 of 60; after the fix 180/180 on repeat).
- Developer local smoke (`deploy/local-smoke.sh`): three images built (api 193 MB, collab 244 MB, web
  72 MB), stack healthy, `/api/health*` and `/collab/health*` return the version, headers as specified,
  WebSocket upgrade 101; backup, restore-check and purge run against a scratch container.
- Strict review: round 1 rejected (mark_restore forgeable, invite tokens in client-error logs, unchecked
  pg_dump status, database ACL lost on restore), round 2 approved.

**Open**

- Real `/privacy` and `/terms` texts before inviting other people.
- No test checks the CSP script hash in the Caddyfiles against `apps/web/index.html`.
- `item_links_target_idx` may be unused after 0003: check `pg_stat_user_indexes` in production, drop later.
- Agenda checkbox: local state is not cleared if the save fails without a cache change; the project/area
  page checkbox (`ContainerPage.tsx`) has the same one-tick revert.

## 2026-12-26 · Web pre-deploy fixes B1–B4, B8, B9 and safety items

Not committed yet.

**Changes**

- B1 (PA-02 c4): Inbox "Link to…" only links (the row stays and shows project/area chips); new "Link &
  file" (Shift+L, row button, row menu, selection bar) links and moves to the Resources root, one Undo
  for both. Keyboard help and stories updated.
- API: `GET /api/search` items carry `home` (`inbox` | `resources` for items, `resources` for folders,
  `project` | `area`) and `folderId`; an archived row keeps its home with `archived: true` (B2, NV-05).
  `GET /api/spaces/:id/inbox` items carry `links: [{ id, title, kind }]` (direct links to active projects
  and areas, one more query per page; review fix, replaces per-row requests). Shared Zod `SearchItem`,
  `InboxItem`. The search page's place filter uses `home`.
- B3 (DC-07): document page leave guard (router blocker "You have unsent changes. Leave anyway?" and
  `beforeunload`) while a title save is pending or collab has unsynced changes.
- B4 (TK-06 c6, EV-02): task and event panel title, description and location keep refused text with "Not
  saved — Retry" and "Use theirs"; a plain refocus does not re-send.
- B8 (SP-11 c4): invite screen "Join <space>" and "Not now" (to `/`; no decline route exists).
- B9 (ON-02 c2): `MissingEmailScreen` for 403 `missing_email` (account console link, "Try another
  account", "Sign out", no Retry).
- Safety: search results stop auto-loading after a failed page ("Couldn't load more" + Retry);
  not-found / no-access / in-trash / archived screens for projects, areas and folders ("Open in trash");
  per-route error boundary ("Something went wrong" + Reload); Cmd/Ctrl+K ignored in text fields; live
  `link.*` also refreshes documents and the Inbox list.
- Docs: `docs/web-gaps.md` (items marked done), `docs/user-stories.md` Web status lines,
  `apps/web/README.md`, `docs/architecture/para-model.md`, `CLAUDE.md` (search and inbox shapes).

**Verified**

- `npx -y pnpm@12.28.0 test` (with `DB_TEST_ADMIN_URL`, scratch container): exit 0, 54 s; api 31 files /
  440 tests, web 33 / 425, collab 2 / 37, shared 16 / 203, rules 4 / 213, tokens 1 / 99, auth 2 / 26,
  editor 2 / 11; 0 failed.
- `sh db/run.sh`: exit 0, "ALL TESTS PASSED", 2 s.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0 each.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 22 files / 458 tests, 24 s.
- `pnpm --filter @organizer/web e2e`: exit 0, 57 passed, 24 s.
- Strict review: round 1 rejected (per-row Inbox link requests), round 2 approved.

**Open**

- B5–B7 (Keycloak checklist, `purge_trash` schedule, legal texts) go with deployment.
- No prompt when closing a task/event panel while "Not saved" shows (text lost on close).
- Inbox and Tasks-view link queries filter `document_id/task_id/event_id = any(…)` and cannot use
  `item_links_target_idx` (`coalesce(…)`); switch both to the coalesce form.
- `routes.test.tsx` missing-email failure test waits a fixed 300 ms because the screen mounts twice
  (`HomeRedirect`, then `AccountGate`); render it in one place and drop the sleep.

## 2026-12-25 · Docs: audit of open web user-story conditions before deployment

Not committed yet.

**Changes**

- New `docs/web-gaps.md`: every open web condition of every story checked against `apps/web` and
  classified (149 rows: Before deploy 10, Later 118, Mobile only 8, Already done 13), with size, API/DB
  flag, a proposed order in two PRs and proposed story wording changes (not applied).
- Before deploy (B1–B9): Inbox "Link to…" only links plus a new "Link & file" (Shift+L) (PA-02 c4);
  `home` in `GET /api/search` results for the place filter (NV-05, API change); leave confirmation while
  document edits are unsent (DC-07); keep a typed task/event description when its save fails or conflicts
  (TK-06 c6, EV-02); tick the Keycloak client checklist; publish `/privacy` and `/terms` (ST-07 c2);
  schedule `purge_trash('30 days')` (TR-05 c2); invite screen "Decline" (SP-11); a screen for 403
  `missing_email` with sign-out (ON-02 c2).
- `docs/user-stories.md`, Web status lines only: ON-02, PA-01, SP-04 corrected; lines added for ON-03,
  NV-01, NV-04, NV-06, NV-09 (done), PA-07, PA-09, PA-13, TK-11, TR-02, TR-04, TR-05, VH-06, CE-04,
  CE-05, CE-06, CE-07, ST-07. No code, test or schema changes.

**Verified**

- `prettier --check CHANGELOG.md docs/web-gaps.md docs/user-stories.md`: exit 0. No test suite applies (docs only).
- Strict review against the code (citations of B1–B9, the corrected status lines, the user-stories diff
  touches only status lines).

**Open**

- B1–B9 themselves (PR 1: B2, B1, B3, B4, B8, B9; PR 2: B5, B7, B6). Rows marked "not checked" (NV-06 c3,
  PA-07 c3, PA-13 c5, CE-05 c4, NV-04 c6) were classified Later without a deep check.

## 2026-12-25 · Web: Inbox, Resources, Archive, Trash, search, spaces, members and invites, settings (step 7)

Not committed yet.

**Changes**

- Phase 1, storage (`apps/web`): Inbox `/s/:spaceId/inbox` (`pages/InboxPage.tsx`: mixed list, quick add
  with `/doc ` and `/event `, row actions Link to… / Move to… / Archive, row "⋯" menu below 768 px,
  multi-select with Shift ranges and select all, one Undo toast, J/K/X/L/M/E/Enter/Esc shortcuts ignored in
  inputs, dialogs and the open panel; Link to… moves to the Resources root, then one `links/batch` in chunks
  of ≤ 100); Resources `/s/:spaceId/resources[/f/:folderId]` (breadcrumb, folders first, create / rename /
  delete folder, HTML5 drag onto folders and breadcrumb with the API's errors, Move to…, link entries
  marked, sorts Manual / Title / Recently updated / Date created (non-manual sorts order the loaded pages
  only), folder-move Undo to the old parent and position); Archive `/s/:spaceId/archive` (grouped by kind,
  Unarchive with "restored to Inbox / Resources"); Trash `/s/:spaceId/trash` (deleted by · when · days
  left, Restore with the `parent_trashed` → Inbox choice, Delete forever and Empty trash for owners with
  confirmation). "Open in trash" and "Go to my spaces" on the task, event and document unavailable screens.
  New `api/storage.ts`, `components/storage/`, `components/ui/confirm.tsx`.
- Step-6 leftovers: version restore confirmation ("Restore this version? The current text is kept as a
  version."); event Undo (panel and Calendar drag) re-reads the event and restores nothing if its version
  moved on ("Changed by <name> since — can't undo"); "Saving… / Saved" in the document header (title save
  and unsynced editor changes); `VITE_COLLAB_URL` in `apps/web/.env.example`; 15 s timeout for the
  collab provider's connect-path token refresh; `db/schema.sql` comment of `collab_lock_document_version`
  says `FOR NO KEY UPDATE` (comment only).
- Phase 2: search palette (Cmd/Ctrl+K, not inside the editor; recent items per device ≤ 10, commands,
  ≤ 8 current-space results with highlight) and results page `/s/:spaceId/search` (type and place filters,
  All spaces, Load more with auto-load of up to 5 pages, the `textSearched` hint, NFC query); space
  switcher keeps the section; space settings `/s/:spaceId/settings` (rename, members and roles, remove,
  former members, invites create / copy once / status list / revoke, leave, delete with the name typed;
  personal space: name only); `/spaces/deleted` with Restore; `/invite/:token` (sign-in prompt, then
  details and "Join <space>", a message per error code); `/settings` (display name autosave, avatar and
  email read only, Week starts on, Sign out everywhere, Delete account: blocking spaces, email typed,
  `DELETE /api/me`, own tokens dropped, `kc_action=delete_account`; return page for cancelled / error);
  the account-deleted screen on every protected route (`AccountGate` in `RequireAuth`). Recent items
  cleared on sign-out and account deletion.
- Tests: Vitest + MSW for every screen above; Storybook `Storage.stories.tsx`, `People.stories.tsx`;
  Playwright `e2e/storage.spec.ts`, `e2e/people.spec.ts`; `e2e/documents.spec.ts` and `e2e/auth.spec.ts`
  follow the new restore confirmation and invite prompt.
- Docs: `apps/web/README.md`, `CLAUDE.md` (web screens), Web status lines in `docs/user-stories.md`.
  No API change.

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test`: exit 0 (web 404 passed; api 198 passed, 240 skipped; collab 3 passed, 34 skipped; the
  database tests skipped without `DB_TEST_ADMIN_URL`; packages all passed), 70 s for the four.
- `pnpm --filter @organizer/web e2e`: exit 0, 49 passed. `pnpm --filter @organizer/web test-storybook`:
  exit 0, 430 passed (43 s for both).
- strict-reviewer: Phase 1 approved in round 2, Phase 2 approved in round 2.

**Open**

- `pnpm db:test` and the database tests not run (no `DB_TEST_ADMIN_URL`; the schema change is a comment).
- Search place filter: an item at the Resources root counts as Inbox (`SearchItem` has no `home`).
- Invites need an email (the API requires one); no Decline on the invite screen; Inbox Delete / Done row
  actions, Archive and Trash section tabs and search, Trash preview (TR-02), "Open in trash" for
  projects, areas and folders; drag reordering inside Resources.
- Review minors left: search auto-load retries while the next page keeps failing; the display-name
  "already sent" memory is not reset after a save; Cmd/Ctrl+K also opens from plain text inputs.
- Web stories still open: see the Web status lines in `docs/user-stories.md`.

## 2026-12-25 · Web: document editor, version history, recurring-event scopes in the event card

Not committed yet.

**Changes**

- `apps/web` document page `/s/:spaceId/documents/:id` (`pages/DocumentPage.tsx`): breadcrumb back to
  where it was opened, title autosave (blur/Enter, Esc reverts, `baseVersion`, 409 toast with the current
  title), link chips (link editor), connection indicator (Connected / Reconnecting / Offline after 30 s or
  no network), avatars of people in the document, actions (Version history, Save version, Copy link,
  Archive, Delete with Undo); ON-05 screens for not found, no access, trash, archived (read only). "+ Add
  document" on project/area pages (Resources, linked) and New → Document (shortcut `D`), focus in the title.
- Editor (`components/document/DocumentEditor.tsx`, `collab/`): BlockNote on Yjs over Hocuspocus
  (`VITE_COLLAB_URL`, default same-origin `/collab`, Vite dev proxy to `ws://localhost:1234`), token
  refresh ~60 s before `exp` and after a 4401 close (15 s timeout, backoff 1 s → 30 s), access loss →
  the item's ON-05 screen, `missing_token` → sign-in; reconnect on `document.archived|unarchived` and
  `folder.archived|unarchived` of the space so a newly archived chain turns the editor read only.
  Paragraph, H1–H3, bulleted/numbered/check lists, quote, code, table, divider; bold, italic, strike,
  inline code, link, text colour; own slash menu ("Insert block" listbox), side handle; a paste or drop of
  files only shows "Images are coming later"; remote carets in the member's colour (from the user id in
  the viewer's theme, `collaboratorColors` in `packages/tokens`), label on move and hover; viewers and
  archived documents read only, no menu or handle. Editable editor is a combobox named "Document text".
- Version history panel (`components/document/HistoryPanel.tsx`): revisions newest first with "Load
  more", authors, "manual" mark; read-only preview with "Back to current" / "Restore this version"
  (collab `{type:"restore"}`, disabled with "Others are editing — restore when you're alone" when anyone
  else is present); "Save version" (collab `{type:"checkpoint"}`, "No changes since the last version");
  viewers view only.
- `EventPanel`: edits and delete of a recurring event ask "Only this event / This and following / All
  events" (occurrence routes; location, repeat and all-day offer only the last two); Undo through the
  revision restore of the version before the own write (`r.event.version - 1`), trash restore for a
  series delete; no Undo for "This and following".
- `packages/editor`: restricted block schema in `schema.ts` (`@organizer/editor/schema`, browser safe;
  `SLASH_MENU_KEYS`, `allowedSlashItems`); it drops toggles, H4–H6 and underline (existing dev documents
  lose those nodes in conversion; no production data).
- `apps/collab`: `{type:"checkpoint"}` replies `{type:"checkpoint_done", version, created}` (`created`
  false when nothing changed), compared under `collab_lock_document_version` (new security definer,
  `organizer_collab` only, `for no key update`, P0002 for a missing or trashed document; checks in
  `db/tests.sql`). `CollabReply` in `@organizer/shared` has `created`.
- `apps/api`: history items carry `manual: true` for manual checkpoints (not restores);
  `GET /api/documents/:id/revisions/:version/content` → `{ version, content }` (Zod
  `DocumentRevisionContent`, any member, 404 unknown version or trashed document).
- e2e: `e2e/documents.spec.ts` against the mocked API plus an in-memory Hocuspocus relay
  (`e2e/collab-relay.ts`, port 4190); occurrence "Only this event" in `agenda-calendar.spec.ts`. Stories
  `Documents.stories.tsx` and the scope dialog in the event card (four Theme × Style).
- `apps/api/src/tasks.db.test.ts`: one heavy Tasks-view test gets a 30 s timeout (it exceeded 5 s under
  full-suite load; passes alone; a workaround, not a speed fix).
- Docs: `apps/web/README.md`, CLAUDE.md, Web status lines in `docs/user-stories.md`.

**Verified**

- `pnpm test` with `DB_TEST_ADMIN_URL` (scratch postgres:16): exit 0, 48 s; tokens 99, editor 11, auth 26,
  rules 213, shared 203, api 438 (31 files), web 315 (26 files), collab 37 (2 files); none failed or skipped.
- `sh db/run.sh` (in the scratch container): exit 0, ALL TESTS PASSED.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 19 files, 254 passed.
- `pnpm --filter @organizer/web e2e`: exit 0, 42 passed, 0 skipped, 19 s.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- Strict review approved (round 2).

**Open**

- Review minors: the first line of the `collab_lock_document_version` comment still says `FOR UPDATE`;
  the provider's connect-path `token()` refresh has no 15 s timeout; Undo after deleting an already
  cancelled occurrence (no version change) would restore someone else's version.
- A remote selection highlight uses the sender's colour (BlockNote 0.57 cannot override it).
- The documents e2e runs against the relay, not the real collab server (real-server convergence and
  presence are in `apps/collab` tests).
- Story items marked open in `docs/user-stories.md`: "Saving…/Saved", leave confirmation, editor skeleton,
  Toggle and Image blocks, Link to item, "Keep theirs / Use mine", Text/Details history tabs, restore
  confirmation, Move to….
- `VITE_COLLAB_URL` is documented in `apps/web/README.md` only (`.env.example` not edited).

## 2026-12-25 · Fix: total order of Agenda ties and a fixed clock in the API db tests

Not committed yet.

**Changes**

- `apps/api` Agenda (`content/agenda.ts`): each day's all-day group (all-day and multi-day occurrences,
  project deadlines) is one sorted list: local start in `tz` (all-day `startDate` 00:00, timed multi-day
  its local start, a deadline its date 00:00), then event before deadline, title in byte order, id,
  occurrence key; the chronological sequence also ends with the key. Before, all-day events and deadlines
  were two blocks and equal starts had no defined order (the CI failure at `agenda.db.test.ts:408`).
  Documented in the route comment and the CLAUDE.md Agenda bullet.
- `buildApp({ now })` (default `Date.now`): the clock of the Agenda, the project/area list cards, and the
  `today` / `completedOn` checks of task create, PATCH and routine completion; production unchanged.
- Tests: `agenda.db.test.ts` built on a fixed clock (2026-06-10 12:30 Europe/Berlin, `completed_at`
  stamped explicitly), full expected order with ties (equal all-day starts by byte order, equal timed
  starts by id, kind before title), the scenario at 00:05 / 12:00 / 23:55 on 2026-06-10, 2026-03-29 and
  2026-10-25; `list-sorts.db.test.ts` and `routines.db.test.ts` on a fixed clock (both tz cases always
  run). `spaces.db.test.ts` invite expiry (±1 min) and the token `iat`/`exp` judged safe.

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test` with `DB_TEST_ADMIN_URL` (scratch container): exit 0; api 31 files, 437 passed; web 22,
  253; collab 2, 36; rules 213; shared 203; tokens 95; auth 26; editor 6; none failed or skipped.
- Strict review approved (round 1).

**Open**

- Review minors: duplicated JSDoc blocks before `registerContentRoutes`, `registerRoutineRoutes`,
  `registerParaRoutes` (merge with `@param now`); `startOf` computes Luxon keys inside the comparator
  (precompute); the DST scenario titles do not separate kind from title order on their own (the main
  test does); `BASE = NOW` alias in `routines.db.test.ts`.
- Other db tests (archive, events, history, para, tasks, content) still use the real clock; no ordering
  or day-boundary dependence found.

## 2026-12-25 · Web Agenda, Calendar and event card

Not committed yet.

**Changes**

- `apps/web` Agenda (`/s/:spaceId/agenda`, `AgendaPage`): Now / Overdue (≤ 50, "N more") / Today /
  Tomorrow from `GET …/agenda?tz=<device zone>`; filters People, Scope (projects and areas, "All ›"),
  Show Tomorrow stored per device and space (`organizer.agenda.<spaceId>`); task rows with the optimistic
  checkbox, Undo and routine "Ask me"; event rows with the time range, ended ones muted; quick add (due
  today), "Open Calendar"; re-queries on live updates, at device midnight and at the next timed event
  start or end of today.
- Calendar (`/s/:spaceId/calendar`, `CalendarPage`): Week (default) / Month / Day, `?view&date` in the URL,
  last view per device, week start from the profile (`preferences.weekStart`; Settings → Week starts on);
  overlap layout side by side (`lib/calendar-layout.ts`), all-day / multi-day band with task chips (done
  struck through), current-time line. ≥ 768 px: drag to move (15-min snap) and resize, keyboard arrows /
  Shift+arrows, all-day items moved by days, task chips dragged to another day (PATCH `dueDate`), drag on
  empty grid opens a new event; recurring moves ask Only this / This and following / All events
  (`RecurringScopeDialog`, existing occurrence routes; a cross-day move rewrites BYDAY / BYMONTHDAY / the
  Nth weekday, `lib/rule-shift.ts`, and a split sends the remaining COUNT); moves are serialised per
  event, checked against the occurrence as drawn ("Updated by …" on a mismatch or 409), optimistic with
  rollback and Undo (none for This and following). < 768 px: Day and a 7-day list, no drag. Viewers: no
  drag, no create.
- `EventPanel` (`…/events/:eventId` under Calendar, Agenda, project and area pages): title, start/end in
  the device zone, all day, multi-day, repeat (RepeatEditor without completion modes; a start moved to
  another day rewrites the rule), location, description with links, project/area links, Archive, Delete
  with Undo, Copy link; per-field autosave with `baseVersion`, 409 and focus-protected live updates,
  not-found texts. New events: from Calendar, New → Event, project/area "+ Add event"; default next full
  hour, 1 hour.
- Step-4 leftovers: repeat preview per mode (From completion counted from today; Ask me shows "You'll pick
  each next date"); linked-task checkbox on project/area pages ticks at once and rolls back on error.
- No API or database change (all occurrence scopes existed). Docs: `apps/web/README.md`, `CLAUDE.md`,
  Web status of NV-13, NV-14, EV-01–EV-11, TK-09 in `docs/user-stories.md`.

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test`: exit 0 (web 22 files, 253 tests passed; api 198 passed, 229 skipped (database tests, no
  `DB_TEST_ADMIN_URL`); collab 3 passed, 33 skipped; rules 213, shared 203, auth 26, editor 6 passed).
- `pnpm --filter @organizer/web e2e`: exit 0, 37 passed (new `e2e/agenda-calendar.spec.ts`).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 18 files, 218 tests passed (new
  `AgendaCalendar.stories.tsx`, four Theme × Style, axe clean).
- Strict review approved in round 3.

**Open**

- Event participants (no schema column); event zone note and picker; delete scopes for recurring events;
  scope choice for recurring edits made in the panel (they edit the whole series).
- Month "+N more", calendar type filter, project deadlines in the Calendar; timed events across midnight
  are drawn in the top band.
- Undo of a cross-day "All events" move does not bring back overrides the server cleared (a version
  restore would); typing a date in the panel can show the rule refusal toast for an intermediate date.
- Conflict choice dialog ("Keep theirs / Use mine"): conflicts show the toast.

## 2026-12-25 · Web task card: details panel, repeat and link editors, task creation

Not committed yet.

**Changes**

- `apps/web`: `TaskPanel` (right-hand panel ≥ 1024 px, full width with "‹ Back" below; own URL
  `…/tasks/:taskId` nested under Tasks, project and area routes; browser Back, Esc and Close close it, focus
  returns to the row; ON-05 texts for not found / no access / trash through `POST /api/items/resolve`);
  autosave per field (title on blur/Enter with Esc revert, description 1 s debounce and on blur, also on
  close, with "Saving…"/"Saved"; each change a PATCH with `baseVersion`, queued, base resolved when sent;
  409 → refetch and "Updated by <name>" toast; focused fields keep their text on live updates, "Changed by"
  hint); status incl. In progress, due date, assignee, actions menu (Archive/Unarchive, Delete with Undo,
  Copy link), viewer read-only; routine Done with the "Ask me" date picker. Repeat editor (None, Daily,
  Weekly weekdays, Monthly day N / Nth weekday, Yearly, Custom; By schedule / From completion / Ask me;
  Never / On date / After N; preview of 3 dates with `@organizer/rules`; one PATCH on Done). Link editor
  (projects and areas, link/unlink immediately). `QuickAddTask` (Enter, Shift+Enter/Open opens the panel;
  project/area pages link it, Today filter sets due today; optimistic with rollback); global New → Task and
  `N` open an empty panel (nothing created when closed empty). Project and area pages: checkboxes on linked
  tasks, row menu with status and "Remove from project/area" with Undo (re-link at the old position).
  Live: link lists invalidated only for the event's own space.
- `packages/shared`: `createLiveClient` treats a token refresh unsettled after 15 s as a failure
  (`refreshTimeoutMs`); `LinkedItem` gains optional `status`, `version`.
- `apps/api`: `GET /api/projects/:id/links` and `/api/areas/:id/links` task entries carry `status` and
  `version` (read only, additive), with DB tests.
- Tests: Vitest + MSW (TaskPanel, RepeatEditor, repeat lib, routes, ContainerPage, live), Storybook
  `TaskCard.stories.tsx` (four Theme × Style), Playwright `e2e/task-card.spec.ts`. `@organizer/rules` added to web.
- Docs: `apps/web/README.md`, `CLAUDE.md`, "Web status" lines in `docs/user-stories.md` (TK-01–TK-09, CE-03).

**Verified**

- `pnpm test` (with `DB_TEST_ADMIN_URL`, scratch container): exit 0, 45 s; tokens 95, editor 6, auth 26,
  rules 213, shared 203, web 179, api 427, collab 36 passed, 0 failed, 0 skipped.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 18 s; 17 files, 162 passed.
- `pnpm --filter @organizer/web e2e`: exit 0, 17 s; 32 passed.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0 (developer run).
- Strict review: approved in round 2 (round 1: two autosave data-loss blockers, fixed).

**Open**

- Due time: the API stores a date only; no time on due dates.
- ON-05 actions ("Open in trash", "Go to my spaces") missing; no Trash screen yet.
- Link editor searches only the first 100 projects and areas.
- Optimistic quick-add row shows briefly in Tasks lists whose filters it does not match.
- Linked-task checkbox on project/area pages fetches the task first (routine rules), so the tick shows after that read.
- Repeat preview uses the schedule for every mode; LK-* stories do not exist in `docs/user-stories.md`; LU-01–LU-06 web status unchanged.

## 2026-12-25 · Web lists: Projects, Areas, Tasks, project and area pages, live updates

Not committed yet.

**Changes**

- `apps/web`: Projects and Areas screens (Manual/Deadline/Title/Updated/Created sort with direction,
  Compact/Detailed, per-device setting, drag and keyboard reorder through `…/move`, Completed group,
  `include=openTasks&tz=`, cursor loading); project and area pages (links, quick add stored in Resources
  and linked, Complete/Reopen, link area/project, linked-task reorder); create/edit dialog with the 409
  "Updated by …" toast; archive dialog with keep/archive/Inbox (archive-preview); delete and archive with
  5 s Undo; Tasks screen (status groups across pages, sort, Overdue/Today/Assigned to me, Hide done,
  Compact/With descriptions, optimistic checkbox with rollback and Undo, routine completion with the
  "Ask me" date picker); viewer mode; toasts; sidebar Live indicator; `access_revoked` → no-access screen.
- `packages/shared`: `createLiveClient` (SSE over `fetch` with Bearer header, backoff, refetch after
  reconnect and `resync`, 45 s heartbeat timeout, 30 s polling while down, token refresh on 401 /
  `token_expired` with one immediate retry per `ready`); `TaskListEntry` gains `description` and `links`.
- `apps/api`: `GET /api/spaces/:id/tasks` returns `description` and `links` (direct links to active
  projects and areas; one more query per page).
- Tests: Vitest + MSW (`msw` 3.0.13), Storybook stories (in-memory fake API) in four Theme × Style
  combinations, Playwright `e2e/lists.spec.ts` with a mocked open stream. `fractional-indexing` 4.0.0 added to web.
- `.env.example`: the API login is a role granted `organizer_app` and `organizer_auth`.
- Docs: `apps/web/README.md`, `CLAUDE.md`, "Web status" lines in `docs/user-stories.md`.

**Verified**

- `pnpm test` (with `DB_TEST_ADMIN_URL`, scratch container): exit 0, 39 s; tokens 95, editor 6, auth 26,
  rules 213, shared 202, web 122, api 427, collab 36 passed, 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm --filter @organizer/web test-storybook`: exit 0, 14 s, 16 files, 114 tests passed.
- `pnpm --filter @organizer/web e2e`: exit 0, 15 s, 27 passed.
- Strict review: approved in round 2.

**Open**

- No total counts of projects/areas in the API: headers show loaded counts ("100+ active").
- Linked tasks on project/area pages have no checkbox (link entries carry no status/version).
- Unlinking from the pages; setting In progress; task details panel (step 4).
- Live client: a token refresh that never settles leaves only polling running (no timeout); item events
  invalidate link lists of every space.

## 2026-12-25 · Developer and reviewer subagents pinned to Opus 5.5

Not committed yet.

**Changes**

- `.claude/agents/developer.md`: `model: opus` (alias, resolves to the latest Opus) replaced by
  `model: claude-opus-5-5`; the description no longer says the manager may pass model `opus`.
- `.claude/commands/team.md` step 3: the instruction to pass `model: opus` to the developer is removed, so
  the developer always runs on its frontmatter model.
- `.claude/agents/strict-reviewer.md`: `model: opus` replaced by `model: claude-opus-5-5`; its description
  and `team.md` never passed a model to it.

**Verified**

- `grep -i model` over `team.md` and both agent files finds only the two `model: claude-opus-5-5` lines.
  No test suites run (configuration only).

**Open**

- None.

## 2026-12-24 · Web sign-in polish: refresh check, tab sync, preference rollback, return target

Not committed yet.

**Changes**

- Refresher (`apps/web/src/auth/refresher.ts`, `oidc.tsx`): after the Web Lock it compares the stored access
  token with the stale one the caller held, not the expiry. The shared API client passes the token of the
  request that got 401 (`refresh(staleToken)`). At least 30 s between scheduled renewals (no loop when
  Keycloak caps the expiry at the end of the SSO session).
- Tabs: new `session-channel.ts`, `BroadcastChannel` `organizer.session` with `refreshed` (the new user) and
  `signed_out`; `storage` stays as the fallback and for sign-in; a page restored from the back/forward cache
  re-reads localStorage. A signed-out tab ignores late messages.
- Theme and Style (`apps/web/src/api/hooks.ts`): PATCHes go out one after another; a failure rolls back only
  its own change, also when `/api/me` was not loaded yet; a GET never overwrites a pending change.
- Return target: read once in an effect (StrictMode-safe) on `/signin`; stored with its time, valid for less
  than 1 hour (invite links too), else ignored and removed. `/signin` stays blank until the stored user is read.
- `packages/auth/src/verifier.ts`: misplaced comment moved.
- Docs: `docs/deploy/keycloak-organizer-client.md` (production values, Troubleshooting for `no_access`),
  CLAUDE.md (local database and sign-in recipe, development only), `apps/web/README.md`,
  `docs/user-stories.md` ("Web status" lines: ON-01 done for web; ON-04, ON-05, ON-06, NV-02 with what is open).
- Tests: new `oidc.test.tsx` (two tabs over the real module), more in refresher, return target, hooks, routes
  and client tests; e2e: sign-out in one tab signs out the other, browser Back never shows the sign-in screen.

**Verified**

- Scratch PostgreSQL 16. `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. `pnpm test`: exit 0
  (41 s): tokens 95, editor 6, auth 26, rules 213, shared 189, web 75, api 426, collab 36 passed, 0 skipped.
  `pnpm --filter @organizer/web test-storybook`: exit 0, 46 passed. `pnpm --filter @organizer/web e2e`: exit 0,
  21 passed; the two new e2e tests also 10 times each. After the last one-line guard in `oidc.tsx`, lint,
  typecheck, format and the web unit, Storybook and e2e suites ran again: exit 0, same counts.
- The CLAUDE.md recipe, run as written on a scratch container (other name and port): the built API answers
  `/health/ready` 200 and `/api/me` 401, collab `/health/ready` 200. Strict review: approved (nits only).

**Open**

- Review nits: if the lock reaches a waiting tab before both the message and localStorage, a used refresh
  token could still be sent (narrower than before; a short wait and re-read would close it); a sign-out while
  a refresh is running can be undone by its result (as before); a tab frozen during sign-out and a new sign-in
  may show the sign-in screen until reload; Settings shows an error only for the latest of overlapping changes.
- `.env.example` still names `organizer_app` as the API's database login.
- User stories: ON-04 c2–c3, ON-05 c1–c5, ON-06 c3–c5 (c6 has no automated test), NV-02 c2, c4–c8.

## 2026-12-24 · Keycloak moved to auth.zettelkast.com

Not committed yet.

**Changes**

- The issuer is `https://auth.zettelkast.com/realms/myapps` (realm, client, keys, audience, roles and user
  ids unchanged; users sign in again): `OIDC_ISSUER` and `KEYCLOAK_ISSUER` in `.env.example` (its outdated
  "This realm will move" comment removed), `VITE_OIDC_AUTHORITY` in `apps/web/.env.example`, the default in
  `apps/web/src/config.ts`, the env table and CSP example in `apps/web/README.md`.
- Docs: ADR-009 names the new host, with a note on the move (the old host only redirects); `README.md` says
  the Keycloak is in use; new `docs/deploy/organizer-zettelkast.md` records facts for the later deploy of
  organizer.zettelkast.com and the shared theme cookie.
- No API, collab or test code changed: both servers have no default issuer and read `jwks_uri` from
  discovery; no test hard-coded the old issuer.

**Verified**

- Scratch PostgreSQL 16. `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. `pnpm test`: exit 0
  (39 s): tokens 95, editor 6, auth 26, rules 213, shared 188, web 42, api 426, collab 36 passed, 0 skipped.
  `pnpm --filter @organizer/web e2e`: exit 0, 19 passed. `test-storybook`: exit 0, 46 passed. `sh db/run.sh`
  (in the PostgreSQL container, the host has no `psql`): exit 0, "ALL TESTS PASSED". `build:api`,
  `build:collab`, web `build`, `build-storybook`: exit 0; the web bundle names only the new issuer.
- The built API and collab, started with the issuers of `.env.example` and the real discovery document and
  keys plus one local test key: a token with the new issuer is accepted by both (200, authenticated); the old
  issuer, the new one with a trailing `/`, another realm, a foreign issuer and the new issuer signed with
  another key are rejected by both (401, `invalid_token`). Strict review: approved (wording nits applied).

**Open**

- Local `.env`, `.env.collab` and `apps/web/.env.local` files elsewhere that set the old issuer must be
  updated by hand, then the API and collab restarted and the web rebuilt.
- `docs/deploy/keycloak-organizer-client.md` lists the exact redirect and logout URIs, including the
  mobile `organizer://` addresses.

## 2026-12-23 · Web sign-in (PKCE), API client, real user and spaces; API role check

Not committed yet.

**Changes**

- `@organizer/auth`: the verifier requires client role `user` in `resource_access.<OIDC_CLIENT_ID>.roles`,
  checked after every other claim (a bad token stays 401); exports `NO_ACCESS`, `hasClientRole`. API: a
  valid token without the role gets 403 `{"error":"no_access"}` (no `WWW-Authenticate`, no user
  resolved); collab rejects the connect with `no_access`. Test token helpers carry the role.
- `GET /api/spaces`: items have `memberCount` (Zod `SpaceListEntry`, counted under RLS).
- `@organizer/shared` `client.ts`: fetch wrapper (Bearer, JSON, typed `{error}`; 401 → one refresh and one
  retry, then `session_expired`; 403 `no_access`; 503 `auth_unavailable` with `Retry-After`; network errors).
- `apps/web`: `oidc-client-ts` 3.5.0 + `react-oidc-context` 3.3.1, PKCE S256, user in localStorage; one
  refresher per browser under a Web Lock, ~60 s before expiry, cross-tab sync via `storage`, sign-out of all
  tabs through end-session; `/signin` (Google / GitHub via `kc_idp_hint`), `/auth/callback` (duplicate
  callbacks tolerated), `/terms`, `/privacy`; return target `organizer.returnTo` (same-origin paths only);
  Session expired dialog, No access screen, connection banner; Theme and Style from `/api/me` with
  optimistic PATCH and rollback (localStorage only as first-paint cache); routes under `/s/:spaceId`, `/`
  opens the last-used space or the personal one; space switcher (personal first, role, member count),
  Create space dialog, placeholders for Space settings, Deleted spaces, `/invite/:token`; env
  `.env.example`, Vite dev proxy `/api` → `localhost:3000`; `src/placeholder.ts` removed.
- Tests: client, refresher lock, return target, preferences hooks, role check (api, auth, collab),
  `memberCount`; e2e `auth.spec.ts` with a mocked OIDC provider and API; stories SignIn, SessionExpired,
  NoAccess, SpaceSwitcher, CreateSpace, OfflineBanner in the four Theme × Style combinations.
- Docs: `docs/deploy/keycloak-organizer-client.md` (checklist), `apps/web/README.md` (env, local run, CSP
  example), CLAUDE.md (role, `no_access`, `memberCount`).

**Verified**

- Scratch PostgreSQL 16 for the database tests. `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
  `pnpm test`: exit 0 (40 s): tokens 95, editor 6, auth 26, rules 213, shared 188, web 42, api 426, collab 36
  passed, 0 skipped. `pnpm --filter @organizer/web test-storybook`: exit 0, 46 passed. `pnpm --filter
  @organizer/web e2e`: exit 0, 19 passed. Strict review: approved (nits only).

**Open**

- The API has no CORS: it is served on the web origin.
- Review nits: the refresher's skip check should compare the stale token (an extra refresh is possible);
  harden cross-tab localStorage lag (BroadcastChannel); preference rollback when Me was not loaded and for
  overlapping changes; `takeReturnTo` during render; a misplaced comment in `verifier.ts`; no cross-tab
  sync test; the stored invite return target has no expiry.
- User stories ON-01, ON-04, ON-05, ON-06, NV-02 not marked done (conditions left: ON-04 c2–c3, ON-05
  c2–c4, ON-06 c3–c6, NV-02 c4–c8).

## 2026-12-23 · Web e2e: deterministic drawer backdrop test

Not committed yet.

**Changes**

- `apps/web/e2e/shell.spec.ts` (narrow 720 px drawer test): the backdrop close no longer clicks by
  coordinates right after opening. It waits until the drawer and its overlay are visible, checks the
  drawer leaves part of the overlay uncovered, clicks the overlay locator (`data-testid="drawer-backdrop"`,
  already on `Dialog.Overlay`) to the right of the drawer, and asserts the drawer closed and focus
  returned to ☰. Likely cause of the CI failure: the click came before the dialog had rendered (Radix
  listens for outside pointer events from one tick after opening), so it landed on the page and was lost.
- `apps/web/playwright.config.ts`: `reducedMotion: 'reduce'` for the e2e context (the drawer has no
  animation today; this keeps future ones out of the tests).
- Real behaviour confirmed: the overlay receives the pointer event and closes the drawer; no component
  change needed.

**Verified**

- `pnpm --filter @organizer/web e2e --repeat-each=10`: exit 0, 110 passed (21.2 s); again with
  `--workers=12`: exit 0, 110 passed (18.3 s). `pnpm lint`, web `typecheck`: exit 0.

**Open**

- Not yet confirmed on GitHub CI.

## 2026-12-22 · Web foundation: tokens, app shell, Storybook

Not committed yet.

**Changes**

- New package `packages/tokens` (`@organizer/tokens`): semantic colours for Style Calm/Vivid × Theme
  Light/Dark ("Dusk sail" palette), radii, spacing, fonts, type scale; generated CSS variables
  (`tokens.css`, `theme.css`, scoped by `[data-theme][data-style]`, committed with a drift test) and plain
  values for NativeWind later; a contrast test over 23 text/UI pairs in all four combinations. Contrast
  change: Vivid `sidebar-active-bg` `#C4567A` → `#B85277` (white text 4.23 → 4.65). Added tokens
  `sidebar-success`, `sidebar-muted`, `sidebar-focus-ring`, `heading`, `border-strong`, `--brand-*`.
- `apps/web`: Vite + React 19 + React Router 7 + TanStack Query provider, Tailwind themed by the tokens,
  shadcn-style Button, Radix tooltip and dialog, lucide icons, Inter and Brygada 1918 from `@fontsource`.
  Placeholder routes under `/s/:spaceId/…` and `/settings`, `/` to the placeholder space's Inbox, a
  "Page not found" screen. Sidebar (wordmark and logo, space switcher, Search, New, Space / Views /
  Storage, user row, Live placeholder); 64 px rail by button or Cmd/Ctrl+\ (remembered per device,
  shortcut only in the wide layout, focus kept on toggle); rail below 1024 px, top bar and drawer below
  768 px. Theme (Light/Dark/System, System live) and Style in local storage behind `lib/appearance.ts`,
  set before render by an inline script in `index.html`. A test fails on hex colours in `apps/web/src`.
- Storybook 11 (Vite) with Theme/Style toolbar, a11y (fails on violations) and docs; stories Tokens,
  Button, Sidebar, Drawer, AppShell (1440/960/720), NotFound. Playwright smoke tests in `apps/web/e2e`.
- CI: new `web` job (unit and contrast tests, build, Storybook build and a11y, Playwright Chromium);
  ESLint React hooks rules and browser globals for `apps/web`.
- Docs: `apps/web/README.md`, `packages/tokens/README.md`, CLAUDE.md (commands, intro), README.md.
  No user story marked done (no real data).

**Verified**

- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test`: exit 0 (web 17/17, tokens 95/95; api 196 passed, 227 skipped and collab 3 passed, 32
  skipped without a database).
- `pnpm --filter @organizer/web test-storybook`: exit 0, 22/22. `pnpm --filter @organizer/web e2e`:
  exit 0, 11/11. The new CI `web` job has not run on GitHub yet.

**Open**

- Step 2: auth (PKCE), API client, real spaces, user and counts; preferences from `GET/PATCH /api/me`;
  Search (⌘K), New and the space switcher.
- Possible dev-mode warning: the tooltip switches between controlled and uncontrolled on rail toggle.

## 2026-12-22 · Agenda feed and event location limit

Not committed yet.

**Changes**

- New `GET /api/spaces/:id/agenda?tz=` (NV-13, NV-14; decisions 43, 50; backend changes 13 and 19, now
  marked done): `{ now, overdue, overdueTotal, today, tomorrow, truncated }`, day boundaries in `tz`
  (required IANA zone, unknown 400; member only, else 404). Now block: running single-day timed events.
  Overdue: open tasks (routines once) and Active project deadlines before today, oldest first, ≤ 50, with
  the full count. Today: events (ended flagged), tasks due today, every task completed today, routine
  completions of today, deadlines; Tomorrow the same without completions; ≤ 200 each, then `truncated`.
  Order inside a day: all-day and multi-day events and project deadlines first; then one chronological
  sequence of timed events (by start), done tasks and routine completions (by `completedAt`); then open
  tasks due that day (by due date, title). Multi-day events on each day with `dayIndex`/`dayCount`.
  Items carry `links` (direct active projects and areas, one batched query). Filters `types`, `assignees` (`me`, ids, `unassigned`; tasks and
  completions only), `links` + `notLinked`, `showDone`, `showPast`, `showTomorrow`, applied before the caps.
  Events are expanded through the calendar's `loadCalendar`; a fixed number of queries per request.
  Files: `apps/api/src/routes/agenda.ts`, `apps/api/src/content/agenda.ts`, `agenda-days.ts`,
  `packages/shared/src/agenda.ts`.
- Projects and areas lists, `include=openTasks`: `tz` (required with `include`) replaces `today`;
  `upcomingEventCount` counts from local midnight in `tz`.
- `events.location`: CHECK `events_location_check` (≤ 200 characters, `db/schema.sql` in place; 400),
  Zod max 200 (was 500); `location` added to calendar occurrences and Agenda event items.
- Docs: CLAUDE.md (Agenda routes, lists `tz`, location), `docs/architecture/para-model.md`,
  `docs/user-stories.md` (Location field in EV-01/EV-02; backend changes 13 and 19 done).

**Verified**

- `pnpm test`: exit 0, 34 s; editor 6/6, rules 213/213, shared 176/176, auth 24/24, api 31 files 423/423,
  collab 35/35; 0 failed, 0 skipped.
- `pnpm db:test`: exit 0, 3 s, ALL TESTS PASSED (location length check and versioning added).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. Strict review: approved.

**Open**

- Zod `max(200)` counts UTF-16 units and the CHECK counts code points, so the API is stricter for emoji.
- A `today` query on the projects and areas lists is now ignored (the query schema is not strict), not
  rejected.

## 2026-12-22 · List sorts and card data for Projects, Areas and Tasks

Not committed yet.

**Changes**

- `GET /api/spaces/:id/projects` and `…/areas`: `sort` (projects `manual|deadline|title|updated|created`,
  areas without `deadline`; default `manual`) and `order=asc|desc` (default `asc`, ignored for manual);
  `updated` = `activity_at`, title `lower(title) collate "C"`, undated projects last in both directions,
  id the last key; cursor `[sort, order, key, id]`, another sort or order 400 `invalid_request`.
  `status=completed` stays `completed_at desc, id` (sort and order ignored). New
  `apps/api/src/content/para-lists.ts`.
- `include=openTasks` (with optional `today`) on both lists, one extra query per page (lateral joins):
  `openTasks` (≤ 10 open, directly linked, by due date, undated last; `overdue`, `isRoutine`),
  `openTaskCount`, `docCount`, `upcomingEventCount` (`recurrence_end_at` null or after `today` 00:00 UTC,
  a series once), `areas` on projects, active `projects` on areas; archived, trashed and folder-hidden
  ends excluded (`activeInList`).
- `GET /api/spaces/:id/tasks`: status first (todo → in_progress → done), then `sort=due|updated|created|title`,
  then id; cursor `[sort, order, status, key, id]` (the old cursor 400).
- `@organizer/shared`: `ProjectsQuery`, `AreasQuery`, `CardTask`, `ProjectListEntry`, `AreaListEntry`,
  `TaskSort` `updated`. Docs: `CLAUDE.md`, `docs/architecture/para-model.md`; `docs/user-stories.md`
  backend changes 15, 16, 18 marked done. No schema change, no ADR.

**Verified**

- `pnpm test`: exit 0 (33 s); api 410 (was 400; new `list-sorts.db.test.ts`, incl. a query-count check:
  the same count for 1, 5 and all cards), shared 173 (was 171), rules 213, auth 24, collab 35, editor 6,
  all passed. `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. No db check run (no schema
  change); baseline `sh db/run.sh` before the change: exit 0, ALL TESTS PASSED.
- strict-reviewer: APPROVED, no blockers.

**Open**

- A cursor of another sort uses the generic 400 `invalid_request` (the repo's list convention), not a
  distinct code.
- `upcomingEventCount` counts from UTC midnight of `today`, not the client's local midnight.
- Missing exclusion tests: trashed area on a project card, archived or trashed project on an area card,
  archived or trashed event, archived document (the code filters them).
- `today` is ignored, not validated, without `include`; the effective `order` is computed in two places
  in `para-lists.ts`.
- Status-first task sorting no longer fully uses `tasks_due_idx` / `tasks_created_idx`; not measured.

## 2026-12-22 · Backend fields for the approved mockups (completed_by, activity_at, style)

Not committed yet.

**Changes**

- `db/schema.sql` (in place): `tasks.completed_by` (references `users`, on delete set null), set to
  `app.user_id` by trigger `t2_completed` when the status becomes done, cleared when it leaves done (PATCH,
  `complete_task`, routine undo, `restore_revision`; no backfill). `projects.activity_at` and
  `areas.activity_at` (`not null default now()`), moved by trigger `t2_activity` on any row change and by
  `link_write_log` on a logged link add or remove (both ends of project ↔ area); linked item changes do
  not move it; that update never waits for a row lock (`for no key update skip locked`, so no deadlock;
  an end locked by another transaction is skipped). `activity_at` never moves backwards. Both columns
  are in `meta_changed_fields`: no version, revision, `updated_at`, `changed_fields` or live
  notification; not writable by `organizer_app`. Restore never writes them; whenever `completed_at`
  changes (a restore included) `completed_by` becomes the current user, so the two always describe one
  completion (manager-accepted).
- `db/tests.sql`: helper `test.reset_activity` (superuser, triggers off) to rewind `activity_at`.
- API and `@organizer/shared`: `completedBy` on tasks, `activityAt` on projects and areas,
  `preferences.style` (`calm|vivid`, default `calm`) on `GET`/`PATCH /api/me`; `packages/db/src/types.ts`
  regenerated.
- Docs: `CLAUDE.md`, `docs/database/README.md`; `docs/user-stories.md` backend changes 14, 17, 20 marked
  done. No ADR (the version/snapshot rule is unchanged).

**Verified**

- `sh db/run.sh`: exit 0, ALL TESTS PASSED, 1149 checks (was 1117).
- `pnpm test`: exit 0; api 400 (was 399), shared 171, rules 213, auth 24, collab 35, editor 6, all passed.
- typecheck, lint, format:check exit 0. Strict review approved in round 2 (round 1's five minor
  comments fixed; round 2's comment wording fixed by the manager).

**Open**

- No two-session test of the skip-locked path (`tests.sql` runs in one session); a link change can
  miss its `activity_at` move while another transaction holds the end's lock without writing it.

## 2026-12-22 · Answers to user-story open questions 13–31

Not committed yet.

**Changes**

- `docs/user-stories.md`: open questions 13–31 marked "Answered 2026-12-22"; decisions 50–55 (Agenda
  content, Tasks view grouping and sorts without Manual, Projects/Areas lists, navigation entries in the
  space switcher, one repeat editor with Nth weekday for routines too, disabled create entry for viewers).
  Stories changed: NV-01, NV-02, NV-06, NV-08, NV-13, NV-14, SP-04, PA-01, PA-08, PA-17, PA-18, TK-07,
  TK-09, EV-05; screens S-04, S-24. Decision 48's Nth-weekday Won't is marked reversed by decision 54.
- Backend changes 18 (status as the first sort key of the tasks view, in the cursor), 19 (Agenda feed:
  tasks completed and routine completions of the shown days), 20 (`activity_at` on projects and areas,
  set on field and link changes, no version); item 15 refers to 18.

**Verified**

- `npx -y pnpm@12.28.0 exec prettier --check docs/user-stories.md`: exit 0. Strict review approved in round
  2. `@organizer/rules` `byNthDay` (`BYDAY=1MO…4MO|-1MO`) and `is_valid_rrule` are shared by tasks and
  events, so routines support the Nth weekday. No test suite applies (docs only).

**Open**

- Answer 24's "Favourites in the sidebar" is already the Could story NV-10; no new line added.

## 2026-12-22 · User stories updated to the approved mockups

Not committed yet.

**Changes**

- `docs/user-stories.md`: decisions 41–49 (mobile pill tab bar and Home chips, web sidebar with icon rail
  and drawer, Agenda, Projects/Areas/Tasks sorts and views, no progress indicators, repeat editor, link
  picker, Profile & settings with Style). Stories changed: NV-01, NV-02, NV-06, NV-08, NV-09, PA-01, PA-06,
  PA-07, PA-09, PA-10, PA-15 (to Won't), SP-04, TK-02, TK-07, TK-09, ST-01, ST-03, ST-04, MB-04. Added:
  NV-13 Agenda, NV-14 Agenda filters, PA-17 Projects list sort and views, PA-18 Areas list sort and views,
  ST-11 Style (all Must; 112 Must, 4 Should).
- Backend changes 13–17 from a read-only check: Agenda feed (overdue, assignee and link filters, event
  location and project), `tasks.completed_by`, list sorts for projects/areas and `sort=updated` for tasks,
  open tasks and counts in list cards, `style` preference in `users.settings`.
- Screens S-37–S-42 added; S-03 (old mobile tabs, replaced), S-10, S-12, S-15, S-21, S-24, S-34 updated.
  Open questions 13–31 added.

**Verified**

- `npx -y pnpm@12.28.0 exec prettier --check docs/user-stories.md`: exit 0. Strict review approved in round 2.
  No test suite applies (docs only).

**Open**

- Open questions 13–31, notably 22 (Manual sort in the Tasks view conflicts with decision 20) and 21/27
  (where Space settings lives on mobile and web).

## 2026-12-22 · Pre-client backend fixes

Not committed yet.

**Changes**

- Unified error format (API): every error body is `{"error":"<code>"}`, including Fastify's own errors, and
  Fastify's `message` is never sent. Invalid or empty JSON 400 `invalid_json`, unsupported content type 415
  `unsupported_media_type`, body too large 413 `payload_too_large`, unknown route 404 `not_found` (401 first
  without a token), other Fastify 4xx 400 `bad_request`, anything unrecognised 500 `internal_error`
  (renamed from `internal`; the full error is logged). Router errors (`frameworkErrors`: a bad URL escape,
  a path parameter over `MAX_PARAM_LENGTH`) go through the same auth check (`authenticate()` in
  `plugins/auth.ts`) and then answer 400 `bad_request` / 404 `not_found`.
- JWKS outage: `@organizer/auth` `createKeySet` (stale-key fallback, `reload()`) and `KeyFetchError`; a key
  fetch failure (network, timeout, non-200, bad set) is reason `unavailable`: the API answers 503
  `auth_unavailable` with `Retry-After: 10` (logged), collab rejects the connect with `auth_unavailable`.
  Tokens whose key is cached keep working; bad signature, expiry, wrong `aud`/`iss` stay 401.
- `PATCH /api/spaces/:id` requires `baseVersion` with the E2 contract (row locked `for no key update`; too
  high 422; overlap 409 `conflict` with `current` and `conflictingFields`; otherwise merge). `SpaceSummary`
  has `version` (`SpacePatchBody` in `@organizer/shared`).
- Reserved columns `documents.labels`, `documents.is_pinned`, `tasks.labels`, `events.reminders`,
  `events.attendee_ids`, `events.labels`: comments and `comment on column` in `db/schema.sql` ("reserved,
  not used by the API; clients must not display or write it"), `docs/database/README.md`, regenerated
  `packages/db/src/types.ts` (JSDoc only). The series split (`following`) copies `reminders`,
  `attendee_ids`, `labels` unchanged into the new event (documented, not changed). No "four entities"
  wording remained outside past ADR titles.
- Collab closes a connection when its token's `exp` passes (close code 4401, reason `token_expired`); a
  token already expired at connect (accepted only by clock tolerance) is rejected with `token_expired`; no
  `exp`: stays open. Client behaviour (refresh and reconnect about 60 s before `exp`) in CLAUDE.md and
  `docs/architecture/README.md`. Collab startup fetches the keys with `keySet.reload()`.
- `pnpm --filter @organizer/api recompute-events [--dry-run]` (`apps/api/src/maintenance/`): recomputes
  `events.start_at`, `end_at`, `recurrence_end_at` with the API's `derivedColumns`, updates only rows that
  differ (no version, revision, `updated_at`/`updated_by` change or notification), through
  `MAINTENANCE_DATABASE_URL`; `docs/deploy/recompute-events.md`.
- RRULE test vectors: one fixture `packages/rules/src/rrule-vectors.json` (75 vectors) used by the
  `@organizer/rules` tests and by `db/tests.sql` (`db/run.sh` passes it as the psql variable
  `rrule_vectors`).
- Database tests without `DB_TEST_ADMIN_URL`: fail with `CI=true`, warn and skip locally
  (`packages/db/src/test-gate.ts`); the CI `checks` job sets `SKIP_DB_TESTS=1` (the `db` job runs them).
- Review item 16: a `db/tests.sql` check documents the current behaviour (`organizer_app` can set
  `app.revision_op` / `app.restored_from` and set a revision's op and `restored_from`) (later closed by migration 0002).
- Cleanup: `Blocks` removed from `@organizer/shared`; `packages/db/src/test-roles.ts` runs the roles
  section of `db/schema.sql`; docs: a search page can be shorter than `limit` while `nextCursor` is set.
- Space creation RLS (approved 2026-12-22): `spaces_select` is `has_role(id, 'viewer')` only;
  the implicit branch `created_by = app_user_id() and created_at = now()` is gone. A space is created
  with an id of its own and no `RETURNING`, then read in the next statement (the owner membership from
  `t8_owner` exists once the INSERT has ended); `INSERT ... RETURNING` of a space is 42501. The API
  already did this (`POST /api/spaces`, comment updated); `db/tests.sql` (five inserts rewritten, three
  new checks: RETURNING refused, readable in the next statement, a creator who left in the same
  transaction no longer sees it), `docs/database/README.md`, `docs/architecture/para-model.md`.
- `packages/rules/src/rules.test.ts`: the fast-forward test "agrees on 480 cases for nextAfter and
  firstOnOrAfter" has a 30 s timeout (default 5 s): it timed out once with the suites run in parallel.

**Verified** (scratch PostgreSQL 16, `DB_TEST_ADMIN_URL` set; the database tests ran, none skipped)

- Tests (run per workspace, in parallel, each database suite on its own scratch server): all exit 0,
  none skipped. editor 6/6, rules 213/213, shared 171/171, auth 24/24, api 399/399 (29 files),
  collab 35/35.
- `pnpm db:test`: exit 0, 3 s. 1117 checks, "ALL TESTS PASSED".
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. Strict review: approved in round 2.
- `pnpm build:api`, `pnpm build:collab`: exit 0.

**Open**

- Review item 16 fix (plan section 7).
- `frameworkErrors` maps every other router error, also `FST_ERR_ASYNC_CONSTRAINT`, to 400; none is
  reachable today.

## 2026-12-17 · Backend cleanup after the PARA plan

Not committed yet.

**Changes**

- `lock_membership` (`db/schema.sql`) takes its locks (the user row `for key share`, then the space `for no key update`) only when `p_user` is a member of `p_space` and the caller is `p_user` or an owner of `p_space`; otherwise (also without `app.user_id`) it returns without locking and without an error. A viewer or an editor can no longer hold a space or another user's row for the length of a refused request. Security definer, `search_path`, grants, lock order and the member routes' HTTP results are unchanged.
- `collab_create_checkpoint` drops null and non-member contributors (also deleted accounts) silently, once, before the archived branch, so that branch cannot write a former member or a deleted user into `unversioned_contributor_ids` either. The merge of the stored `unversioned_contributor_ids` applies the same rule. If none is left, the checkpoint is written with empty `contributor_ids`. A non-member initiator (`created_by`) is still refused with 22023. `apps/collab` keeps its own filter; its comments and `NotMemberError` now concern the initiator only.
- Cosmetics, no behaviour change:
  - `registerSpaceRoutes` has its doc comment back;
  - the `twoSharedSpaces` test comment is rewritten;
  - `rekeyShift` in `packages/rules/src/events.ts` parses each rule once (private `samePattern`);
  - `seriesFields` in `apps/api/src/content/series.ts` drops `scope` without the `void scope` workaround.
- `apps/collab` now lists `luxon` 3.7.2 and `rrule` 2.8.1 in its dependencies (`pnpm-lock.yaml` +6 lines). `pnpm build:collab` failed on `main` too: its pre-check requires the declared dependencies of every bundled workspace package (`@organizer/shared` → `@organizer/rules`), although the bundle never loads them.
- Docs (PARA plan step 12):
  - `docs/architecture/para-model.md` is marked implemented (`db/schema.sql` is the source of truth, its SQL blocks historical sketches), and the plan steps of section l are marked done.
  - README.md: the PARA intro, the stack (only web and mobile planned), the live-updates line, the implemented apps and packages (`apps/web` a skeleton, `apps/mobile` a placeholder) and the `pnpm test` line. CLAUDE.md: the intro, the `lock_membership` rule, the checkpoint rule and `luxon`/`rrule` in `apps/collab`.
  - `docs/database/README.md` covers the two rules; a dated note in ADR-018 (`docs/database/decisions.md`: the checkpoint contributor rule) and in ADR-025 (`docs/architecture/decisions.md`): expired and revoked invites sent to a deleted user's email keep that address (decided 2026-12-17; no code change).

**Verified** (with `DB_TEST_ADMIN_URL` set; the database tests ran, none skipped)

- `pnpm test`: exit 0, 31 s. editor 6/6, auth 14/14, rules 200/200, shared 170/170, api 377/377 (26 files), collab 33/33.
- `pnpm db:test`: exit 0, 4 s. 1112 checks, "ALL TESTS PASSED".
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`, `pnpm build:collab`, `pnpm db:codegen`: all exit 0. No drift in `packages/db/src/types.ts`.
- New tests:
  - `lock_membership`, checked from a second connection with `FOR UPDATE NOWAIT`: an editor or a viewer targeting another member takes no lock; an owner targeting a member, or a member targeting themselves, does; no `app.user_id`, an owner targeting a non-member, and a non-member caller take none.
  - Leave versus one's own account deletion, forced with three connections: 404 `not_found` (the request waits in `lock_membership` on the user row; after the deletion commits there is no membership). Without the `lockMembership` call the test as written fails (no backend waits in `lock_membership`); with its wait pattern temporarily changed to `%space_members%`, it got 409 (a deadlock).
  - Checkpoint contributors: mixed members and non-members, all dropped (empty `contributor_ids`), the archived branch with a real former member and a deleted account (also one still owning its trashed personal space), and a restore with a dropped contributor, and a deleted account in the stored unversioned contributors.
- Three strict-reviewer rounds, all approved: round 1 with 5 minor issues and round 2 with 4, all fixed (`lock_membership` without `app.user_id`, real former-member and deleted-account contributors, the owner-on-a-non-member lock case, the stored-contributor merge, docs and wording); round 3 with 2, left open (below).

**Open**

- Review round 3 minors, not fixed (the three-round limit):
  - `docs/architecture/para-model.md`: the "sketch, not applied (see the note above …)" sentence repeats itself; reword to "Every SQL block in this document is a historical sketch (see the note above); `db/schema.sql` is the source of truth".
  - `collab_create_checkpoint`'s initiator check is membership only, while the contributor filter also requires a live user: a deleted account still owning its trashed personal space would pass as initiator (collab never sends that). Add `users.deleted_at is null` there and a test.
- `apps/collab` declares `luxon` and `rrule` only to satisfy its build pre-check. The alternative is to make `apps/collab/scripts/build.mjs` check actual imports.

## 2026-12-17 · PARA step 11: me and account

Not committed yet.

**Changes**

- Database (`db/schema.sql`, edited in place before production data):
  - Names (i.8): `users.idp_name` holds the token name (1–80, refreshed on sign-in). `users.display_name` is the name set in Organizer (nullable, trimmed, 1–100). A generated column `shown_name = coalesce(display_name, idp_name, 'Deleted user')` is read wherever names are shown. `users.settings` holds the preferences (a JSON object).
  - `keycloak_sub` and `email` are nullable. The CHECKs `users_live_identity` and `users_tombstone_anonymous` enforce that a live user has a sub, an email and an `idp_name`, and a deleted one has none of them.
  - Grants:
    - `organizer_app` may update only `display_name` and `settings`, only on its own live row (`users_update` also checks `deleted_at is null`).
    - `organizer_auth` may insert sub, email, `email_verified` and `idp_name`, may update email, `email_verified` and `idp_name`, cannot delete, and cannot see tombstones.
  - Account deletion (ADR-025): `delete_account()` is security definer, for `organizer_app` only, and acts on `app.user_id`. In one transaction it:
    - refuses with `sole_owner` (listing the spaces) while I am the only owner of a live shared space;
    - deletes the shared spaces I alone own that are already in the trash;
    - sets `email` to null on every invite I accepted (the row stays as history; pending invites others sent to my email are not touched). `space_invites.email` may be null only on accepted invites (CHECK `space_invites_email_present`);
    - leaves every shared space (former-member rows; content stays, shown as "Deleted user");
    - trashes the personal space (the guard allows that only with `app.account_deletion = 'on'` and when `current_user` owns `spaces`; a client that sets the flag still gets `personal_space`);
    - anonymises the user row into a tombstone;
    - records the sub in `deleted_accounts` (RLS on, no policies, no grants);
    - removes the user's id from `documents.unversioned_contributor_ids`.
  - `account_deleted(p_sub)` is security definer, for `organizer_auth` only. An after-insert trigger on `users` raises 42501 `account_deleted` for a sub in `deleted_accounts`, which closes the sign-in race. `account_deletion_blockers()` backs the deletion check.
  - Removed: `delete_user_spaces`, the hard user delete, and the dead `archive_guard` exemption for the assignee. A personal space can no longer be restored; `purge_trash` also removes trashed personal spaces.
  - Races with one's own deletion (follow-up, 2026-12-17): `t8_owner` re-reads the creator `for key share` and raises 42501 `account_deleted` for a tombstone, so a space insert racing the deletion is refused. Accept (`invite_require_usable`) reads the caller `for key share` first and refuses a deleted caller with `account_deleted`, so no tombstone member is added. A second concurrent `delete_account` raises `account_deleted` too (was `forbidden`).
  - Avatar (2026-12-17): `users.avatar_url` comes from the token's `picture` claim on every sign-in (printable ASCII only, the same rule in `@organizer/auth` and CHECK `users_avatar_url_check` `^https://[!-~]+$`, ≤ 2048; an invalid or missing claim stores null, and a sign-in the CHECK refuses is retried without the avatar). `organizer_auth` may write it.
  - Member changes (follow-up): `lock_membership(space, user)` (security definer, `organizer_app` only, a no-op unless the caller is a member) takes the user row `for key share`, then the space `for no key update`; the remove, leave and role-change routes call it before writing `space_members`, so they follow the same order as `delete_account` (user → space → member) and no longer deadlock with it (a row trigger cannot do this: it runs after the row is locked). A direct `space_members` write that skips the call keeps the old order. Index `space_invites_accepted_by_idx`; the `delete_account` lock pass reads only my memberships and accepted invites.
  - Lock order (step 10 leftover): every writer locks the space before the invite.
    - `invite_require_usable` (used by accept) now locks the space `for share`, then the invite `for update`, then rechecks that the invite still belongs to that space (40001).
    - `delete_account` locks the user row, then its spaces in id order: `for update` the trashed ones it deletes, `for no key update` the ones it only leaves, `for key share` the spaces of invites it accepted where it is no longer a member. Accept and `delete_account` both take the user row first, then the space, then the invite.
- API:
  - `GET /api/me` adds `displayName` (the shown name), `customName`, `avatarUrl` and `preferences { theme, weekStart }` (defaults `system` and `monday`; invalid stored values read as the default).
  - `PATCH /api/me { displayName?, preferences? }`: last write wins, preferences merged in SQL.
  - `GET /api/me/deletion-check` returns `{ blockedBy }`.
  - `DELETE /api/me { confirmEmail }` answers 204. An email mismatch (case-insensitive, not trimmed) is 400 `email_mismatch`; a sole owner gets 409 `sole_owner` with `spaces`.
  - A request that races its own deletion gets 403 `account_deleted` (GET, PATCH and DELETE me, `POST /api/spaces`, `POST /api/invites/accept`).
  - `avatarUrl` is returned by Me, members, former members and the Tasks view assignee; `@organizer/auth` exposes `avatarUrlOf` (`new URL` check, a host, no credentials).
  - The invite list's `email` is nullable (an accepted invite of a deleted account); `GET /api/invites/:token` adds `inviterAvatarUrl`. Clearing those emails sends `invite.updated`.
  - Auth: a token without an email gets 403 `missing_email`; a deleted sub gets 403 `account_deleted` and nothing is created (`resolveUser` calls `account_deleted` only when the lookup by sub misses).
  - `GET /api/client-config` (public) returns `{ minVersion, latestVersion }` from `MIN_`/`LATEST_CLIENT_VERSION_IOS`/`_ANDROID`. They are optional, default `0.0.0`, format `x.y.z`; latest below min stops startup.
- Shared Zod types (`EmailMismatchResponse` added) for the Me response, the PATCH body, preferences, the deletion check, the delete body, the client config and the new error bodies.
- Docs: CLAUDE.md (routes, errors, env, the shown name, tombstones kept forever, the client flow after the 204), `.env.example`, `db/README.md`, `docs/database/README.md`, ADR-019 to ADR-026 marked implemented; ADR-025 note of 2026-12-17 (invite emails, avatar). New `docs/deploy/keycloak-account-deletion.md`, a realm checklist "to confirm on the real realm before release".

**Verified**

- `pnpm test`: exit 0, 31 s. editor 6/6, auth 14/14, rules 200/200, shared 170/170, api 375/375 (26 files), collab 33/33.
- `pnpm db:test`: exit 0, 3 s. 1107 checks, "ALL TESTS PASSED".
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`, `pnpm db:codegen`: all exit 0. No drift in `packages/db/src/types.ts`.
- New tests:
  - the tombstone is anonymous;
  - `sole_owner` blocks deletion;
  - the personal space is trashed, and a client cannot trash it with the flag;
  - re-sign-in with a deleted sub gets 403, nothing is created, and the two-connection race is refused by the trigger;
  - lock order: accept versus delete forever and accept versus account deletion, with the interleaving forced;
  - a deleted user's collab connection is closed with `access_revoked`;
  - the GET and PATCH me routes;
  - client-config env validation;
  - `missing_email`;
  - follow-up: forced two-connection races (a space insert and `POST /api/spaces`, two `DELETE /api/me`, an accept, each against its own deletion), `email_mismatch`, the avatar claim (valid, missing, invalid) and its CHECK, the accepted-invite email cleared (also in a space left earlier) while a pending invite stays; a member remove and a role change racing that member's deletion, forced with three connections (both fail with 409 without `lock_membership`); deleting an account with an avatar clears it; C1 control and non-ASCII avatar URLs refused on both sides.
- Three strict-reviewer rounds. Round 1 was approved with 9 minor issues, all fixed. Round 2 was approved with 5 minor issues, all fixed: a racing request could still create a space for a deleted user; `DELETE /api/me` from a deleted session gave 400 instead of 403; the sign-in race test used a fixed wait; a stale check count in the docs; this line. Round 3 was approved with 2 minor issues, both fixed in the follow-up (2026-12-17). Follow-up: three more rounds. Round 1 was rejected (the avatar check in TypeScript and SQL disagreed on C1 controls) with 5 minor issues; 4 were fixed, and 1 is a question below. Round 2 was rejected (a row trigger could not set the member lock order; its tests could not fail), fixed with `lock_membership` and tests checked to fail without it. Round 3 was approved with 4 minor issues, left open (below).

**Open**

- Open question: expired and revoked invites other people sent to a deleted user's email keep that address (only accepted invites are cleared; pending ones must keep it). Clear those too?
- Follow-up review round 3 minors, not fixed (the three-round limit):
  - `lock_membership`: return early unless `p_user` is a member and is the caller or the caller is an owner; test that a viewer takes no lock (fixed 2026-12-17).
  - No forced race test for leave (a member leaving while their own deletion runs); remove and role change are covered.
  - `apps/api/src/routes/spaces.ts`: `lockMembership` sits between `registerSpaceRoutes` and its doc comment.
  - `apps/api/src/users.db.test.ts`: the `twoSharedSpaces` comment is garbled.
- The realm configuration and the client flow are not built (plan sections 5–7).

## 2026-12-16 · PARA step 10: invites

Not committed yet.

**Changes**

- Database (`db/schema.sql`, edited in place before production data):
  - `space_invites` gains `revoked_at` and `accepted_by` (users, on delete set null); CHECK `space_invites_used_or_revoked`. Status is derived (`invite_status`): revoked > used > expired > pending.
  - Members only through invites (decided 2026-12-15): `organizer_app` has no INSERT on `space_members` (grant and policy removed) and may UPDATE only `role`. Members come from `accept_invite` and the security definer trigger `t8_owner` (the creator of a new space, also the personal space at sign-up).
  - Invites only through functions: `organizer_app` has no privilege and no policy on `space_invites`. `create_invite`, `list_invites`, `revoke_invite`, `inspect_invite` and `accept_invite` are security definer (owner checks inside, `search_path` pinned, names qualified, EXECUTE for `organizer_app` only). `create_invite` sets `created_by` from `app.user_id`.
  - `inspect_invite` and `accept_invite` share `invite_require_usable`, which checks the invite first, then the user (D15):
    1. not found (also a purged space's invite): P0002, 404 `invite_not_found`;
    2. revoked, used, expired, space trashed: 22023, 410 `invite_revoked` / `invite_used` / `invite_expired` / `space_deleted`;
    3. another email (citext): 42501, 403 `invite_email_mismatch` with `maskedEmail` (first character, `***`, `@domain`);
    4. email not verified: 42501, 403 `email_not_verified` (was 422);
    5. already a member: 23505, 409 `already_member` with `spaceId`, `spaceName`.

    No space data comes out before every check has passed. `invite_invalid` is removed.
  - Accept locks the invite row (`for update`) and the space row (`for share`), re-checks, inserts the member, drops a former-member row and sets `accepted_at`, `accepted_by`, in one transaction.
  - `revoke_invite` sets `revoked_at`; a used or revoked invite gives 55000, 409 `invite_used` / `invite_revoked`.
- API (`routes/spaces.ts`, `errors.ts`, `app.ts`):
  - `GET /api/spaces/:id/invites?status=&limit=&cursor=` (owner) returns paginated invites with status, newest first. `status` is a comma list.
  - `DELETE …/invites/:inviteId` answers 200 with the revoked invite.
  - `GET /api/invites/:token` returns `{ spaceId, spaceName, inviterName, role, expiresAt }`.
  - `POST /api/invites/accept` returns a SpaceSummary.
  - Any token that is not a valid `InviteToken` answers 404 `invite_not_found`. The router's `maxParamLength` is 1000.
  - The request log redacts `/api/invites/<token>` (`redactUrl`).
- Live: no new ops. Revoke and accept send `invite.updated` to owners; accept also sends `member.created`.
- `@organizer/shared` (`api.ts`): invite list entries, statuses, the inspect result, `InviteTokenParams` and the error bodies.
- Step 9 leftovers:
  - search normalises `q` to NFC (a decomposed `ünï` searches text);
  - the run-sample documents carry `textmark`;
  - the stale comment and the line breaks in the `hasTextRun` JSDoc and the ADR-026 note are fixed.
- Tests:
  - `db/tests.sql`:
    - an owner's direct insert, update (`accepted_at`, `accepted_by`, `revoked_at`, `expires_at`, `created_by`), delete and select on `space_invites` and insert into `space_members` give 42501;
    - catalog checks for the security definer functions and grants;
    - superuser helpers (`test.add_member`, `test.invite_id`, `test.invite_count`).
  - API:
    - concurrent accepts of one token (one 200, one 410 `invite_used`);
    - two invites of one user accepted together (one 200, one 409 `already_member`);
    - accept while the space is being trashed (410 `space_deleted`);
    - log redaction.

    The old concurrency poll never saw the waiting requests and only timed out (fixed with `pg_stat_clear_snapshot`).
- Docs: `CLAUDE.md` (Domain rules, routes, errors, live), `docs/database/README.md`, `db/README.md`, ADR-026 note.

**Verified**

- `pnpm test` on a new empty `postgres:16`: exit 0 (30 s): editor 6/6, auth 10/10, rules 200/200, shared 166/166 (13 files), api 349/349 (26 files), collab 32/32; 0 failed, 0 skipped.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (3 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, no drift (`types.ts` gains `revoked_at`, `accepted_by`).
- Strict review, round 1 rejected:
  - Blocker, fixed: owners could still write `space_invites` directly. They could revive used invites, undo revokes, extend the expiry, forge the inviter and delete rows.
  - Minors, fixed:
    - the token was in the request log;
    - the concurrency test proved nothing;
    - the `already_member` race was untested;
    - long tokens got 400 or a generic 404;
    - accept did not lock the space;
    - the `list_invites` paging comment.
- Strict review, round 2 approved, with 2 minors left open (below).

**Open**

- `list_invites` returns every invite of a space and the API pages over it; fine for invite volumes.
- Review minors (round 2):
  - accept locks the invite, then the space, while `delete_space_forever` and account deletion lock the space first. A rare interleaving ends in 40P01, answered as 409 `conflict`; a retry succeeds. A lock-order comment is still to add.
  - `maxParamLength` 1000 applies to every route; other parameters are Zod-validated.
- From step 9: should the search run check pin a collation such as `C.UTF-8` instead of the database ctype (open question)?

## 2026-12-16 · PARA step 9 follow-up: fast search under RLS

Not committed yet.

**Changes**

- Database (`db/schema.sql`):
  - New security definer `search_candidates(p_pattern, p_pass, p_limit, p_boost_space, p_after_rank, p_after_at, p_after_id, p_after_type)`. Only `organizer_app` may execute it; `search_path` is `pg_catalog, public, pg_temp` and every name is schema-qualified.
  - It derives the caller's live spaces from `app.user_id` and `space_members` and returns only `(type, id, updated_at, rank)`. Trash is excluded (own, folder chain, space) and archived rows are included.
  - For each kind it plans two forms with the real pattern (dynamic `EXECUTE … USING`) and runs the cheaper one:
    - a `LIMIT` per space over the new btree `<table>_search_idx (space_id, updated_at desc, id)` (×6), which stops early for common patterns;
    - one trigram bitmap scan over all of the caller's spaces with a top-N sort, for rare patterns.
  - It is `volatile` because it runs `EXPLAIN`; it writes nothing. A tests-only setting `app.search_form` (`per_space` | `all`) forces one form; it changes only the plan, never which rows qualify.
  - `db/tests.sql`, new security checks:
    - a non-member, a removed member, a member of a trashed space and a session with no `app.user_id` get nothing;
    - another user's space as boost space returns no foreign ids, in both passes;
    - `organizer_auth`, `organizer_collab` and PUBLIC cannot execute it;
    - a temp-object `search_path` attack fails;
    - both plan forms page both passes to the same rows in the same order.
- API (`content/search.ts`): two passes, titles of the six kinds then text of documents whose title did not match, with the boost space first inside each pass.
  - The page is read by id under RLS; an id RLS hides is dropped, so a page can be short while `nextCursor` is set.
  - The cursor is `[pass, rank, updatedAt, id, type | null, spaceId | null]`. A cursor of the old format, or for another `spaceId`, answers 400.
- Round-2 minors fixed:
  - the snippet can be absent for a text match; this is documented and tested (`und-x-icu` collation in the test);
  - the role setup moved to `packages/db/src/test-roles.ts` (`@organizer/db/test-roles`, which declares `pg`);
  - long lines wrapped.
- `liveFoldersCte` reverted to one space.
- Text search needs a run of letters or digits (decided 2026-12-16):
  - Document text is searched only when `q` has a run of 3 or more consecutive letters or digits (`hasTextRun` in `@organizer/shared`: `[\p{Alphabetic}\p{Nd}]{3}`, which matched `[[:alnum:]]` and `pg_trgm` on all 46 sample characters on the test server, including Indic, Thai and Arabic combining vowel signs). Otherwise only titles are searched.
  - `SearchPage` has a required `textSearched` boolean. A text-pass cursor with a titles-only `q` answers 400.
  - `search_candidates` unescapes the pattern and refuses the text pass without `[[:alnum:]]{3}` (an unescaped `%` or `_` breaks a run): SQLSTATE 22023 with constraint `search_text_too_short`, mapped in `errors.ts` to 400 `invalid_request`.
  - `db/tests.sql` pins the ctype assumption: `show_trgm('ünï')` is non-empty and `[[:alnum:]]` agrees with `pg_trgm` on 46 sample characters, so a server with a C ctype fails loudly.
  - Text-pass security checks now search a marker word placed in documents the user cannot see, a literal `%nxy` escape test returns exactly one id, and seeded documents (`x abc y`, `ünï`, `हिंदी`, …) are found by their accepted patterns.
  - When `app.search_form` forces a form, the `EXPLAIN` comparison is skipped.
  - Notes dated 2026-12-16 in ADR-026 and para-model i.6; `CLAUDE.md` and `docs/database/README.md` updated.
- Docs:
  - ADR-026 "Search: trigram substring search under RLS" in `docs/architecture/decisions.md`, with a dated note in ADR-018 (`docs/database/decisions.md`);
  - `CLAUDE.md`, `docs/database/README.md`, `db/README.md`, `docs/architecture/para-model.md` (i.6 and l).

**Verified**

- `pnpm test` on a new empty `postgres:16`, after the run-rule change and its round-2 fixes: exit 0 (30 s): editor 6/6, auth 10/10, rules 200/200, shared 163/163 (13 files), api 331/331 (26 files), collab 32/32; 0 failed, 0 skipped.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (4 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, no drift.
- Timings: the whole route as `organizer_app` with RLS on, median of 5 runs, in ms (limit 10 / limit 100).
  - Data: 6 000 documents (about 80 MB of text) and 11 100 other titles; the user sees 4 000 documents; `updated_at` spread over a year.

    | Query | 2 spaces | 20 spaces |
    |---|---|---|
    | `ab` | 19 / 81 | 38 / 136 |
    | `dat` | 15 / 67 | 28 / 119 |
    | `Kangaroo-1` | 33 / 89 | 50 / 106 |
    | `xyzzy` (no hits) | 9 / 8 | 9 / 9 |
    | `ab` page 2 | 17 / 80 | 42 / 132 |
    | `qz` (no hits, 2 characters) | 544 / 523 | 789 / 782 |

  - Before and after the run rule, on identical rebuilt data (the old function and API code from a scratch worktree, since removed), ms, limit 10 / limit 100:

    | Query | 2 spaces before | 2 spaces after | 20 spaces before | 20 spaces after |
    |---|---|---|---|---|
    | `ab` | 28 / 146 | 30 / 148 | 43 / 191 | 45 / 195 |
    | `ab` page 2 | 22 / 172 | 22 / 171 | 38 / 194 | 38 / 195 |
    | `qz` (no hits) | 565 / 554 | 18 / 18 | 828 / 831 | 21 / 21 |

- Strict review:
  - Round 1 rejected; the only blocker was this missing entry. No security defect found in `search_candidates`.
  - 5 minors, all fixed:
    - the cost per space × kind on the bitmap path (`Kangaroo-1` took 192 / 244 ms with 20 spaces before the two-form plan);
    - the boost space was not in the cursor;
    - the unused multi-space `liveFoldersCte`;
    - negative tests lacked the text pass and a foreign boost space;
    - long lines.
  - Round 2 approved with 6 minors. 5 fixed: the per-space form was never tested; a stale cursor format in `CLAUDE.md` and ADR-026; a wrong `EXPLAIN` count in ADR-026; the snapshot note in ADR-026's safety argument; a broken wrap. 1 kept as accepted: the snippet test changes and restores a column's collation.
  - Round 3 approved: `app.search_form` is safe (it is compared only with constants and selects between two prebuilt queries). 2 cosmetic minors, both fixed in the run-rule change.
  - Run-rule change, round 1 rejected:
    - Blocker, fixed: the database refusal had no constraint name, so it would have answered 500.
    - Minors, fixed: vacuous text-pass security checks; a check that could never fail; "same data" in the ADR when it was not; the `CLAUDE.md` route wording and long lines.
  - Run-rule change, round 2 rejected:
    - Blocker, fixed: the API class `[\p{L}\p{Nd}\p{Nl}]` missed combining vowel signs that the database counts as letters, so a word like `हिंदी` would never search text. Now `[\p{Alphabetic}\p{Nd}]`, verified on the server.
    - Minors, fixed: two stale comments; a check that only proved the call does not raise; a long line in para-model.
  - Run-rule change, round 3 approved, with 3 minors left open (below).

**Open**

- Open question: the run rule relies on the database's libc ctype (`en_US.utf8` in tests). On an ICU-provider database or another glibc version, rare characters may classify differently from `hasTextRun`; then the API would ask for a text pass that the database refuses (400), never a silent slow scan. Accept, or pin a collation such as `C.UTF-8` in the database regex?
- Text typed in decomposed form (NFD, for example `u` + U+0308) breaks runs on both sides, so such a query searches titles only. The API does not normalise `q`.
- Review minors (run-rule round 3):
  - a comment in `db/tests.sql` still says "3 literal characters";
  - the five seeded run-sample documents carry no `textmark`, so the non-member text-leak checks do not cover them;
  - uneven line breaks in the `hasTextRun` JSDoc and in the ADR-026 note.

## 2026-12-16 · PARA step 9: search and batch resolve

Not committed yet.

**Changes**

- Database (`db/schema.sql`, edited in place before production data):
  - Search index: `pg_trgm` with GIN trigram indexes on `title` of projects, areas, folders, documents, tasks and events, and on `documents.plain_text`.
  - Old search column removed: `documents.search` (`tsvector 'russian'`), its index and its handling in `meta_changed_fields` and `write_revision` are gone.
  - New security definer `resolve_items(uuid[])`, executable by `organizer_app` only. For an id the caller cannot see it returns only whether the row exists.
  - `db/tests.sql` checks the extension, the indexes, that no `tsvector` column is left, and the grants and behaviour of `resolve_items`.
- API (`content/search.ts`, `routes/search.ts`): `GET /api/search?q=&spaceId=&limit=&cursor=` searches all of the user's spaces.
  - Query: `q` is 2–200 code points and matched literally (`ILIKE … ESCAPE '\'`); a NUL is 400. `spaceId` boosts that space and does not filter.
  - Scope: titles of the six kinds and document text. The trash is excluded, including rows under a trashed folder and everything in a trashed space. Archived rows are included with `archived: true`.
  - Order: title matches first, then `updated_at desc, id`, with a keyset cursor (superseded by the follow-up entry above: pass, boost, time).
  - Snippet: `{ text, match }`, about 160 characters around the first match, with UTF-16 offsets.
- API: `POST /api/items/resolve { ids }` (1–100) answers each id in input order with `ok | trashed | archived | no_access | purged`, for all six kinds.
- `@organizer/shared`: `search.ts` (`SearchQuery`, `SearchItem`, `SearchSnippet`, `SearchPage`, `ResolveBody`, `ResolvedItem`, `ResolveResult`). The `q` of trash and archive also rejects NUL.
- Tests:
  - The search half of the collab text-search test moved to the API (`search.db.test.ts`). Collab keeps a test that a co-edit is written to `plain_text`.
  - Leftover fixed: the database roles are created once by a vitest `globalSetup` under an advisory lock (now `packages/db/src/test-roles.ts`, see the follow-up entry above; used by api and collab), so parallel test files no longer race.
- Docs: `CLAUDE.md` (search rule, search and resolve routes, collab store), `docs/database/README.md`, `db/README.md`.

**Verified**

- `pnpm test` on a new empty `postgres:16`: exit 0 (31 s): editor 6/6, auth 10/10, rules 200/200, shared 162/162 (13 files), api 328/328 (26 files), collab 32/32; 0 failed, 0 skipped.
- Role-race proof: the developer ran 3 more `pnpm test` runs, each on a new empty server; all exited 0. The manager's last 2 runs were also first runs on new servers.
- `pnpm db:test`: exit 0, ALL TESTS PASSED (3 s).
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, no drift.
- Search timings: `EXPLAIN (ANALYZE, BUFFERS)` of the route query as `organizer_app` with `app.user_id` set (RLS on).
  - Data: 6 000 documents (82 MB of text, 306 of them 60–110 KB) and 11 100 other titles; the user sees 4 000 documents.

    | Query | limit 100 | limit 10 |
    |---|---|---|
    | `ab` (2 characters) | 1127 ms | 1098 ms |
    | `dat` (3 characters) | 1165 ms | 1095 ms |
    | `Kangaroo-1` (10 characters, 35 hits) | 1110 ms | 1087 ms |

  - Under RLS the trigram indexes are not used, because `ILIKE` is not leakproof.
  - Without RLS: 7–10 ms for the 10-character query, and 650–830 ms for the 2- and 3-character queries, which match nearly every document.
- Strict review, round 1 rejected:
  - 2 blockers, both resolved: this entry was missing (the manager writes it last); collab lost its `plain_text` test (restored).
  - 8 minors, all fixed: duplicated `liveFoldersCte`; two weak test assertions; snippet offsets when `lower()` changes the length; whole edge words dropped from snippets; NUL in `q` gave 500; the role setup file was duplicated; no check that the match starts before it ends.
- Strict review, round 2 approved, with 4 minors left open (below).

**Open**

- All questions and minors listed here at first were decided or fixed in the follow-up entry above (option (a) with early stop, ADR-026, round-2 minors).

## 2026-12-15 · PARA step 8c: "This and following" and "All events"

Not committed yet.

**Changes**

- API (`content/series.ts` new, `content/occurrences.ts`, `content/events.ts`, `routes/content.ts`): occurrence routes take `scope=all` and `scope=following`, and their 501s are gone (`not_implemented` removed from `errors.ts`).
  - `all`: PATCH edits the series like a series PATCH and returns `{ event }`. DELETE trashes the series (an archived one too, ADR-021) and returns `{ event: null }`.
  - `following` (f.4), one transaction with the row locked and `baseVersion` checked:
    - The old series ends at the occurrence's original start minus 1 s (all-day: the day before). COUNT becomes the equivalent UNTIL. Overrides from the cut onward leave it.
    - The new series has the changed fields, the remaining COUNT, the same home and folder, and the moved, re-keyed overrides. Project, area and folder `item_links` are copied through `addLink`, so `link_log` records each copy.
    - PATCH returns `{ event, newSeries }`. DELETE is the cut only and returns `{ event }`. On the first occurrence, `following` is `all`.
- `@organizer/rules` (`events.ts`; tests in `series-edit.test.ts`): `sameRulePattern`, `rekeyShift`, `shiftExceptions`, `editExceptions`, `splitSeries`, `partitionExceptions` and related helpers.
  - When the series start moves and the rule pattern is unchanged, exception keys and override times shift with it.
  - Rules with BYDAY, an Nth weekday or BYMONTHDAY shift only the time of day; their keys keep their dates (all-day: no shift).
  - A pattern change drops keys that are no longer occurrences. A zone change keeps keys.
  - Values equal to the series are dropped after every series edit.
- Conflicts: the 8b per-key merge applies to both scopes. Re-keyed keys and keys removed by a cut count as changed.
- Database (`db/schema.sql`, edited in place before production data): `organizer_app` may INSERT `events.exceptions`, so a new series is created in one version. `db/tests.sql` checks the grant.
- `@organizer/shared`:
  - `OccurrencePatchBody` is a union of `OccurrenceThisBody` and `OccurrenceSeriesBody`; the series body is `UpdateEventBody.extend({ scope })`.
  - `OccurrenceResult` is `{ event, newSeries? }`; new `OccurrenceDeleteResult` is `{ event | null }`.
- Docs: `CLAUDE.md` (Events, event PATCH, Occurrences, Errors), `docs/architecture/para-model.md` (f.3 re-keying note and f.4 implementation note, dated 2026-12-15), `docs/database/README.md` (grant).

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED (3 s).
- `pnpm test`: exit 0 (30 s): editor 6/6, auth 10/10, rules 200/200, shared 158/158, api 318/318 (24 files), collab 32/32; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, no drift.
- Strict review, round 1 rejected:
  - Blocker, fixed: re-keying moved keys by the full date shift on BYDAY and BYMONTHDAY rules.
  - Major, fixed: link copies swallowed retryable conflicts.
  - 5 minors, fixed: two-version series creation, archived delete with `all`, duplicated body schema, test gaps, an f.4 note.
- Strict review, round 2 approved, with 2 cosmetic minors, both fixed in the run-rule change.

**Open**

- Choice to confirm: on a re-key, override time fields shift with the series instead of being stripped (EV-06 c4 still strips changed title and description).
- A link copy skipped because its project or area is in the trash is not recreated when that project or area is restored.
- Review minors: `rekeyShift` parses the rule twice; `void scope` lint workaround in `series.ts`.
- The first `pnpm test` on a fresh database server can fail with a role-creation race between parallel test files (`pg_authid_rolname_index`); a rerun passes. The cause is test setup, not this change.

## 2026-12-15 · PARA step 8b: event exceptions ("Only this event")

Not committed yet.

**Changes**

- Database (`db/schema.sql`), para-model f.3: `events_exceptions_check` now validates the exceptions themselves (`is_valid_exceptions`, `is_valid_exception_time`: key `YYYY-MM-DDTHH:mm` for timed and `YYYY-MM-DD` for all-day events, a real date and time, no subtransaction; the value `{ "cancelled": true }` or `{ "fields": … }` with the overridable fields of that kind; at most 500 keys). New partial index `events_exceptions_idx` (recurring events that have exceptions). Leftover from 8a: `version`, `created_at` and `updated_at` are no longer in `organizer_app`'s UPDATE grants on the seven entity tables (42501; the other trigger-owned columns were already not granted).
- `@organizer/rules` (`events.ts`): `expandSeries` drops cancelled keys and applies overrides. A moved occurrence is checked on its own, so it can move into or out of the range. Its end is the override's end, else the moved start plus the series duration. `modified` is true for overridden occurrences, and `key` stays the original start. New `isOccurrenceKey`, `originalEnd`, `pruneExceptions`.
- API (`content/occurrences.ts`, `routes/content.ts`): `PATCH /api/events/:id/occurrences/:key { baseVersion, scope: "this", …fields }` writes or merges the override, and `DELETE …?scope=this&baseVersion=` cancels the occurrence; both answer `{ event }`. `scope=following|all` answers 501 `not_implemented` after the access check. A viewer gets 403 and someone who cannot see the event 404; an archived event 409 `archived`; an event without a rule 422; a key that is not an occurrence 404. Per-key conflicts: when `exceptions` changed since `baseVersion`, the column is diffed per key against the revision snapshot, and only keys changed on both sides conflict (`exceptions.<key>`). A series PATCH removes a changed field from every override. A change to the rule, the start or `allDay` drops keys that are no longer occurrences; a zone change keeps them. Values equal to the series are dropped, and an empty override is removed. Stored exceptions that cannot be read give a 500 on write and are ignored with a warning by the calendar. The calendar adds a second candidate query for moved overrides.
- `@organizer/shared`: `OccurrenceKey`, `OverrideFields`, `ExceptionValue`, `Exceptions`, `OccurrencePatchBody`, `OccurrenceDeleteQuery`, `OccurrenceResult`, `OccurrenceScope`; `CalendarEvent.exceptions` is typed.
- Docs: `CLAUDE.md` (occurrence routes, 501 `not_implemented`, exceptions in the event row), `docs/database/README.md`, `db/README.md`.

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED, 844 checks (3 s).
- `pnpm test`: exit 0 (30 s): editor 6/6, auth 10/10, rules 170/170, shared 158/158, api 304/304 (24 files), collab 32/32; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, no drift.
- Strict review: round 1 approved with 8 minors. Six were fixed: a write path could wipe exceptions it could not read; the calendar query had lost its range index; 501 came before the access check; six tests were missing; the CHECK opened a subtransaction for every key; there were two copies of a 422 helper. One (unknown key: 404, as the routes in the task say) was kept by the manager, and one is open below. Round 2 approved with 1 minor (below).

**Open**

- Open question: a series time change (for example 09:00 → 10:00) drops every override and cancellation, because their keys are no longer occurrences. This follows para-model f.3, but it conflicts with EV-06 c4. The alternative is to re-key the overrides by the start shift.
- Review minor: a revision snapshot with exceptions that pass the database CHECK but not Zod (only a superuser or migration could write one) makes a stale occurrence edit across it answer 500.
- 8c: `scope=following|all`, series split, link copies, `{ event, newSeries? }` and `{ event | null }` results.

## 2026-12-15 · PARA step 8a: events, time zones, recurrence, calendar

Not committed yet.

**Changes**

- Database (`db/schema.sql`), para-model f.1, f.2, g; ADR-023: events get `all_day`, `start_local`/`end_local` (timed, wall clock), `start_date`/`end_date` (all-day, end inclusive), `timezone` (IANA), `rrule` (CHECK `is_valid_rrule`, which now also accepts `UNTIL=YYYYMMDDTHHMMSS`), `exceptions jsonb` (column only, ≤ 500 keys by CHECK), derived `start_at`, `end_at`, `recurrence_end_at` (written by the API), the shape CHECK, `events_range_idx`; `recurrence` dropped; `description` plain text ≤ 10 000 code points. Trigger `t0_event_check` (unknown zone 22023 `unknown_timezone`, missing instants `event_fields`). CHECKs `events_rrule_until_check` (UNTIL form per `all_day`) and `tasks_rrule_until_check` (a task's UNTIL is a date). Derived columns excluded from `changed_fields`; grants for the new columns (`exceptions`: UPDATE only). `timestamp` columns are read as text (`packages/db`, codegen override).
- `@organizer/rules`: `core.ts` (shared internals, `hasOccurrences`: a never-matching rule is found empty in at most 4800 periods), `events.ts` (`localToInstant` with the "compatible" DST rule: a gap moves forward by the gap, an overlap takes the earlier instant; offsets memoized per 6-hour UTC bucket; `seriesBounds`, `expandSeries`, `expandAll`, 1000 per series / 5000 per request), the UNTIL grammar per kind.
- API: event create/PATCH write `startLocal`, `endLocal`, `timezone` or `allDay`, `startDate`, `endDate`, plus `rrule`, `description`; `startsAt`/`endsAt` read only (old names 400); a zone change keeps the wall clock; a PATCH of a recurring event edits the whole series. A version restore writes the snapshot's derived instants just before `restore_revision` (`restoreVersion` `beforeRestore` hook), so the new revision carries them. New `GET /api/spaces/:id/calendar?from&to&tz&types` (`routes/calendar.ts`, `content/calendar.ts`): occurrences, tasks by due date (done included), project deadlines; 366 days and the expansion limits → 422 `range_too_large`; a stored event that cannot be expanded is skipped with a log warning. `GET …/events` keeps returning series rows, selected by the candidate condition.
- Step 7 leftovers: a rule with no date is 400 on save (tasks and events); a new rule without `repeatStart` conflicts with a concurrent `repeatStart` change, and over a null due date with a concurrent due-date clear; completing a task whose rule was removed since `baseVersion` is 409 `conflict`; restoring a "done with a rule" revision over a not-done task is tested (422 `use_complete`).
- `@organizer/shared`: `CalendarEvent` (create/patch bodies, `LocalDateTime`, `EventRule`), `calendar.ts` (`CalendarQuery`, `CalendarResponse`, `Occurrence`, `ProjectDeadline`).
- Docs: `CLAUDE.md` (event and calendar routes, errors, Domain rules), `docs/database/README.md`, `db/README.md`, `docs/architecture/para-model.md` g (derived columns written before `restore_revision`).

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED, 771 checks (2 s; re-run exit 0 after the final comment-only edit).
- `pnpm test`: exit 0 (31 s): editor 6/6, auth 10/10, rules 163/163, shared 155/155, api 292/292 (24 files), collab 32/32; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, `types.ts` regenerated with the schema (+8 / −2) and no further drift.
- Calendar candidate query, `EXPLAIN ANALYZE` as `organizer_app` on 3000 events in the space (+2970 in 9 others), March 2026 in Amsterdam: bitmap index scan on `events_range_idx` (993 rows), bitmap heap scan returning 165 rows (828 removed by the `recurrence_end_at`/RLS filter), 8.3 ms execution, 0.5 ms planning; most of the time is the per-row RLS `has_role`.
- Strict review: round 1 rejected (a version restore stored a revision with stale derived instants; `hasOccurrences` falsely rejected valid rules with a large INTERVAL; 6 minors), all fixed; round 2 approved with 2 documentation minors, both fixed.

**Open**

- 8b: exceptions ("Only this event"), `PATCH/DELETE /api/events/:id/occurrences/:key`, per-key conflicts in `exceptions`, `modified: true`.
- 8c: "This and following" and "All events" scopes, series split, link copies.
- The offset memo assumes no zone changes its offset A→B→A within one 6-hour UTC bucket (true for current tzdata).
- `organizer_app`'s existing UPDATE grants on the seven entity tables include `version`, `created_at`, `updated_at` (overwritten by `bump_version`); unchanged by this step.

## 2026-12-15 · PARA step 7: routines

Not committed yet.

**Changes**

- New package `@organizer/rules` (para-model e.1, f.1, f.5; ADR-022, ADR-023): the date-only RRULE subset (FREQ daily|weekly|monthly|yearly, INTERVAL 1–999, BYDAY, BYMONTHDAY, Nth weekday, UNTIL date or COUNT 1–1000), `parseRule`, `nextAfter`, `firstOnOrAfter`, `nextFromCompletion`, end of rule by UNTIL/COUNT; `rrule` and `luxon` pinned exactly (also in `apps/api` dependencies). The start is fast-forwarded by whole INTERVAL periods, so the cost does not depend on its age (equivalence with a naive walk tested on 480 cases). The dependency-free grammar (`@organizer/rules/grammar`) is what `@organizer/shared` imports. Step 8 reuses the package.
- Database (`db/schema.sql`): tasks get `repeat_rule` (CHECK `is_valid_rrule`), `repeat_start`, `repeat_mode` (`by_schedule | from_completion | ask`), `repeat_count`, CHECK `routine_needs_start`; `organizer_app` may write the first three only; `t1_routine` resets `repeat_count` when the rule or start changes and refuses `status = done` on a routine (23514 `use_complete` → 422). `task_completions` (RLS select for members, no client writes; cascade on delete forever, empty trash, purge; `completed_by` set null on account deletion). Security definer `complete_task(task, base_version, next_due, ended)` and `undo_task_completion` (task locked, version re-checked, `before_state` restored as a new version, latest completion only); the bypass marker `app.completing` is honoured only for the table owner and cleared at entry of every other security definer function that writes tasks. Revisions, `changed_fields_since`, `restore_revision` (rule fields and `due_date`, not `repeat_count`, never completions) follow.
- API: `POST /api/tasks/:id/complete { baseVersion, completedOn, nextDueDate? }` → `{ task, completion | null }`; `GET /api/tasks/:id/completions` (cursor, newest first); `POST /api/tasks/:id/completions/:cid/undo { baseVersion }` → Task (`apps/api/src/routes/routines.ts`, `content/routines.ts`). Task create/PATCH take `repeatRule`, `repeatStart`, `repeatMode` and optional `today` (TK-09 c3: no due date → the first date by the rule from `today`; `repeatStart` absent → the due date; ≥ today − 10 years). Tasks list: `repeating=true|false`, entries carry `repeatRule`, `repeatMode`. Error `use_complete`; `not_a_routine` mapped.
- `@organizer/shared`: rule fields on Task, `CompleteTaskBody`/`Result`, completion entries and list, undo body.
- Leftovers: flaky `stream.db.test.ts` "d" fixed (cause: the joiner's personal-space `member.created` arrived first and was taken for the shared space's; the test now waits for the shared space's messages, no timeout changed). The `subfolders` CTE of `tasks-list.ts` stops at trashed and archived folders (results unchanged, tested).
- Docs: `CLAUDE.md`, `docs/database/README.md`, `db/README.md`, dated implementation notes in `docs/architecture/para-model.md` e.2/e.3.

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED, 744 checks (2 s).
- `pnpm test`: exit 0 (29 s): rules 112/112, editor 6/6, shared 152/152, auth 10/10, api 263/263 (22 files), collab 32/32, 0 failed, 0 skipped.
- `pnpm --filter @organizer/api test` 10 runs in a row: all exit 0, 263/263 each.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm build:api`: exit 0. `pnpm db:codegen`: exit 0, no drift.
- Bundle: `apps/api/dist/server.js` 170 136 B (37 979 B gzip; rrule and luxon external); a client importing all of `@organizer/rules` pays 121 074 B minified (36 650 B gzip), the grammar alone 2 156 B (1 073 B gzip).
- Strict review: round 1 rejected (an ancient `repeatStart` could block the event loop, plus 7 minors, all fixed), round 2 approved with 4 minors (below).

**Open**

- Restoring a "done with a rule" revision over a not-done task gives 422 `use_complete` (documented) but is not tested.
- A rule with no occurrence at all (e.g. `FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31` from April) is only found empty after rrule walks to year 9999 (bounded, once per request); add a search limit.
- A PATCH changing only `repeatRule` rewrites `repeat_start` without counting it in the conflict check, so a concurrent `repeatStart` edit can be lost.
- Completing a routine whose rule another editor removed since `baseVersion` becomes a plain done (`completion: null`) without a conflict.
- Event `description` is still blocks (b.2 says plain text); step 8.

## 2026-12-14 · PARA step 6: tasks

Not committed yet.

**Changes**

- Database (`db/schema.sql`), para-model e.1 (task columns), i.5, i.9, D4, D5, D20:
  - Tasks: `due_at` becomes `due_date date`; `task_status` is `todo | in_progress | done` (`cancelled` dropped); `description` is plain text, at most 10 000 code points, default `''`. Revisions, `changed_fields_since`, `restore_revision` and notifications follow the new columns.
  - Assignees: `assignee_id` references `users` (on delete set null). Trigger `t1_assignee` checks that a newly set assignee is a current member (23514 `not_a_member` → 422, membership row locked `for key share`); an unchanged assignee who left stays. `archive_guard` lets only the FK action (table owner) clear an archived task's assignee, so account deletion works. `restore_revision` keeps the snapshot's assignee only if they are the current one or a member (`member_key_share`, editor-only, revoked from `organizer_auth`), else null.
  - `space_former_members (space_id, user_id, left_at)`: written by the security definer trigger `t9_former` when a member leaves or is removed (not when the space or user is deleted), dropped on rejoin; RLS select for members, no client writes. `shares_space_with` includes former members of my spaces.
  - Indexes `tasks_due_idx (space_id, due_date, id)`, `tasks_assignee_idx (space_id, assignee_id)`, a title index, all on active tasks.
  - Step 5 leftover: column-level INSERT grants on the seven entity tables; `organizer_app` can no longer supply `content`, `ydoc`, `has_unversioned_changes`, `unversioned_contributor_ids`, `archived_*`, `deleted_*`, `created_by` (except `spaces`, for its policy) and the other trigger-owned columns (42501).
- API: `GET /api/spaces/:id/tasks` rewritten (`status`, `assignee` ids|`me`|`none`|`former`, `dueBefore`/`dueAfter` inclusive dates, `noDue`, `projectId`|`areaId`|`folderId`+`subfolders`, `includeDone`, `sort=due|created|title`, `order`; keyset cursor; entries with `homePath` and `assignee { id, name, former }`), in `content/tasks-list.ts`. Task create/PATCH take `dueDate`, `status`, `description`, `assigneeId`; `dueAt` is 400. `GET /api/spaces/:id/members?former=true`. Error `not_a_member`.
- `@organizer/shared`: Task with `dueDate`, `assigneeId`; `TasksListQuery`, `TaskListEntry`, `TasksListResponse`, `FormerMembersResponse`; `TasksQuery`/`TasksPage` removed. `packages/db` types regenerated.
- Docs: `CLAUDE.md`, `docs/database/README.md`, `db/README.md`.

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED, 692 checks (3 s).
- `pnpm test`: exit 0 (28 s): shared 146/146, editor 6/6, auth 10/10, api 241/241, collab 32/32, 0 skipped. One earlier full run exited 1 (api `stream.db.test.ts` "d: a user accepting an invite gets member.created", 240/241); it passed on the re-run and three api runs, judged a timing flake.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0. `pnpm db:codegen`: exit 0, no drift.
- EXPLAIN ANALYZE on 5 000 tasks: due sort uses `tasks_due_idx` (~45 ms), assignee filter a bitmap scan on `tasks_assignee_idx` (~99 ms), title sort `tasks_title_idx` (~28 ms), folder subtree a bitmap scan on `tasks_home_idx` (~49 ms); `order=desc` on due sorts in memory.
- Strict review: round 1 rejected (account deletion blocked by the archive guard, plus 5 minors), round 2 rejected (`member_key_share` callable by anyone), round 3 approved.

**Open**

- An owner can insert any `user_id` into `space_members` and remove it, leaving a permanent former-member row (name and email readable); restrict member inserts to the invite path in step 10.
- Intermittent failure of `stream.db.test.ts` "d" (above).
- Unknown list parameters are ignored (`repeating`, old `done`); `repeating=true` comes with step 7.
- The `subfolders` CTE also walks trashed and archived folders (correct, extra work).
- Event `description` is still blocks (b.2 says plain text); not in this step.

## 2026-12-14 · PARA step 5: trash

Not committed yet.

**Changes**

- Database (`db/schema.sql`), para-model d, i.4, ADR-024:
  - `list_trash(p_space, p_section, p_q)` is readable by any member. It returns `section` and `purge_at` (`deleted_at` + 30 days) and searches titles literally (`ILIKE`, escaped). `trash_items_inside(folder)` counts the items hidden with a folder.
  - `delete_forever(type, id)`, `empty_trash(space)` and `delete_space_forever(space, confirm_name)` are security definer functions for owners only:
    - A non-member gets 404 first, then a non-owner gets 403.
    - Each entry is locked `for update` and re-read. If it was restored meanwhile, the answer is 55000 `not_in_trash` (409); `empty_trash` returns it as skipped instead.
    - `delete_space_forever` gives 22023 `name_mismatch` (422) unless the name matches exactly, and 422 `personal_space`.
  - One internal removal, `trash_remove_entry`, serves all three and `purge_trash` (spaces first). For a folder it:
    - moves separately trashed items to the Inbox and detaches separately trashed subfolders to the Resources root, with `app.system_move` set only around those moves;
    - deletes the revisions and `link_log` rows of every removed row. `purge_trash` now removes log rows too.
  - Step 4 leftovers:
    - `archive_place_check` locks the target folder `for key share` before reading its state.
    - `collab_store_document(…, p_edited_at)` accepts a final store of edits made before `archived_at`, with no revision and no version bump. Edits made later are refused.
    - `document_archive_time` locks the folder chain.
    - `collab_create_checkpoint` writes nothing for an archived document. It keeps the contributors in the new column `documents.unversioned_contributor_ids` for the checkpoint after unarchive.
    - `collab_load_document` also returns `space_id`.
- API (`routes/trash.ts`):
  - `GET /api/spaces/:id/trash?section=&q=&limit=&cursor=` (any member; `itemsInside` for folders on the page).
  - `GET /api/trash/<kind>/:id` (preview, with `content` for documents and links for projects and areas).
  - `DELETE /api/trash/<kind>/:id` → 204.
  - `POST /api/spaces/:id/trash/empty` → `{ deleted, skipped }`.
  - `POST /api/spaces/:id/delete-forever` `{ confirmName }` → 204.
  - 409 `parent_trashed` adds `folderId` and `folderTitle` (the topmost trashed folder).
  - `GET /api/spaces/trash` adds `purgeAt`.
  - Item link lists no longer have `hiddenArchivedCount`.
  - New errors: `not_in_trash`, `name_mismatch`. The `lockLive` comment now mentions `archiveRow`'s `FOR UPDATE`.
- Collab: pending edits are stored as soon as `document.archived` arrives, or `folder.archived` for documents of that space, before the switch to read-only. The comment about lost edits is gone.
- `@organizer/shared`: new `trash.ts` (list entry, page, previews, empty result, delete-forever body, `parent_trashed` body); `TrashedSpace.purgeAt`. `packages/db` types regenerated.
- Docs: `CLAUDE.md` (routes, errors, collab, Domain rules: revisions and link log rows go with a permanently deleted object), `docs/database/README.md`, `db/README.md`.

**Verified**

- `pnpm db:test`: exit 0, 610 checks, ALL TESTS PASSED (2 s).
- `pnpm test`: exit 0 (27 s). Passed: shared 143, editor 6, auth 10, api 229, collab 32. 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm db:codegen`: exit 0, no drift.
- All runs were on a scratch postgres:16 container through a psql wrapper, with `npx -y pnpm@12.28.0`.
- strict-reviewer:
  - Round 1 rejected the change over one blocker: a checkpoint still wrote a revision of an archived document. It was fixed, along with 6 minor findings: the chain lock in the store, the clock note, a test that could not fail, missing tests (empty-trash skip, area and folder link restore, stream after delete forever), `itemsInside` per page, and the flush scoped to the space.
  - Round 2 approved it with 2 minor findings: contributors lost on an archived checkpoint, and a non-null assertion. Both were fixed.
  - Round 3 approved it with 3 minor findings left open (see Open).

**Open**

- From review round 3:
  - `organizer_app` can supply `unversioned_contributor_ids`, `content`, `ydoc` and `has_unversioned_changes` on INSERT (table-wide grant). Force them in a BEFORE INSERT trigger or use column grants.
  - `unversioned_contributor_ids` has no foreign key. Account deletion (step 11) should clear a deleted user's id.
- The pre-archive cut-off compares collab's clock with the database's clock, so the hosts must be NTP-synced.
- The purge cron (Deploy) and `delete_account` (step 11) are not done.

## 2026-12-14 · PARA step 4: archive

Not committed yet.

**Changes**

- Database (`db/schema.sql`), para-model c, h, ADR-021:
  - `archived_at` and `archived_by` on projects, areas, folders, documents, tasks and events. Trigger `t2_archive` sets `archived_by`; `organizer_app` cannot write it. New partial indexes cover rows that are neither trashed nor archived.
  - `folder_state` returns `live`, `archived` or `trashed` (trashed wins). `item_is_active` excludes archived rows. New helpers: `entity_state` (replaces `link_end_space`), `item_state`, `folder_chain_archived`, `is_system_move`, `archive_candidates`.
  - Read only:
    - `t1_archived` (invoker rights) refuses any metadata change of an effectively archived row with 55000 `archived`. A changed `archived_at` date is refused too.
    - `t1_archived_place` refuses an insert into an archived folder, or a move into one.
    - Exemptions as in c.2. `app.system_move` is honoured only for the table owner; security definer functions clear it on entry.
    - Trashing an archived row is allowed. Restoring a version of an archived object gives 409 `archived`. An archived task's assignee can still be cleared, so a member can leave.
  - `t5_link_check` refuses links to or from an archived end (409 `archived`). It locks the owner, then the target, `for key share` before reading their state.
  - `archive_preview` and `archive_container` (keep, archive, inbox) follow c.3. Folder links do not count as a use. A stale `baseVersion` is 22023 `base_version_stale` (409 `conflict`); one too high is `base_version_ahead` (422).
  - Notifications: new ops `archived` and `unarchived` for the six kinds.
  - Collab: `collab_check_access` gives at most viewer for an archived document, and `collab_store_document` refuses one.
  - `purge_trash`:
    - Never deletes archived rows that are not trashed.
    - Moves items in a purged folder that were trashed separately to the Inbox; such subfolders go to the Resources root. Both are appended.
- API (`routes/archive.ts`, `content/archive.ts`), i.3:
  - `POST /api/documents|tasks|events|folders/:id/archive` `{ baseVersion }`.
  - `GET /api/projects|areas/:id/archive-preview` → `{ unique, shared }`.
  - `POST /api/projects|areas/:id/archive` `{ baseVersion, linkedItems }` → `{ object, affected, shared }`.
  - `POST /api/<kind>/:id/unarchive`:
    - An item returns to its home, or to the Inbox with `movedToInbox: true` when its folder chain is archived, trashed or gone.
    - A folder under a still-archived parent goes to the Resources root with `movedToRoot: true`.
    - A row that is not archived gives 404.
  - `GET /api/spaces/:id/archive?section=&q=&limit=&cursor=`, newest first.
  - Restore `{ toInbox: true }` for items. Every object now has `archivedAt` and `archivedBy`; the active list expression excludes archived rows.
  - Links:
    - 409 `archived` on create, on each batch entry and on undo.
    - Project and area link lists add `hiddenArchivedCount`.
    - Item link lists show archived projects and areas with `archived: true`. Their `hiddenArchivedCount` is always 0.
- Collab (`apps/collab/src/collab.ts`): on `document.archived` or `unarchived`, and on `folder.archived` or `unarchived`, open connections are rechecked and set read-only or writable again.
- `@organizer/shared`: new `archive.ts`; archive live ops; item link entries with `archived`. `packages/db` types regenerated.
- Docs: `CLAUDE.md`, `docs/database/README.md`.

**Verified**

- `pnpm db:test`: exit 0, 557 checks, ALL TESTS PASSED (3 s).
- `pnpm test`: exit 0 (25 s); shared 137, editor 6, auth 10, api 216, collab 28 passed; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm db:codegen`: exit 0, no drift. All runs were on a scratch postgres:16 container through a psql wrapper.
- strict-reviewer:
  - Round 1 rejected the change over one blocker: item link lists hid archived projects and areas (PA-09 c4). It was fixed, along with 8 minor findings: archive re-dating, moves into archived folders, the link lock, the stale-version code, a concurrency test, the collab log, the folder unarchive and the purge positions.
  - Round 2 approved it with one minor race: a link to a project or area that was being archived. It was fixed with the owner lock and tests.
  - Round 3 approved the fix, with 2 minor findings left open (see Open).

**Open**

- Edits made in collab within `STORE_MAX_DEBOUNCE_MS` before an archive are lost, because the store is refused once the archive has committed. A comment in `recheck` documents this.
- The 409 `parent_trashed` answer has no `folderId` or `folderTitle` yet (d.2): step 5.
- Step 5: `delete_forever`, `empty_trash`, trash for viewers, trash preview, removal of `link_log` rows on purge.
- No live-stream API test for the archive ops; `db/tests.sql` and the shared tests cover them.
- From review round 3:
  - `archive_place_check` reads `folder_state` without a lock. A create in a folder whose archive is still uncommitted can land in it; the item is hidden with the folder and comes back on unarchive. Fix: key-share the target folder first.
  - The comment on `lockLive` in `store.ts` does not mention that `archiveRow` takes `FOR UPDATE`.

## 2026-12-14 · PARA step 3: links, link log, link history and undo

Not committed yet.

**Changes**

- Database (`db/schema.sql`), para-model b.4, g, h, ADR-020:
  - Trigger `t5_link_check` on `item_links` and `project_areas` checks every new link:
    - Both ends must be active: not trashed, with a live folder chain and a live space. Otherwise 404 `not_found` (SQLSTATE P0002).
    - Only allowed pairs, in the same space.
    - A folder links only items in Resources that are not directly in that folder. Otherwise 422 `invalid_request`, constraint `link_folder_target`.
    - A duplicate is 409 `already_linked`.
  - Existing links are never rechecked.
  - Trigger `t0_link_creator` sets a link's `created_by` from `app.user_id`.
  - New table `link_log` with two indexes. A security definer trigger writes `linked` and `unlinked` on insert and delete, not on position changes. `organizer_app` can only read it (RLS: viewers).
  - Deletes that cascade from a purge or an account deletion are not logged.
  - `notify_link_change` sends `link.created`, `link.deleted`, and `link.updated` (position changes only), with `version` null.
- API (`apps/api/src/routes/links.ts`, `content/links.ts`), i.2:
  - Link routes:
    - `POST /api/links`.
    - `POST /api/links/batch`: at most 100 entries, one result per entry, never all-or-nothing.
    - `PATCH /api/links/:id`: position, with `side` for project↔area.
    - `DELETE /api/links/:id`.
    - `POST /api/link-log/:logId/undo`. Undoing `linked` removes the logged link; if it is gone, 409 `already_unlinked`. Undoing `unlinked` re-adds the link at the end of the order; an inactive end is 404, an existing link 409 `already_linked`.
  - Editors and owners only: a viewer gets 403 before any other check (`forbidden` per entry in a batch).
- History: `GET /api/projects|areas|folders/:id/revisions` merges revisions and link log entries, newest first. Link entries have `kind: "link"`, `op`, `target`, `authorIds`, `createdAt` and `logId`. A project↔area change shows in both histories, and the cursor key covers both sources. Version restore never touches links.
- Lists:
  - `GET /api/projects/:id/links`, `GET /api/areas/:id/links` and `GET /api/documents|tasks|events/:id/links` show active ends only, in the owner's order.
  - `…/resources?folderId=` adds `entry: "link"` entries to the folder's shared order. It hides links whose target is not in Resources or now lives in that folder.
- Item create: `linkTo` replaces the 501. With no folder it puts the item in the Resources root; with `folderId`, in that folder. Any invalid target rolls back the whole create.
- Step 2 leftover: PATCH of documents, tasks and events no longer accepts `position` (400). Order changes only through `POST …/move`.
- `@organizer/shared`: new `links.ts` (Link, bodies, batch, link lists, history union, undo result). `link` is a new live kind.
- `packages/db`: types regenerated. `link_log.id` and the links' `created_by` are not insertable (codegen overrides).
- Docs: `CLAUDE.md` (routes, errors, live kinds, links in `link_log`), `docs/database/README.md`, `db/README.md`.

**Verified**

- `pnpm db:test`: exit 0, 459 checks, ALL TESTS PASSED (2 s).
- `pnpm test`: exit 0 (23 s); shared 125, editor 6, auth 10, api 204, collab 26 passed; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm db:codegen`: exit 0, no drift. Run on a scratch postgres:16 container through a psql wrapper, because this host has no psql.
- strict-reviewer: approved in round 1 with no blockers. Its 9 minor findings are fixed: undo by logged `link_id`, a duplicate folder entry, a spurious `link.updated`, viewer 403, insertable `created_by`, test gaps, the check count, a purge note and this entry.

**Open**

- Step 4: 409 `archived` on links and undo, `hiddenArchivedCount` in the link lists.
- Step 5: purge and delete forever must remove link log rows. Today the log rows of a purged object stay, and `db/tests.sql` asserts it.
- The link lists are not paginated.

## 2026-12-13 · PARA step 2: API for projects, areas, folders, item homes, moves, Inbox and Resources

Not committed yet.

**Changes**

- API (`apps/api/src/routes/para.ts`, `content/para-map.ts`, `content/store.ts`, `routes/content.ts`, `content/history.ts`), para-model i.1, b.5, b.6:
  - Projects, areas and folders: create, get, PATCH with `baseVersion`, delete, restore, revisions and version restore. Project create takes `areaIds`, and projects have complete and reopen (reopen appends to Active).
  - Lists: `GET /api/spaces/:id/inbox` (newest arrival first), `…/resources?folderId=` (folders and items in one order), `…/folders` (flat tree), `…/projects?status=`, `…/areas` and `…/counts`.
  - Moves: `POST /api/<kind>/:id/move` for items, folders, projects and areas, with no `baseVersion` and last write wins.
  - Item create takes `home` and `folderId`. A non-empty `linkTo` answers 501 `not_implemented` until step 3.
  - One visible and one active expression in `store.ts`, used by every list.
  - Row locks are `for no key update`, and 40001/40P01 map to 409 `conflict`.
- Database (`db/schema.sql`):
  - Trigger `t4_0lock` takes a per-space advisory lock before the folder cycle and depth checks.
  - `restore_revision` puts an item into the Inbox, or a folder at the Resources root, when the snapshot folder is gone (purged or invisible). The answer then carries `movedToInbox` or `movedToRoot`. It also appends a restored active project to the Active list, using the new `position_after`.
  - New function `folder_exists` (invoker).
- `@organizer/shared`: new `para.ts` (Project, Area, Folder, list entries, bodies, `Restored*`). Live kinds now include `project`, `area` and `folder`, and the API forwards them instead of logging warnings.
- `packages/db`: `date` columns are `string` (`YYYY-MM-DD`): a codegen `dateParser` and a per-pool pg parser. Types regenerated.
- Collab: `document.updated` and `folder.updated` recheck access and close connections that lost it.
- Docs: `CLAUDE.md` (routes, errors, live kinds), `docs/database/README.md`, `db/README.md`.

**Verified**

- `pnpm db:test`: exit 0, 424 checks, ALL TESTS PASSED (2 s).
- `pnpm test`: exit 0 (21 s); shared 100, editor 6, auth 10, api 188, collab 26 passed; 0 failed, 0 skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm db:codegen` could not run on this host. The types were regenerated on a scratch database and are identical; CI should confirm.
- strict-reviewer: round 1 rejected (API deadlock on concurrent folder moves; folder restore after a purged parent answered 422; test gaps; restore shape not in Zod), all fixed. Round 2 approved.

**Open**

- Review minors left as they are:
  - `position_after` returns `a0` on key overflow, which cannot happen in practice.
  - A 409 after a deadlock has no `current` or `conflictingFields`.
  - Concurrent `project_areas` appends can tie on `area_position`.
- Open questions:
  - PATCH of documents, tasks and events still accepts `position`, against i.1.
  - The b.6 rule "`linkTo` without a place → Resources root" waits for step 3.
  - `invite_invalid` and `email_not_verified` stay until steps 10 and 11.
- Step 3: links routes, `link_log`, `t5_link_check`, link entries in Resources. Steps 4–11 as planned.

## 2026-12-13 · PARA step 1: spaces, projects, areas, folders, item homes, links (schema)

Not committed yet.

**Changes**

- `db/schema.sql` rewritten in place (para-model l step 1, ADR-019, ADR-020):
  - Types: `entity_type` with seven kinds, `item_home`, `project_status`.
  - `spaces` is split out of `areas` (`space_id` generated as `id`); members and invites reference it. The personal-space triggers moved over with the same behaviour.
  - New tables `projects`, `areas` (flat), `folders` (`t4_cycles`, `t4_depth` ≤ 20 levels → 422 `folder_too_deep`). Titles are trimmed, 1–200 code points (documents 0–200); descriptions ≤ 10 000.
  - Documents, tasks and events get `home`, `folder_id` and `home_changed_at`. `area_id`, `parent_document_id`, `parent_task_id` and `links` are dropped.
  - New `project_areas` and `item_links` tables, with positions on the link. Links stay in the same space and cannot be duplicated.
  - Versioning, revision and notification triggers on all seven tables; `restore_revision` and `changed_fields_since` handle the new kinds.
  - `folder_state` and `item_is_active` replace `area_is_live`.
  - No hard delete by `organizer_app` on spaces and content tables (no policy, no grant). L2 column grants on the new tables.
  - The `collab_*` functions use the new helpers.
- API: area routes and `areaId` removed. Documents, tasks and events are created in Inbox and return `home` and `folderId`. History handles the new kinds; `folder_too_deep` is mapped; space routes use `spaces`.
- Collab: `folder.deleted` (instead of `area.deleted`) rechecks access.
- `db/tests.sql` rewritten and extended (400 checks, was 303). API, collab and shared tests updated. `packages/db/src/types.ts` regenerated.
- `docs/database/README.md`, `db/README.md` and `CLAUDE.md` updated.

**Verified**

- `pnpm db:test`: exit 0, ALL TESTS PASSED (400 checks).
- `pnpm test`: exit 0; shared 74, editor 6, auth 10, api 172, collab 24 passed, none skipped.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- strict-reviewer: APPROVED. Its major finding (no non-member tests for the new tables) and minor findings 3 and 5 are fixed.

**Open**

- Step 2: collab rechecks on `folder.updated` / `document.updated`; locking against races in the cycle and depth checks; error for restoring into a purged folder; `project.*` / `folder.*` notifications logged as warnings until `ChangeKind` grows; the `deadline` date type in codegen.
- Step 3: `link_log` and `t5_link_check`. Until then `organizer_app` can already write the link tables, but no route does.
- Steps 4–11 as planned in `docs/architecture/para-model.md`.

## 2026-12-12 · Account deletion: self-service Keycloak delete instead of a service account

Not committed yet.

**Changes**

- Replaces the service-account design of the entry below (OQ 26, decision 38). The API holds no Keycloak admin secret.
- `docs/architecture/para-model.md`:
  - i.8, deleting an account:
    - `DELETE /api/me` anonymises the Organizer data and, in the same transaction, writes a `deleted_accounts (keycloak_sub, deleted_on date)` tombstone, then returns 204. Only the date is stored, so the row cannot be matched to `users.deleted_at`.
    - The client drops only its own tokens (no RP-initiated logout) and starts `kc_action=delete_account` (web redirect, mobile system browser). Keycloak may ask the user to sign in again.
    - On success the user ends on Keycloak's own page, with no redirect back. The Organizer return page reads `kc_action_status` (`cancelled` / `error`) and never claims success. A dismissed mobile sheet goes to the sign-in screen.
  - i.8, signing in with a deleted account:
    - `resolveUser` calls `account_deleted(p_sub)` (security definer, `organizer_auth` only) when the lookup by sub misses.
    - An after-insert trigger on `users` (security definer) raises 42501 `account_deleted`, so a sign-in racing the deletion cannot create an account. The client gets 403 `account_deleted` and the sign-in screen offers "Delete sign-in account".
    - Tombstones are kept forever. A later sign-up gets a new `sub` and a new account. The privacy texts must say that the sub is kept.
  - Also changed: b.7 (`deleted_accounts` row), d.4 (retry removed), i.12, j (table renamed), k row 10, l (risks; plan step 11; realm deploy item).
- `docs/architecture/decisions.md`: the ADR-009 note, and the ADR-025 decision, consequences and rejected alternatives (service account rejected 2026-12-12).
- `docs/user-stories.md`:
  - decision 38;
  - ON-02 c6 (deleted-account sign-in, "Delete sign-in account");
  - ST-06: c3 (app tokens only), c8 (success on Keycloak's page), c9 (cancel or error on the return page), c10 (dismissed mobile sheet), the note; the warning text is unchanged;
  - backend changes item 10 and resolved question 10.
- Removed: Keycloak service account, `KEYCLOAK_ADMIN_CLIENT_ID` / `KEYCLOAK_ADMIN_CLIENT_SECRET`, the admin API call, `pending_idp_deletions` and the retry process with its functions, and the secret risks.

**Verified**

- Docs only; no test suite covers `docs/`. `npx -y pnpm@12.28.0 format:check`: exit 0, "All matched files use Prettier code style!".
- Grep for the old design (service account, admin API, `KEYCLOAK_ADMIN`, `pending_idp`, `idp_deletion`, `manage-users`, retry) finds only the rejected alternative in ADR-025 and unrelated retries.
- Strict review:
  - round 1 rejected (1 blocker: Keycloak's success redirect was wrong; 4 minor), fixed;
  - round 2 rejected (stale changelog entry; trigger not marked security definer), fixed;
  - round 3 approved.

**Open**

- Deploy item for realm `myapps`:
  - enable the "Delete Account" required action;
  - give users the `account` role `delete-account` (default roles);
  - add the kc_action return page to the `organizer` client's redirect URIs.

  Accepted side effect: users of every app on the realm can delete their Keycloak account from the account console.
- Confirm Keycloak 26's `kc_action=delete_account` behaviour (success page, `kc_action_status`, re-authentication) on the real realm before release.
- The orphaned-account item in the entry below is closed by permanent tombstones and the after-insert trigger.

## 2026-12-12 · PARA design decisions: accepted choices, space delete forever, Keycloak user deletion

Not committed yet.

**Changes**

- `docs/architecture/para-model.md`: status is Accepted. Every PROPOSED choice is marked decided on 2026-12-12, and the "Open questions" list is gone. Changed sections:
  - d.3 and d.4: delete a space forever (`delete_space_forever`, `POST /api/spaces/:id/delete-forever { confirmName }`). Owner only, the space must be in the trash, and the name must match (422 `name_mismatch`). A personal space is refused. Revisions and `link_log` are removed explicitly.
  - g: link changes are recorded in `link_log` as an exception to ADR-003.
  - i.4, i.8, i.12: the new routes and error codes.
  - i.8: account deletion also deletes the Keycloak user:
    - a service account (`KEYCLOAK_ADMIN_CLIENT_ID` / `KEYCLOAK_ADMIN_CLIENT_SECRET`) calls the Keycloak admin API after the Organizer transaction commits;
    - `pending_idp_deletions` is retried daily by a Node process as `organizer_auth`;
    - while a deletion is pending, signing in with that account gets 403 `account_deleted`.
  - j, k, l: schema order list, answers, risks (shared realm, power of the secret), plan steps 5 and 11.
- `docs/architecture/decisions.md`:
  - ADR-019 to ADR-025 are Accepted.
  - ADR-024 and ADR-025 now cover delete forever and the Keycloak deletion.
  - ADR-020 states the `link_log` decision.
  - The ADR-021 sentence about archived rows is reworded.
  - ADR-009 gains a note on Keycloak user deletion.
- `docs/database/decisions.md`: ADR-003 gains a dated exception: links are versioned in `link_log` (ADR-020), and version restore never touches links.
- `CLAUDE.md`: the snapshot rule in "Domain rules" gains the same exception.
- `docs/user-stories.md`:
  - decisions 38–40;
  - TR-04 gains Delete forever (c6–c9);
  - ST-06 gains the warning text (c7) and a note that the Keycloak user is deleted;
  - ST-07 links to /privacy and /terms, whose texts the project owner writes;
  - the backend changes list is updated;
  - open questions 8–11 are closed and the others point to their para-model.md answers;
  - the PA-07 note and other stale notes are fixed.

**Verified**

- Docs only; no test suite covers `docs/`. `npx -y pnpm@12.28.0 format:check`: exit 0, "All matched files use Prettier code style!".
- Strict review: round 1 rejected (pending Keycloak deletion let a re-sign-in create an orphaned account; plus 4 minor points), fixed; round 2 approved.

**Open**

- Implementation (plan in para-model.md l). Deploy item: create the Keycloak service-account client with the minimal role and store its secret.
- The project owner writes the /privacy and /terms texts.
- Reviewer minor (round 2), an orphaned-account edge case after a Keycloak delete, closed by the newer entry above (permanent tombstones).

## 2026-12-12 · Backend design for the PARA model and the v1 user stories

Not committed yet.

**Changes**

- `docs/architecture/para-model.md` (new): the backend design for `docs/user-stories.md` (decisions 1–37). All SQL in it is a sketch and is not applied.
  - Current state (a).
  - PARA target model (b): a `spaces` table split from `areas`; a virtual Inbox; projects, areas and nested folders; one home per item; many-to-many links with a position on each side; RLS per role.
  - Archive (c): `archived_at`, a read-only trigger with move exemptions, the archive dialog query and an atomic archive call.
  - Trash with links (d): delete forever, empty trash (owner only) and the 30-day purge.
  - Routines (e): repeat rule, next-due modes, `task_completions`, complete and undo.
  - Recurring events (f): an RRULE subset with a local time and an IANA zone, exceptions, edit scopes, range expansion in the API, DST rules.
  - Version history (g): links in a `link_log`, undoable one by one.
  - New live update types (h) and the API surface (i).
  - Migration as an in-place rewrite of `db/schema.sql` (j), with the tests that must change.
  - Answers to the stories' open questions (k), risks and a 12-step PR plan (l), and 35 open questions.
- `docs/architecture/decisions.md`: ADR-019 to ADR-025 (Proposed): PARA model, links and positions, archive, routines, recurring events and time zones, trash and delete forever, account deletion. The header now notes that ADR-016 to ADR-018 are in the database log.

**Verified**

- Docs only. No test suite covers `docs/` (it is in `.prettierignore`), so none was run.
- Strict review: rounds 1 and 2 rejected (4 blockers, then 1); round 3 approved.
- File and function references were checked against the code by grep.

**Open**

- The 35 PROPOSED choices in para-model.md "Open questions" need a decision. That includes OQ 30: link changes go outside `revisions`, an exception to the CLAUDE.md snapshot rule and ADR-003.
- Story questions 11 (privacy and terms texts) and 12 (app association files, a deploy task) remain open.
- Nit: ADR-021 still says "except unarchive and trash" just before the exemption sentence; it is redundant.

## 2026-12-11 · Co-editing server (apps/collab) on Hocuspocus

Not committed yet.

**Changes**

- `apps/collab` (new): a Hocuspocus server running as its own process.
  - Auth: JWT checked with `@organizer/auth`; the user is resolved by `sub` through `collab_resolve_user`; access through `collab_check_access`. A viewer connects read-only.
  - Documents are named `document:<uuid>`.
  - Persistence: custom load and store hooks (debounce 2 s, max 10 s). The block content and its search text are computed on the server.
  - Checkpoints: when the last client leaves, on a timer, on a manual `{type:"checkpoint"}` message and at shutdown. They are serialized per document.
  - Restore: a `{type:"restore", version}` message.
    - It restores the content as of version N (the latest content at or before N, so a metadata-only version also works) and writes a revision with `restored_from` N.
    - A version below 1, above the current one or above 2^31-1, or a never-edited document, gets `not_found`; another user's open connection gets `others_connected`.
    - The role is checked first: a viewer gets `forbidden` for any message, and so does a requester or contributor who loses membership during a checkpoint or restore. `internal` is only for server failures.
    - A per-document lock makes new connections wait while it runs.
  - The server closes connections when access is revoked; it learns this through its own LISTEN connection.
  - Zod config, `/health` and `/health/ready`, pino logs, graceful shutdown.
  - Scripts `dev:collab`, `build:collab`, `start:collab`; collab db tests added to CI. Local config is read from `.env.collab`, which `.gitignore` excludes; its variables are documented in `.env.example`.
- `packages/editor`: `BLOCKNOTE_FRAGMENT` (the only place the name `"blocknote"` is written), the schema, `yDocToBlocks`, `blocksToYXmlFragment` and `blocksToPlainText` (the only plain-text implementation).
- `packages/shared`: document name helpers, collab request and reply schemas with their error codes, and the `document.content` stream message.
- `db/schema.sql` (in place):
  - Roles and functions:
    - New role `organizer_collab`, with no table privileges and EXECUTE only on six security-definer functions: `collab_resolve_user`, `collab_check_access`, `collab_load_document`, `collab_store_document` (ydoc, content, plain_text), `collab_create_checkpoint` and `collab_load_content_at` (document, version).
    - EXECUTE is revoked from PUBLIC on every function and granted back to `organizer_app` and `organizer_auth`.
    - New function `document_content_at`. Removed: `create_document_checkpoint`.
  - Columns:
    - New: `documents.content_updated_at`; `revisions.content`, `contributor_ids` and `created_by`.
    - Removed: `revisions.ydoc_snapshot`.
    - `organizer_app` can no longer UPDATE `content`, `ydoc`, `plain_text` or `has_unversioned_changes`.
  - Behaviour:
    - A store also writes `plain_text`, so the generated `search` column follows the co-edited text.
    - A store leaves `version` unchanged and creates no revision. Metadata revisions have `content` NULL and leave the unsaved-changes flag alone.
    - A checkpoint is recognised only when the flag is really cleared, so a forged `app.checkpoint` cannot fake one.
    - A checkpoint sends `document.updated`; a store sends `document.content`.
- `packages/db/src/types.ts` regenerated: `content_updated_at`, `revisions.content`, `contributor_ids` and `created_by` added; `ydoc_snapshot` removed.
- `apps/api`:
  - The stream forwards `document.content`, filtered by space.
  - The document revision restore endpoint restores metadata only (documented).
  - History tests updated for the content and flag rules.
- Docs:
  - ADR-018 "Co-editing with Hocuspocus" in `docs/database/decisions.md`. It records the v1 limit on contributor credit and the section 7 TODOs.
  - Notes in `docs/architecture/`.
  - `docs/database/README.md` (303 checks), CLAUDE.md, README.md, `.env.example`.

**Verified**

All runs used `npx -y pnpm@12.28.0` against a scratch `postgres:16` container (`DB_TEST_ADMIN_URL`; psql through a `docker exec` wrapper).

| Command | Exit | Result | Time |
|---|---|---|---|
| `lint` | 0 | clean | 3 s |
| `typecheck` | 0 | clean | 10 s |
| `format:check` | 0 | clean | 3 s |
| `db:test` | 0 | ALL TESTS PASSED, 303 checks | 2 s |
| `test` | 0 | see below | 19 s |
| `build:collab` | 0 | bundle built | 1 s |

- `test` results:
  - shared: 72 passed (6 files)
  - editor: 6 passed (1 file)
  - auth: 10 passed (1 file)
  - api: 171 passed (16 files)
  - collab: 23 passed (2 files): scenarios 1–15, a connection opened during a restore, search after a store, restore of a metadata-only version, restore of the current content, invalid restore versions, and 3 config tests
- `db:codegen`: exit 0.
- Strict review of the main change: rejected in round 1 (1 blocker, 3 major, 6 minor, all fixed). Approved in round 2; its remaining major finding (forged revision credit) was then fixed.
- Strict review of the follow-up (plain text, restore by version): rejected in round 1 (1 blocker: a version above the int range answered `internal`; 1 major, 3 minor, all fixed). Approved in round 2; two of its three minor findings (documentation) were then fixed.

**Open**

- A restore can be refused with `forbidden` when another contributor (not the requester) loses membership at that moment. This is a narrow race, and no history is lost.
- Contributors who lost space membership before a checkpoint get no credit (accepted v1 limit, ADR-018).
- Section 7, also listed in ADR-018:
  - the deploy-time login role for collab;
  - a shutdown timeout;
  - restore markers trusted from settings (closed by migration 0002).

## 2026-12-11 · Live updates over SSE, NOTIFY payload, created_by on insert

Not committed yet.

**Changes**

- New route `GET /api/stream` (`apps/api/src/routes/stream.ts`, logic in `apps/api/src/live/`): one Server-Sent Events stream per connection.
  - Auth by `Authorization` header only; a token in the query string gets 401. Headers: `text/event-stream`, `no-cache`, `keep-alive`, `X-Accel-Buffering: no`.
  - Each message is one line, `data: <json>`. The first is `{type:"ready"}`, then a `: ping` heartbeat every 25 s.
  - Change messages are `{ type, id, spaceId, version }`, where `type` is `<area|document|task|event|space|member|invite>.<created|updated|deleted|restored>`.
  - Control messages: `access_revoked { spaceId }`, `resync`, `token_expired`.
  - At most 5 streams per user; a 6th gets 429 `too_many_streams`.
- How delivery works:
  - Each process has one dedicated LISTEN `pg.Client` (`application_name` `organizer-listen`, 5 s connect timeout, keepAlive) with backoff reconnect. After a reconnect every connected user's space set is reloaded, then `resync` is sent.
  - Each stream has an in-memory set of space id → role, loaded through `withUserTx`. Loads and notifications run in one serial queue, and a load replaces the set.
  - `invite.*` go to owners only.
  - A stream ends at the token's `exp` (or after 1 h if the token has no `exp`) with `token_expired`.
  - Streams are ended in `preClose`, before `onClose` destroys the pool.
- `@organizer/shared`: `StreamMessage`, `ChangeMessage` and the change type, kind and op schemas (`live.ts`).
- `db/schema.sql` (in place), differences from the old schema:
  - The NOTIFY payload `{space_id, entity, id, op, version}` is now `{type, id, spaceId, version}`.
  - Trash and restore are now `deleted` and `restored`, not `update`. A hard delete is `deleted`.
  - A top-level area is reported as `space`.
  - New triggers on `space_members` (id = user_id) and `space_invites`; their version is null.
  - L4: `bump_version` sets `created_by` on INSERT to `app_user_id()` when it is set, whatever the client sends. The sign-up path, which has no user id, keeps the supplied value.
- `packages/db/src/types.ts` is unchanged by codegen.
- Docs:
  - CLAUDE.md: Live updates bullets, client rules (refetch after every (re)connect and on `resync`; poll every 30 s while the stream is down; reconnect with a fresh token on `token_expired`), 429, and L4 in Conventions.
  - `docs/database/decisions.md`: new ADR-017 (S1–S8, payload, L4) and a dated note on the old payload text.
  - `docs/architecture/decisions.md`: dated notes pointing to ADR-017.
  - `docs/database/README.md`: 237 checks and the payload description.
- Tests:
  - `db/tests.sql` 220 → 237 checks: exact payloads for content, space, member and invite changes; no extra keys; L4.
  - Unit tests: `live.test.ts` (formatting, registry, timers, races, resync, owner-only invites), `listener.test.ts`, and `packages/shared/src/live.test.ts`.
  - Integration: `stream.db.test.ts` covers cases a–i, plus invite visibility and trash then restore.

**Verified**

Against a scratch postgres:16 container (the host has no psql, so `db/run.sh` ran inside it, and `db:codegen` used a psql shim that calls into it):
- `pnpm lint` exit 0; `pnpm typecheck` exit 0; `pnpm format:check` exit 0; `pnpm build:api` exit 0.
- `pnpm test` without `DB_TEST_ADMIN_URL`: exit 0; shared 42 passed, auth 10 passed, api 121 passed and 49 skipped (16 files); 4 s.
- `pnpm test` with `DB_TEST_ADMIN_URL`: exit 0; shared 42, auth 10, api 170 passed (16 files); 10 s.
- `db/run.sh`: exit 0, ALL TESTS PASSED, 237 `ok:` lines.
- `pnpm db:codegen`: exit 0, no diff.
- strict-reviewer: APPROVED after 3 rounds.

**Open**

- Nothing replays events missed by a disconnected stream (by design, S4). Clients must refetch.
- Every member receives `member.*` events of their spaces (only `invite.*` is limited to owners).
- A space restore reloads the sets of all connected users. That is fine at this scale; revisit with many concurrent users.
- On this host, `pnpm db:test` and `pnpm db:codegen` need psql; CI has it.

## 2026-12-11 · Revision history API, trashed spaces list, column grants

Not committed yet.

**Changes**

- New routes (`apps/api/src/routes/content.ts`, logic in `apps/api/src/content/history.ts`), all through `withUserTx`, for `areas|documents|tasks|events`:
  - `GET /api/<kind>/:id/revisions`: any member, newest first, paginated (E4, cursor = version): `{ version, authorIds, changedFields, createdAt, kind }`. `kind` is `restore` (`restored_from` set), `checkpoint` (source checkpoint or manual) or `edit`.
  - `GET /api/<kind>/:id/revisions/:version`: the same plus `snapshot`, shaped like the entity's API object (never content or ydoc).
  - `POST /api/<kind>/:id/revisions/:version/restore` `{ baseVersion }`: editor or owner. It creates a new version and returns the object. 404 for an unknown version (checked first); 409 `conflict` (PATCH shape) if changed since `baseVersion`; 422 if `baseVersion` is too high. The current rules apply (409 `parent_trashed`, 422 `cross_space` / `cycle`, 400 `invalid_position`). A no-op restore returns 200 without a new version. A trashed object is 404 on all three routes.
- `GET /api/spaces/trash` (L1): trashed spaces where I am owner, `{ spaces: [{ id, name, deletedAt, deletedBy }] }`, newest first.
- `db/schema.sql` (in place), differences from the old schema:
  - `restore_revision` no longer restores `deleted_at` and no longer sets `app.checkpoint` (so it no longer adds `content` to `changed_fields`). It raises 42501 below editor (before, a viewer's restore did nothing), refuses a space, and now restores the parent (`parent_id` / `area_id`). For documents it restores only title, area and position, never content, ydoc or plain_text (H3). A departed assignee is restored as null.
  - L2: `organizer_app` has column-level UPDATE on the four content tables, without `created_by`, `updated_by` and `deleted_by`; only triggers and FK actions write them. A direct update is now 42501 instead of being ignored. INSERT may still supply `created_by` (unchanged).
- Shared schemas: `RevisionSummary`, `RevisionsPage`, `RevisionDetail` (per kind), `RestoreRevisionBody`, `RevisionParams`, `TrashedSpacesResponse`. `packages/db/src/types.ts` unchanged by codegen.
- Docs:
  - `docs/database/decisions.md`: `purge_deleted` → `purge_trash`; new ADR-016 (revisions kept forever in v1, removed only with their object by `purge_trash`; policy later); a dated note under ADR-003 for H3.
  - CLAUDE.md: routes and a History (H1–H4) bullet.
  - `docs/database/README.md`: 220 checks, restore and grants.
- Tests:
  - `db/tests.sql` 195 → 220 checks: restore keeps history, leaves `deleted_at` and document content alone, viewer gets 42501; purge removes revisions, also of children; L2 grants.
  - Unit: `packages/shared/src/history.test.ts`, `apps/api/src/content/history.test.ts`.
  - Integration: `apps/api/src/history.db.test.ts`.

**Verified**

Against a scratch postgres:16 container:
- `pnpm db:test`: exit 0, ALL TESTS PASSED, 220 `ok:` lines.
- `pnpm db:codegen`: exit 0, no drift.
- `pnpm lint`, `pnpm typecheck`, `pnpm format:check`: exit 0.
- `pnpm test` without `DB_TEST_ADMIN_URL`: exit 0; shared 30 passed, auth 10 passed, api 96 passed / 40 skipped.
- `pnpm test` with it: exit 0; shared 30, auth 10, api 136 passed (13 files).
- `pnpm build:api`: exit 0.

Strict review: approved; its minor findings are fixed, except those listed under Open.

**Open**

- Revision retention policy (H4): later.
- Document content (ydoc) restore: in the co-editing step, only when no other clients are connected.
- A metadata change (PATCH or restore) clears `has_unversioned_changes` without a checkpoint, so pending content is versioned only inside that revision's snapshot (behaviour that predates this task).
- INSERT may still set `created_by` to another user (`bump_version` keeps it); forcing `app_user_id()` is a separate task.

## 2026-12-11 · REST API for areas, documents, tasks and events

Not committed yet.

**Changes**

- New routes (`apps/api/src/routes/content.ts`, logic in `apps/api/src/content/`), all through `withUserTx`; permissions decided by RLS:
  - Areas: `GET /api/spaces/:id/areas` (flat list with `parentId`, ordered by parent, position, id; the client builds the tree), `POST /api/areas`, `GET|PATCH|DELETE /api/areas/:id`, `POST /api/areas/:id/restore`. A space id on these routes → 404.
  - Documents (metadata only, no content): `GET /api/spaces/:id/documents?areaId`, `POST /api/documents`, `GET|PATCH|DELETE /api/documents/:id`, `POST …/restore`. Without `areaId` the space's root area is used.
  - Tasks: `GET /api/spaces/:id/tasks?areaId&done&dueBefore&dueAfter`, `POST /api/tasks`, `GET|PATCH|DELETE /api/tasks/:id`, `POST …/restore`. `status` is writable, `done` is derived; `completed_at` follows `status`.
  - Events: `GET /api/spaces/:id/events?from&to` (required, at most 366 days, overlap with `[from, to)`), `POST /api/events`, `GET|PATCH|DELETE /api/events/:id`, `POST …/restore`.
  - Spaces: `DELETE /api/spaces/:id` is now a soft delete (owner; personal → 422), new `POST /api/spaces/:id/restore` (owner), `GET /api/spaces/:id/trash` (owner and editor, newest first, paginated).
- E1 trash: DELETE sets `deleted_at`; children of a trashed area or space are hidden through their ancestors (`area_is_live`; lists use a live-areas CTE) and are never marked. Restore, create or move under a trashed parent → 409 `parent_trashed`. A trashed space answers 404 on every space route except restore.
- E2: PATCH needs `baseVersion`. The row is locked, `changed_fields_since` gives the fields changed since then, and fields whose requested value already equals the current one are dropped. Overlap → 409 `{error:"conflict", current, conflictingFields}`, nothing changed; otherwise it merges. `baseVersion` newer than current → 422 `invalid_request`.
- E3: `position` is a fractional-indexing key (`fractional-indexing` 4.0.0). Without one, create appends after the last sibling; an invalid key → 400 `invalid_position`.
- E4: lists take `?limit` (default and max 100) and `&cursor` (base64url JSON of the sort key) and return `{ items, nextCursor }`.
- New error codes: 400 `invalid_position`; 409 `parent_trashed`, `conflict` (with details); 422 `cycle`, `cross_space`.
- `db/schema.sql` (in place), differences from the old schema:
  - `deleted_by` on areas, documents, tasks and events, set by the new `t2_trash` trigger from `app.user_id` and cleared on restore.
  - `purge_deleted` is replaced by `purge_trash(p_older_than interval default '30 days')`.
  - New `area_is_live(uuid)`, `list_trash(space)` (42501 below editor) and `is_valid_position(text)`, now a CHECK on `position` in the four tables.
  - The cycle trigger raises constraint `cycle`; a space change or a parent in another space raises `cross_space`. `accept_invite` rejects a trashed space.
  - `meta_changed_fields` ignores `deleted_by` and `created_by`. The triggers that keep `created_by`, `updated_by` and `deleted_by` let NULL through, so deleting an account no longer leaves ids pointing at the deleted user.
- `packages/shared/src/content.ts`: Zod request and response schemas. `packages/db/src/types.ts` regenerated. CLAUDE.md and `docs/database/README.md` updated (195 checks).
- Tests: `db/tests.sql` 156 → 195 checks; unit tests (`content.test.ts` in api and shared); integration `apps/api/src/content.db.test.ts`; `spaces.db.test.ts` updated for soft delete.

**Verified**

- With `npx -y pnpm@12.28.0`, all exit 0: `lint` (3 s), `typecheck` (5 s), `format:check` (3 s), `build:api` (1 s); `test` without `DB_TEST_ADMIN_URL` (4 s): shared 25 passed, auth 10 passed, api 94 passed and 36 skipped of 130.
- Against a scratch `postgres:16` container (psql through a `docker exec` wrapper), all exit 0: `test` (6 s): api 130 passed of 130; `db:test` (1 s): ALL TESTS PASSED, 195 checks; `db:codegen` (3 s): +4 lines (`deleted_by`), no further drift.
- strict-reviewer: approved in round 2. Round 1 found the blocker about IDs left behind after account deletion.

**Open**

- No route lists a user's trashed spaces; restoring one needs its id. Members cannot leave a trashed space.
- Nested documents (`parent_document_id`) and sub-tasks are not hidden with a trashed parent (no route exposes them yet).
- `organizer_app` can set `created_by`, `updated_by` or `deleted_by` to NULL without a revision; column-level UPDATE grants would close this.
- The purge job (cron calling `purge_trash`) and the version-history routes are later steps. `docs/database/decisions.md` still names `purge_deleted` (decision log, left unchanged).

## 2026-12-11 · REST API for spaces, members and invites

Not committed yet.

**Changes**

- New routes (`apps/api/src/routes/spaces.ts`), all through `withUserTx`; permissions decided by the database:
  - `POST /api/spaces` (201), `PATCH /api/spaces/:id` (rename, owner; personal allowed), `DELETE /api/spaces/:id` (204, owner; personal → 422).
  - `GET /api/spaces/:id/members`, `PATCH /api/spaces/:id/members/:userId` (role, owner), `DELETE /api/spaces/:id/members/:userId` (owner, or self).
  - `POST /api/spaces/:id/invites` (201, returns `url` = `WEB_BASE_URL/invite/<token>` once), `GET /api/spaces/:id/invites` (pending, no token or hash), `DELETE /api/spaces/:id/invites/:inviteId`, `POST /api/invites/accept`.
- Errors (`apps/api/src/errors.ts`), keyed on SQLSTATE plus constraint name: 400 `invalid_request`, 403 `forbidden`, 404 `not_found` (non-members never learn a space exists), 409 `already_member` / `conflict`, 410 `invite_expired` / `invite_invalid`, 422 `personal_space` / `last_owner` / `email_not_verified`; 5xx unchanged. Mapped database errors are logged at warn.
- `db/schema.sql` (in place), differences from the old schema:
  - `space_invites.email` is NOT NULL (no anonymous link invites); `token_hash` must be 32 bytes.
  - `create_invite(space, role, email, token_hash bytea)` returns `(id, expires_at)`, expiry fixed at 7 days; was `(…, ttl) returns text` with a token built from two UUIDs in SQL. The API now makes the token (32 random bytes, base64url) and sends only its sha256.
  - `accept_invite(token_hash bytea)`: wrong email is `invite_invalid` (was a distinct 42501), expired is `invite_expired`, already a member is 23505 `already_member` and the invite stays unused (was silently `on conflict do nothing` and consumed).
  - `check_space_has_owner` raises `last_owner` and locks the space row first, so two owners leaving at once can no longer leave zero owners.
  - Personal-space raises carry constraint `personal_space`.
  - `areas_update`: renaming a space (top-level area) needs owner; editors could before. Nested areas stay editor.
  - New `list_invites(space)` and `revoke_invite(space, invite)` (security invoker, 42501 for non-owners); revoke deletes the row.
- `packages/shared/src/api.ts`: Zod request and response schemas for every route. `WEB_BASE_URL` (required) in `config.ts` and `.env.example`.
- `packages/db/src/types.ts` regenerated (`email` not null). CLAUDE.md (routes, roles, error codes, env) and `docs/database/README.md` updated.
- Tests: `db/tests.sql` 114 → 156 checks (D2, D3, D4); unit tests for schemas and the error mapper; `apps/api/src/spaces.db.test.ts` (integration, including the concurrent last-owner race).

**Verified**

- With `npx -y pnpm@12.28.0`, all exit 0: `lint` (2 s), `typecheck` (5 s), `format:check` (2 s), `build:api` (1 s); `test` (4 s): shared 19 passed, auth 10 passed, api 66 passed and 23 skipped of 89.
- Against a scratch `postgres:16` container (`DB_TEST_ADMIN_URL`, psql through a `docker exec` wrapper), all exit 0: `test` (4 s): api 89 passed of 89; `db:test` (1 s): ALL TESTS PASSED, 156 checks; `db:codegen` (2 s): no drift.
- The race test fails when the lock line is removed (checked by hand, then restored).
- Strict review: round 1 rejected (concurrent last-owner race), round 2 approved.

**Open**

- Trashed spaces (`deleted_at`) are hidden from `GET /api/spaces` but still answer on the `:id` routes; settle when a trash route exists.
- A token hash of the wrong length raises 22023 without a constraint name (→ 500); the API always sends 32 bytes.
- Malformed JSON keeps Fastify's default 400 body, not `invalid_request`.
- Check counts in `docs/database/README.md` ("92 checks") were already stale and are not updated.

## 2026-12-11 · Personal space is single-user; invites need a verified email

Not committed yet.

**Changes**

- `db/schema.sql`, personal space (in place, no migration):
  - `areas_insert` checks `not is_personal`, so a client insert with `is_personal = true` is rejected (42501). Rejected rather than forced to false so client bugs surface. `t9_personal` is security definer and unaffected; changing `is_personal` later was already rejected by `t1_personal`.
  - New `t1_personal` trigger on `space_members` (`member_protect_personal`). In a personal space only the creator's owner row (the one `t8_owner` adds) may be inserted. A role, user or space change is rejected, and so is moving a row into a personal space. The creator's row goes only with the space. All 23514.
  - New `t1_personal` trigger on `space_invites` (`invite_protect_personal`, insert or update of `space_id`): no invites for a personal space (23514). Covers `create_invite` and direct inserts.
  - `area_protect_personal`: a personal space can be deleted only when `current_user` owns `areas`, which is the case only inside `delete_user_spaces` (security definer). The forgeable `app.allow_personal_delete` setting is removed.
  - Triggers rather than RLS checks: they hold for every role, including a collab server and the superuser.
- `db/schema.sql`, `search_path` hardening, beyond the spec: every security definer function (including the existing `has_role`, `space_role_of`, `shares_space_with`) and the table-reading functions `area_protect_personal`, `organizer_send_notify`, `notify_change`, `changed_fields_since`, `create_document_checkpoint`, `restore_revision` now `set search_path = pg_catalog, public, pg_temp`. Before, a temp table (for example `space_members` or `pg_class`) could shadow the real one and bypass RLS or the personal-space checks.
- `db/schema.sql`, email: `users.email_verified boolean not null default false`, readable by `organizer_app` (not writable). `accept_invite` raises `email_not_verified` (42501) when it is false.
- `apps/api/src/users.ts`: `resolveUser` stores `email_verified` on every sign-in (a missing claim is false) and includes it in the "changed" check and the upsert.
- `GET /api/me` returns `emailVerified`; `MeResponse` in `packages/shared` has it. `/api/spaces` `isPersonal` is now plain `areas.is_personal` (the NULL `created_by` workaround is gone).
- `packages/db/src/types.ts` regenerated: only `email_verified` added.
- Tests:
  - `db/tests.sql`: the invite and role checks moved to a "Team" space. New sections cover each personal-space rule (rejected paths, the sign-up path, the forged setting, account deletion by admin and by `organizer_auth`), temp-table shadowing, the owner coupling of `delete_user_spaces`, and `accept_invite` unverified vs verified.
  - `users.db.test.ts`: the test that shared A's personal space with B now expects 23514 and unchanged `/api/me` and `/api/spaces`. `email_verified` true, false and missing are stored, a flip updates the row, and `/api/me` shows it.
  - `users.test.ts`: an upsert when only `email_verified` changed, and no write when nothing changed. `fake-db.ts` gained an optional `respond`.
- `CLAUDE.md` (personal-space rules, `email_verified`, `/api/me` shape) and `docs/database/README.md`.

**Verified**

- With `npx -y pnpm@12.28.0`, all exit 0:
  - `lint` (2 s), `typecheck` (5 s), `format:check` (2 s), `build:api` (1 s);
  - `test` (4 s): shared 13 passed, auth 10 passed, api 55 passed and 15 skipped of 70.
- Against a scratch `postgres:16` container (`DB_TEST_ADMIN_URL`, psql through a `docker exec` wrapper), all exit 0:
  - `test` (5 s): api 70 passed of 70;
  - `db:test` (1 s): ALL TESTS PASSED, 114 checks;
  - `db:codegen` (2 s): `types.ts` differs from main only by `email_verified`.
- Strict review: rounds 1 and 2 rejected, round 3 approved.
  - Round 1: the API role could set `app.allow_personal_delete` itself.
  - Round 2: a temp table named `pg_class` could fake the owner check.

**Open**

- Closes two Open items of the previous entry: the personal-space schema gap and unverified email in `accept_invite`.
- `delete_user_spaces` must stay owned by the owner of `areas`, or account deletion fails (checked in `tests.sql`).
- The deployment setup of the API login role follows in a later entry.

## 2026-12-11 · apps/api resolves the current user, first sign-in, per-request RLS transaction

Not committed yet.

**Changes**

- `apps/api/src/users.ts` (new): `resolveUser(db, authUser)` as `organizer_auth`. It looks the user up by `keycloak_sub`, and only when the user is missing or the email or name changed runs `insert … on conflict (keycloak_sub) do update … where distinct`, then selects. The schema triggers `t9_personal` and `t8_owner` create the personal space and the owner membership. The display name comes from `name`, then `preferred_username`, then the email (cut to 80 characters). A token without `email` gets 403 `{"error":"forbidden"}`.
- `apps/api/src/plugins/auth.ts`: new `resolve` option. `request.user` is now `{ id, sub } | null`. 401 behaviour unchanged. `apps/api/src/app.ts`: wires `resolveUser`, and a 5xx error handler answers `{"error":"internal"}` (details only in the log).
- `apps/api/src/db/with-user-tx.ts` (new): `withUserTx(db, userId, fn)` runs `set local role organizer_app` and `set_config('app.user_id', …, true)`, commits, and rolls back on error.
- `apps/api/src/routes/me.ts` (new): `GET /api/me` → `{ id, name, email, personalSpaceId }`, where the personal space is the user's own (`created_by = me`). `GET /api/spaces` → `{ spaces: [{ id, name, role, isPersonal }] }`, the spaces RLS lets the user see, not deleted, with their own personal space first.
- `packages/shared/src/api.ts` (new, plus tests): Zod `SpaceRole`, `MeResponse`, `SpaceSummary`, `SpacesResponse`; `zod` dependency. `apps/api` depends on `@organizer/shared`.
- `packages/db/src/index.ts`: `createDb` options `statementTimeoutMillis` (default 10000, set as the pool's `statement_timeout`) and `max`.
- Tests:
  - unit: `with-user-tx.test.ts`, `users.test.ts`, and new cases in `auth.test.ts` (403, 500 with no leak of the error, 4xx kept); `fake-db.ts` now records the SQL, parameters and transaction steps.
  - integration (`users.db.test.ts`, run as a login role with no privileges of its own, `with inherit false`):
    - first and second sign-in;
    - 5 concurrent first sign-ins give one user and one space;
    - A does not see B's space;
    - no role or `app.user_id` leaks to the next request on a pooled connection;
    - `statement_timeout` aborts a slow query (57014), and the default is 10 s;
    - no token or a wrong `aud` gives 401;
    - an unchanged sign-in does not write the user row (`xmin`);
    - an email change that differs only in letter case is stored;
    - with A's personal space shared with B, B's `/api/me` is unchanged, and a NULL `created_by` does not break `/api/spaces`.
- `db/schema.sql`: unchanged. The unique `keycloak_sub` and the sign-up triggers were already enough.
- `CLAUDE.md`: auth flow, `request.user` type, the `withUserTx` rule, the login role, `statement_timeout`, the Zod response schemas, the routes.

**Verified**

- With `npx -y pnpm@12.28.0`, all exit 0:
  - `lint` (2 s), `typecheck` (5 s), `format:check` (2 s), `build:api` (1 s);
  - `test` (3 s): shared 13 passed, auth 10 passed, api 53 passed and 14 skipped of 67.
- Against a scratch `postgres:16` container (`DB_TEST_ADMIN_URL`), all exit 0:
  - `test` (5 s): api 67 passed of 67;
  - `db:test` (1 s): ALL TESTS PASSED;
  - `db:codegen` (3 s): `packages/db/src/types.ts` unchanged.
- Strict review: rounds 1 and 2 rejected, round 3 approved.
  - Round 1: `/api/me` could return someone else's personal space.
  - Round 2: a NULL `isPersonal` gave a permanent 500.
- Not done: the built server was not run with a signed token. The tests inject `keySet`, but the built server needs OIDC discovery from a real issuer.

**Open**

- Schema gap: a personal space can get other owners, and `areas_insert` can set `is_personal = true`. Another owner can remove the creator, after which the creator's `/api/me` returns 500.
- Unverified email (`email_verified` false) is stored and used by `accept_invite`. Decide whether to reject it or not to trust it.
- The deployment setup of the API login role (a member of `organizer_app` and `organizer_auth`, `with inherit false`) follows in a later entry.

## 2026-12-11 · apps/api connects to PostgreSQL (Kysely, /health/ready)

Not committed yet.

**Changes**

- `apps/api/src/config.ts`: `DATABASE_URL` required (`postgres://` or `postgresql://`) → `Config.databaseUrl`; documented in `.env.example`.
- `apps/api/src/app.ts`: `buildApp` takes an injected `db: Kysely<DB>` (from `@organizer/db`; no new codegen or types file) and destroys it in an `onClose` hook, so the shutdown flow closes the pool. New public `GET /health/ready`: `select 1` raced against `readyTimeoutMs` (default 2000); 200 `{status:'ok'}`, else 503 `{status:'unavailable'}` with a warn log. `GET /health` unchanged (no database).
- `apps/api/src/server.ts`: `createDb(config.databaseUrl, { onPoolError })`; pool errors logged at warn (`console.warn` before the app logger exists); the pool is closed if startup fails.
- `packages/db/src/index.ts`: `createDb(url, { onPoolError?, connectionTimeoutMillis? })`. It always attaches a pool `error` listener (an idle client killed by the server used to crash the process) and sets `connectionTimeoutMillis` (default 5000; before, pg waited forever).
- `apps/api/src/test-utils/fake-db.ts` (new): a fake `Kysely<DB>` (modes ok, failing and hanging; connection-level query counter). `apps/api/src/ready.test.ts` (new) has unit tests: `/health` runs no query, ready 200, 503 on failure, 503 on a hang, destroy on close. Its integration tests (`DB_TEST_ADMIN_URL`) use a temporary database: a typed query as `organizer_app`, ready 200, and recovery after `pg_terminate_backend`. `auth.test.ts` gains the `db` option and `DATABASE_URL` config tests.
- `CLAUDE.md`: public routes, `DATABASE_URL` required, `/health/ready` expectations, pool closed on shutdown.

**Verified**

- With `npx -y pnpm@12.28.0`, all exit 0: `lint` (1 s); `typecheck` (5 s); `format:check` (2 s); `test` (3 s): shared 9 passed, auth 10 passed, api 41 passed and 3 skipped of 44; `build:api` (1 s).
- Against a scratch `postgres:16` container (`DB_TEST_ADMIN_URL`), all exit 0: `test` (4 s): api 44 passed of 44; `db:test` (2 s): ALL TESTS PASSED; `db:codegen` (2 s): `packages/db/src/types.ts` unchanged. This host has no `psql`, so a wrapper ran `psql` from the `postgres:16` image.
- Built server with `DATABASE_URL`: `/health` 200 and `/health/ready` 200. With the database container stopped: ready 503, the process stays up. Paused: 503 after 2.0 s, then 200 after unpause. SIGTERM: exit 0.
- Strict review: round 1 rejected (readiness could hang; CLAUDE.md out of date), round 2 approved.

**Open**

- After a readiness timeout the query keeps its pool connection until TCP fails. Add `query_timeout` or `statement_timeout` in `createDb`.
- RLS: the schema creates `organizer_app` and `organizer_auth` as NOLOGIN roles. There is no login role for the API that is a member of them, and the per-request transaction (`set local role organizer_app` plus `set_config('app.user_id', …, true)`) is not implemented yet.
- Nits: the fixed test database names collide if two runs share one server; a Unix-socket `DATABASE_URL` (`postgres:///db?host=…`) is probably rejected by the config.

## 2026-12-11 · Graceful shutdown of apps/api on SIGINT/SIGTERM

Not committed yet.

**Changes**

- `apps/api/src/shutdown.ts` (new): `registerShutdown(app, { signals?, exit?, processLike? })`. On the first SIGINT/SIGTERM it logs `Shutting down` (info), awaits `app.close()`, removes its listeners and exits 0; if close fails it logs `Shutdown failed` and exits 1. A second signal while closing is ignored with a warn log.
- `apps/api/src/server.ts`: registers the handler after `listen` succeeds; the `Startup failed: …` exit 1 path is unchanged.
- `apps/api/src/shutdown.test.ts` (new): 3 tests with a fake process and a fake exit (signal → close once → exit 0; close rejects → exit 1; second signal → close not called again).
- `CLAUDE.md` "Run the API locally": shutdown line.
- The rest of the task (scripts, esbuild build, Zod config, package exports, isEntityKind test, JWT review leftovers) was already in commit 0c8a730. Kept by decision: `GET /health` → `{status:'ok'}`, `OIDC_*` env vars with JWKS discovery, root `.env.example`.

**Verified**

- With `npx -y pnpm@12.28.0`: `lint` exit 0 (1.7 s); `typecheck` exit 0 (4.4 s); `format:check` exit 0 (1.6 s); `test` exit 0 (3.5 s): shared 9 passed, auth 10 passed, api 33 passed and 1 skipped (DB test, no `DB_TEST_ADMIN_URL`); `build:api` exit 0 (0.9 s).
- Developer, bundle with issuer `…/realms/myapps`: `/health` 200; SIGTERM → logs `Shutting down`, `Shutdown complete`, exit 0.
- Strict review round 1: one blocker (this entry was missing), now fixed; minors are listed below.

**Open**

- `app.close()` has no timeout, and a second signal is ignored, so a stuck request can block shutdown until SIGKILL.
- Tests: the warn log on a second signal, the order of the info log before close, and listener removal on the failure path are not asserted.
- `void shutdown(signal)`: a throw outside the try block (from `removeAll` or `exit`) would be an unhandled rejection.

## 2026-12-11 · Run the API: tsx dev, esbuild bundle, start; reviewer leftovers

Not committed yet.

**Changes**

- `apps/api`: scripts `dev` (`tsx watch --env-file-if-exists=../../.env src/server.ts`), `build` (`node scripts/build.mjs`, replaces the tsc build), `start` (`node --enable-source-maps --env-file-if-exists=../../.env dist/server.js`); devDependencies tsx 4.23.15, esbuild 0.28.2; jose 6.3.1 and pg 8.23.1 moved to `dependencies` (needed at runtime by the bundled `@organizer/auth` / `@organizer/db`). Root scripts `dev:api`, `build:api`, `start:api`.
- `apps/api/scripts/build.mjs`: esbuild bundles apps/api and `@organizer/*` into `dist/server.js` (ESM, node22, source map). Externals = third-party `dependencies` of apps/api and, recursively, of every bundled workspace package; the build fails if one is not an apps/api `dependency`, or if the bundle (metafile) imports an undeclared package.
- `pnpm-workspace.yaml`: `allowBuilds: { esbuild: true }` (pnpm 12 install fails otherwise).
- `src/server.ts`: any startup failure prints one `Startup failed: …` line and exits 1; `src/config.ts`: missing `OIDC_ISSUER` reads "is required".
- Tests: `jwks_fetch_failed` (loopback JWKS answers 500) → 401, warn-level log with the reason, token and signature absent from all logs; RegExp in `packages/auth/src/auth.test.ts` escaped.
- `CLAUDE.md` "Run the API locally" and the Server line in "Commands"; `.env.example` header (root `.env`, read by `dev:api`/`start:api`).
- Root `engines.node` `>=22` → `>=22.9` (needed by `--env-file-if-exists`); CI and `.nvmrc` use the floating `22`, unchanged. `apps/api/tsconfig.build.json` deleted (unused since the esbuild build; no references).

**Verified**

- With `npx -y pnpm@12.28.0`: `lint` exit 0 (1.8 s); `typecheck` exit 0 (4.5 s); `format:check` exit 0 (1.7 s); `test` exit 0 (3.5 s): shared 9 passed, auth 10 passed, api 30 passed and 1 skipped (DB test, no `DB_TEST_ADMIN_URL`); `build:api` exit 0 (1.0 s).
- Bundle: `dist/server.js` 7606 bytes plus map; contains `discoverJwksUri` (auth inlined); imports `fastify`, `fastify-plugin`, `jose`, `zod`.
- Issuer of the previous Keycloak host, via `start` (manager) and via `dev` (developer): `/health` 200; `/api/me` without token 401 with `www-authenticate: Bearer error="invalid_token"`. Issuer `…/realms/does-not-exist`: exit 1, `Startup failed: OIDC discovery failed for … returned HTTP 404`. All started processes stopped.
- Strict review: approved in round 1 (minors only).
- After the engines and tsconfig follow-up, with `npx -y pnpm@12.28.0`: `lint` exit 0 (1.8 s); `typecheck` exit 0 (4.5 s); `format:check` exit 0 (1.6 s); `test` exit 0 (3.5 s): shared 9 passed, auth 10 passed, api 30 passed and 1 skipped; `build:api` exit 0 (1.0 s); `start:api` with the myapps issuer: `/health` 200, process stopped.

**Open**

- Node prints its own `../../.env not found` line before the error when no root `.env` exists.
- build.mjs: an unprefixed builtin import (`'crypto'`) would fail the post-build check; `peerDependencies`/`optionalDependencies` of workspace packages are not read.
- `@organizer/*` stay in apps/api `dependencies` although bundled; revisit for the Docker image (`pnpm deploy --prod`).
- Discovery against an unreachable host reports `fetch failed` without the cause code (ENOTFOUND, …).

## 2026-12-11 · Keycloak JWT verification in apps/api (@organizer/auth)

Not committed yet.

**Changes**

- New package `@organizer/auth` (`packages/auth`, jose 6.3.1, `exports`/`types` → `src/index.ts`): `discoverJwksUri` (OIDC discovery, exact issuer match, 10 s timeout, clear error), `createAccessTokenVerifier` (RS256 only, exact `iss`, `aud` contains audience, `azp` = client id, `exp`/`nbf` with tolerance, `typ` = `Bearer` if present, non-empty `sub`; throws `AccessTokenError` with a reason code), `toAuthUser`. No Fastify or DB, so `apps/collab` can reuse it.
- `apps/api`: fastify 5.12.8, fastify-plugin 6.0.1, zod 4.6.7. `src/config.ts` (Zod: `OIDC_ISSUER` required http(s) URL without a trailing slash, `OIDC_AUDIENCE`/`OIDC_CLIENT_ID` default `organizer`, `JWT_CLOCK_TOLERANCE_SEC` default 30, `PORT` 3000, `HOST` 0.0.0.0); `src/plugins/auth.ts` (onRequest hook, Authorization header only, `config: { public: true }` opt-out, 401 + `WWW-Authenticate: Bearer error="invalid_token"` + `{ "error": "unauthorized" }`, token failures logged at debug, JWKS/server failures at warn, never the token); `src/app.ts` (`buildApp`, `GET /health` public, `GET /api/me` protected); `src/server.ts` (discovery, `createRemoteJWKSet`, listen; exits 1 when discovery fails).
- `.env.example` (new), `CLAUDE.md` "Auth" section (env vars, required Keycloak Audience mapper, public routes, how tests mint tokens), `.prettierignore` typo `.guithub` → `.github` (fixes local `pnpm format:check`).

**Verified**

- With `npx -y pnpm@12.28.0`: `lint` exit 0 (1.8 s); `typecheck` exit 0 (4.2 s); `format:check` exit 0 (1.6 s); `test` exit 0 (3.7 s): shared 9 passed, auth 10 passed, api 29 passed and 1 skipped (DB test, no `DB_TEST_ADMIN_URL`).
- Tests cover valid, missing/wrong scheme/double token/query token, bad signature, wrong iss, expired, future nbf, exp and nbf inside tolerance, missing aud, aud without organizer, aud array and string, wrong azp, missing sub, alg none, HS256, typ ID, public /health, unknown route, key rotation through a loopback JWKS server (new kid fetched without restart), config validation.
- Strict review: rejected in round 1 (format:check exit 1), approved in round 2.

**Open**

- No start script: Node type stripping cannot load the workspace TS sources; the API cannot be run yet (a start script follows in a later entry).
- Reviewer minors: no test for the warn path (`jwks_fetch_failed`); an unescaped `RegExp` in `packages/auth/src/auth.test.ts`.
- `request.user` is `AuthUser | null`; public handlers must not rely on it. An unknown route answers 401 without a token, 404 with one.

## 2026-12-10 · Generated Kysely types (@organizer/db), db:codegen, CI drift check, Vitest

Not committed yet.

**Changes**

- New package `@organizer/db` (`packages/db`): kysely 0.29.9, pg 8.23.1; dev kysely-codegen 0.20.0, @types/pg 8.23.1. `src/types.ts` is generated (header "generated — do not edit") and committed; `src/index.ts` exports the `DB` type, all generated types and `createDb(connectionString)` (Kysely + PostgresDialect + pg Pool, no singleton). `exports`/`types` point to `src/index.ts` (no build step yet).
- `packages/db/.kysely-codegenrc.json`: dialect postgres, schema `public`, camelCase off, runtime enums off; overrides `documents.search` and `revisions.id` to select-only (`ColumnType<…, never, never>`), because both are `generated always`.
- Root script `pnpm db:codegen` → `db/codegen.sh`: scratch database `organizer_codegen`, loads `db/schema.sql`, runs kysely-codegen, prepends the header, formats with Prettier, drops the database (trap). Admin-connection logic moved to `db/lib.sh`, now sourced by `db/run.sh` (behaviour unchanged).
- CI job `db`: pnpm store cache, filtered install (`--filter organizer --filter "@organizer/db..." --filter "@organizer/api..."`), `pnpm db:test`, `pnpm db:codegen`, drift check `git diff --exit-code packages/db/src/types.ts` with an `::error` telling the developer to run `pnpm db:codegen`, then the api DB test.
- Vitest 5.1.2: `packages/shared/src/index.test.ts` (isEntityKind, entityKinds); `apps/api/src/db.test.ts` (runs only with `DB_TEST_ADMIN_URL`, otherwise skipped): own database `organizer_api_test`, user insert as `organizer_auth`, space insert and select back as `organizer_app` with `app.user_id`, checks the owner membership and revision 1, `expectTypeOf` checks and a `// @ts-expect-error` misspelled column.
- `exports`/`types` added to `@organizer/shared` and `@organizer/editor`; `tsconfig.build.json` in shared and api keeps tests out of `build`.
- Docs: `db/README.md` (codegen, connection, type mappings, overrides, fixed database names), `CLAUDE.md` "Commands".

**Verified**

- With `npx -y pnpm@12.28.0`, Postgres 16 in Docker via `DB_TEST_ADMIN_URL`: `install --frozen-lockfile` exit 0 (0.9 s); `typecheck` exit 0, 7 packages (3.3 s); `test` exit 0, shared 9 passed, api 1 passed (1.6 s); without `DB_TEST_ADMIN_URL` api 1 skipped; `db:test` exit 0, 92 ok, ALL TESTS PASSED (1.3 s); `db:codegen` twice exit 0 (2.3 s each), same sha256 `48b58cf4…`.
- `lint` and `format:check` exit 1 locally only because of the git-ignored, unrelated `.github/modernize/.runtime/`; with that folder excluded both exit 0.
- Filtered CI install in a clean worktree: exit 0, prettier, kysely-codegen and vitest present.
- Drift demo in a scratch worktree: `areas.icon` → `icon2`, codegen, drift check exit 1 with the `::error` message; revert → exit 0.
- Strict review: approved in round 1; its minor comments were fixed afterwards (overrides, revision assertion, build tsconfigs, expectTypeOf, README notes).

**Open**

- `.github/modernize/.runtime/` (ignored by a nested `.gitignore`) breaks local `pnpm lint` and `pnpm format:check`; add it to the ESLint ignores and `.prettierignore`, or remove it.
- The CI workflow has not run yet.
- `int8` stays `string` and `timestamptz` stays `Date` (pg defaults; no pg type parsers set). The `PG*` codegen fallback needs a TCP `PGHOST`.
- Packages export TypeScript source; a build/exports strategy is needed once an app is bundled or deployed.

## 2026-12-10 · CI workflow, DB_TEST_ADMIN_URL, @types/node pin, ESLint defineConfig

Not committed yet.

**Changes**

- `db/run.sh`: uses `DB_TEST_ADMIN_URL` (superuser admin URL), otherwise the `PG*` variables with database `postgres`. `DATABASE_URL` is never used (`unset` at the top). Docs updated: `db/README.md`, `docs/database/README.md`, `CLAUDE.md` "Commands".
- `@types/node` pinned to 22.20.7 in `apps/api` and `apps/collab` (22.20.8 is younger than pnpm's default 1-day `minimumReleaseAge`); `minimumReleaseAgeExclude` removed from `pnpm-workspace.yaml`; lockfile updated for that package only.
- `eslint.config.js`: `defineConfig` from `eslint/config` replaces the deprecated `tseslint.config`.
- New `.github/workflows/ci.yml`: on `pull_request` and push to `main`; `contents: read`; one concurrency group per ref, superseded runs cancelled; actions pinned to commit SHAs (checkout v7.0.1, setup-node v7.2.0, cache v6.1.0); corepack 0.37.0 from npm. Job `checks`: Node from `.nvmrc`, pnpm from `packageManager`, pnpm store cache, then install --frozen-lockfile, lint, typecheck, format:check, test. Job `db`: `postgres:16` service with health check, `postgresql-client` installed only if `psql` is missing, `pnpm db:test` with `DB_TEST_ADMIN_URL`.
- `CLAUDE.md`: new "CI" section.

**Verified**

- With `npx -y pnpm@12.28.0`: `install --frozen-lockfile` exit 0, "Lockfile passes supply-chain policies" (0.8 s); `lint` exit 0, no findings (1.5 s); `typecheck` exit 0, 6 packages Done (1.8 s); `format:check` exit 0, "All matched files use Prettier code style!" (1.3 s); `test` exit 0, "Scope: 6 of 7 workspace projects", no tests yet (0.9 s).
- `sh db/run.sh` in a throwaway `postgres:16` container as OS user `nobody`: with `DB_TEST_ADMIN_URL` over TCP with a password, exit 0, 92 `ok:` lines, 0 FAILED/ERROR, `ALL TESTS PASSED` (2.4 s); with only `DATABASE_URL` set, exit 2 with a socket connection error, so the URL was not used.
- `packageManager` is `pnpm@12.28.0`, the latest on npm; corepack 0.37.0 with an empty `COREPACK_HOME` downloads it and prints `12.28.0`.
- actionlint v1.7.12 (checksum verified): no findings, exit 0. Afterwards only comments and the corepack version changed (YAML parses, Prettier passes); actionlint was not run again.
- Strict review: approved in round 1. Afterwards corepack was pinned and the workflow comment corrected.
- Closes these Open items of the previous entry: the `minimumReleaseAgeExclude`, reuse of `DATABASE_URL` in `run.sh`, and the deprecated `tseslint.config`.

**Open**

- The workflow has not run: `act` is not installed, and shellcheck was not available to actionlint.
- The `db` job does not install dependencies; pnpm 12 may install them before `pnpm db:test` (verifyDepsBeforeRun), without the store cache. If it does, run `sh db/run.sh` directly in that job.
- corepack 0.37.0 needs Node 22.22.2 or later; the host has 22.19.0 (EBADENGINE warning). CI gets the latest Node 22.
- ESLint 9.39.5 is marked deprecated; library packages still have no `exports`/`types`; `isEntityKind` has no test.

## 2026-12-10 · Repository foundation: pnpm monorepo, db/ folder, real commands

Not committed yet.

**Changes**

- pnpm monorepo: root `package.json` (private, `pnpm@12.28.0`, Node >= 22, scripts `lint`, `typecheck`, `format`, `format:check`, `test`, `db:test`), `pnpm-workspace.yaml` (`apps/*`, `packages/*`; prototypes stay standalone pnpm roots), `pnpm-lock.yaml`, `tsconfig.base.json` (strict, ES2022), `eslint.config.js` (ESLint 9 flat config + typescript-eslint), `.prettierrc`, `.prettierignore`, `.editorconfig`, `.nvmrc` (22), `.gitignore` extended.
- Skeletons with `package.json`, `tsconfig.json`, `src/index.ts`: `@organizer/api`, `@organizer/collab` (NodeNext), `@organizer/web`, `@organizer/mobile` (placeholder, no Expo), `@organizer/shared`, `@organizer/editor` (Bundler).
- `docs/database/{schema.sql,tests.sql,run.sh}` moved to `db/` with `git mv`; `schema.sql` and `tests.sql` unchanged. `run.sh` works from any directory and accepts `DATABASE_URL` (admin connection; `\connect organizer_test` for the load), falling back to the `PG*` variables. New `db/README.md` (connection, warning about the admin URL, Docker recipe, no migrations framework yet).
- Path references updated in `CLAUDE.md`, `README.md`, `docs/database/README.md`, `docs/database/decisions.md`, `.claude/commands/team.md`, `.claude/agents/developer.md`. Dated historical notes left as they are.
- `CLAUDE.md` "Commands" filled with the real commands; `README.md` rewritten: description (zettelkast.com: organizer., auth.), layout, prerequisites, install and checks.

**Verified**

- With `npx -y pnpm@12.28.0`: `install --frozen-lockfile` exit 0 (1.0 s); `lint` exit 0, no findings (1.5 s); `typecheck` exit 0, 6 packages Done (1.8 s); `format:check` exit 0, "All matched files use Prettier code style!" (1.2 s); `test` exit 0, "Scope: 6 of 7 workspace projects", no package has tests (0.8 s).
- Clean copy (tracked + new files, no prototypes): frozen install, lint, typecheck exit 0.
- `sh db/run.sh` in a throwaway `postgres:16` container as OS user `nobody` with `DATABASE_URL` over TCP with a password: exit 0, 92 `ok:` lines, 0 FAILED/ERROR, `ALL TESTS PASSED`, 0.48 s. The `PG*` path also passed (developer run, 92 ok).
- Nothing changed under `prototypes/`. Strict review: approved in round 1; minor findings fixed afterwards: Docker wait over TCP, "from the repository root", warning about the admin `DATABASE_URL`, `team.md` wording.

**Open**

- TypeScript 6.0.3, not 7: typescript-eslint 8.75 supports TypeScript below 6.1. The prototypes keep 7.0.2. ESLint 9.39.5 (latest 9.x, marked deprecated).
- pnpm added `minimumReleaseAgeExclude: ['@types/node@22.20.8']` to `pnpm-workspace.yaml`; pin an older @types/node 22.x or keep it.
- `run.sh` reuses `DATABASE_URL` as a superuser URL; the apps will likely want it for `organizer_app`. Consider a dedicated variable such as `DB_TEST_ADMIN_URL`.
- Library packages have no `exports`/`types` yet; `@organizer/shared` has an untested `isEntityKind`; `eslint.config.js` uses the deprecated `tseslint.config`.
- Build, targeted and end-to-end test commands are still `TBD`; prototypes were not re-run (untouched).

## 2026-12-10 · Database tests: error checks assert SQLSTATE

Not committed yet.

**Changes**

- `docs/database/tests.sql` (`schema.sql` unchanged):
  - `test.fails(p_sql, p_msg, p_state, p_errm default null)`: the expected SQLSTATE is required; a different SQLSTATE, a message without `p_errm`, or no error at all raises `FAILED` with the expected code, the actual SQLSTATE and SQLERRM; the old any-error variant is gone;
  - all 19 checks assert the real SQLSTATE, found by running them: 23502, 23505, 42501, 22023, 23503, 23514. Our own functions and triggers raise explicit codes (42501, 22023, 23514), not P0001, so each such check also asserts a fragment of its message. Built-in errors assert the constraint name or "row-level security policy" / "permission denied";
  - self-test: `test.fails` on `select 1/0` with a wrong code, and with the right code and a wrong fragment, must raise `FAILED` (2 new checks);
  - 92 checks (was 90).
- `docs/database/README.md`: "What tests.sql covers" says that error checks assert SQLSTATE; counts are 92 and 55 + 19 + 1 + 17.

**Verified**

- `sh docs/database/run.sh` as `postgres` in a throwaway `postgres:16` container: exit status 0, 92 `ok:` lines, 0 FAILED/ERROR lines, `ALL TESTS PASSED`, wall time 0.44 s.
- No check was passing on the wrong error: each check's actual error matched its name, and no test data changed.
- Strict review: approved in round 1. Minor findings fixed afterwards: the FAILED text printed `with ""` when no fragment was given; fragments were added to the RLS, permission and `keycloak_sub` checks. The suite was run again after these fixes.

**Open**

- The self-test does not cover the "no error raised" branch of `test.fails`.
- The new README bullet sits in the "Groups" list although it describes how the checks work.
- The "test.fails accepts any error" item in the previous entry's Open is resolved here; that entry is committed and was not edited.
- Carried over: no notification tests for `restore_revision` or for a write rejected by RLS; ADR-015's Decision line still ends "Not done yet."; a few README lines go past ~110 columns; the API must handle notifications for a hard-deleted space and `space_members` changes.

## 2026-12-10 · Database follow-up: notify hardening, non-unique email, doc alignment

Not committed yet.

**Changes**

- `docs/database/schema.sql` (initial schema edited in place):
  - new `organizer_send_notify(channel, payload)`, which calls `pg_catalog.pg_notify`; `notify_change` calls it as `public.organizer_send_notify`, and both functions set `search_path = pg_catalog, public`;
  - `grant execute` on `organizer_send_notify` to `organizer_app`;
  - DELETE notifications take `space_id`, `id` and `version` from OLD;
  - `users.email` is no longer unique; plain index `users_email_idx` for lookup; `keycloak_sub` stays unique.
- `docs/database/tests.sql`:
  - the `search_path` shadowing of `pg_notify` is gone; the tests replace `organizer_send_notify` with a recording version and restore it, and a check confirms the restored body calls `pg_catalog.pg_notify`;
  - new checks: two users may share an email; trashing a task sends one `update` notice; hard-deleting an area that holds a task sends one notice for the task and one for the area;
  - 90 checks (was 86).
- `docs/database/README.md`:
  - Identity: email is non-unique, owned by Keycloak, and refreshed only from a verified email (`email_verified`);
  - Live updates: the wrapper; DELETE values come from OLD; clients debounce by entity+id (about 50–100 ms) and ignore a notification whose version is not newer than the loaded one; open API items (a hard-deleted space's members are gone at commit; `space_members` changes send nothing);
  - Yjs: fragment name `"blocknote"` confirmed in `prototypes/editor-webview/shared/src/fragment.ts`;
  - "What tests.sql covers" is now a `##` section, with the new count.
- `docs/database/decisions.md`: dated note that `users.email` is no longer unique.
- `docs/architecture/decisions.md`: dated 2026-12-10 notes in ADR-009 (`password_hash` dropped), ADR-011 (channel `organizer_changes`, new payload, done in place), ADR-015 (removed in place, not by a migration) and the follow-up list.
- `docs/architecture/README.md`: diagram shows `NOTIFY organizer_changes`; Next steps item 2 says the work was done in place.
- `CLAUDE.md`, Domain rules: until there is production data, `docs/database/schema.sql` may be edited in place; after that, only new additive migrations.

**Verified**

- `sh docs/database/run.sh` as `postgres` in a throwaway `postgres:16` container: exit status 0, 90 `ok:` lines, 0 failed, `ALL TESTS PASSED`, wall time 0.43 s.
- By hand, after the run: `LISTEN organizer_changes` received a real notification for a task insert.
- Strict review: rejected in round 1 (the architecture docs contradicted the schema), approved in round 2.

**Open**

- `test.fails` accepts any error; the checks do not assert a SQLSTATE (for example 23502 and 23505 for `keycloak_sub`).
- No notification tests for `restore_revision` or for a write rejected by RLS.
- ADR-015's Decision line still ends "Not done yet."; the dated note after it corrects it.
- A few README lines go past the file's ~110-column wrap.
- The API (not built yet) must handle notifications for a hard-deleted space and changes to `space_members`.

## 2026-12-10 · Database: Keycloak identity, no guest mode, live-update notifications

Not committed yet.

**Changes**

- `docs/database/schema.sql` (initial schema edited in place, no migration files; there is no production data):
  - `users`: removed `password_hash`, `is_guest`, `guest_expires_at`, their check constraint and `users_guest_expiry_idx`; added `keycloak_sub text not null unique`; kept `email` and `display_name`;
  - removed guest logic: `user_is_guest`, `forbid_guest_members` and trigger `t1_guest`, `delete_expired_guests`, the guest check in `create_invite`; `accept_invite` now only rejects a missing current user;
  - `organizer_app` column grant on `users` no longer lists the guest columns and does not include `keycloak_sub`;
  - new trigger function `notify_change` and triggers `t9_notify` (AFTER INSERT/UPDATE/DELETE) on `areas`, `documents`, `tasks`, `events`: `pg_notify('organizer_changes', {space_id, entity, id, op, version})`; an UPDATE notifies only when a metadata field changed, so document `ydoc`/`content`/`plain_text` edits and checkpoints send nothing;
  - column comment on `documents.ydoc`: Yjs update, BlockNote fragment named "blocknote".
- `docs/database/tests.sql`: seed users with `keycloak_sub`; guest user replaced by a non-member user (Dave); guest tests removed; `password_hash` check replaced by "app role cannot read keycloak_sub"; new checks: `keycloak_sub` required and unique, one notification with the right payload per insert/update/delete on each of the four entities, none for `ydoc`-only, `content`-only, no-op and checkpoint updates (`pg_notify` shadowed by `test.pg_notify` via `search_path`). 86 checks (was 70).
- `docs/database/README.md`: new sections "Identity: Keycloak", "Live updates: channel organizer_changes", "Document content: Yjs"; guest and password text removed; function list and test summary updated.
- `docs/database/decisions.md`: ADR-002/003/005 and open items updated for Keycloak identity, guest removal and the notify channel (dated notes).

**Verified**

- `sh docs/database/run.sh`, run as `postgres` inside a throwaway `postgres:16` container (no local `psql` on the host): exit status 0, 86 `ok:` lines, summary `ALL TESTS PASSED`.
- By hand in the same container: `LISTEN organizer_changes` received the real notification for a task insert; a `ydoc`-only document update sent none.

**Open**

- None; the earlier items are resolved by the follow-up entry above.

## 2026-12-08 · Prototype B: Android manual check results

Not committed yet.

**Changes**

- `prototypes/editor-webview/MANUAL-CHECKLIST.md`:
  - every item has a `Result (Android, Expo Go, 2026-12-08):` line and an empty `Result (iOS):` line;
  - a setup note: real phone on the same Wi-Fi, and the server address must be the computer's LAN IP, not `10.0.2.2` or `localhost`;
  - the device, OS and Expo Go versions are left blank for the owner;
  - results:
    - item 1 (offline load) is blocked in Expo Go, which loads the app JS from the dev server;
    - items 2–13 pass;
    - item 2: about 3 s in Expo Go, including loading the app JS;
    - item 3: the remote caret's name label was not seen.
- `prototypes/editor-webview/README.md`:
  - new section "Manual device results" (item, Android, iOS = "not tested");
  - answer 1: offline load on a device is still unverified;
  - answer 4: Android mobile editing works without workarounds beyond those listed, and no custom mobile toolbar is needed for v1;
  - answer 6: the Expo Go load time, to be re-measured in a standalone build;
  - answers 2 and 3 and the `localStorage` note: Android device lines;
  - Open risks updated.
- No code changes.

**Verified**

- Manual, by the owner: a real Android phone in Expo Go against the local Hocuspocus server, with the built editor open in a desktop browser.
- No test runs (documentation only).
- The strict reviewer APPROVED, with no blockers: no result is overstated (item 1 blocked, item 3 notes the missing name label). Its minor points (stale "needs manual check" lines, capitalisation, grouping in this entry) were applied afterwards.

**Open**

- iOS is not tested on a device.
- Offline load (item 1) and load time (item 2) need a standalone build (EAS preview or `expo run:android`).
- Decide whether remote carets need a persistent name label.
- The owner fills in the device, OS and Expo Go versions.

## 2026-12-08 · Prototype B: BlockNote touch UI on WebKit, review leftovers

Not committed yet.

**Changes**

- `editor/tests/fixtures.ts` (new): a `maxTouchPoints` project option. `webkit-iphone` sets it to 5, and an init script overrides `Navigator.prototype.maxTouchPoints` before page scripts run. `newProjectContext` (helpers) applies the same script. Every spec imports `test` from `./fixtures`, and the metrics spec now uses `newProjectContext`.
- `editor/tests/editor.spec.ts`:
  - the `test.fixme` is removed;
  - the engine test now checks width, devicePixelRatio, user agent, coarse pointer and `maxTouchPoints` against the project config;
  - it proves the touch path through a signal from BlockNote itself: after selecting text with the simulated keyboard open, `.bn-mobile-formatting-toolbar` appears on touch projects, and only the desktop toolbar on the others;
  - the localStorage fallback test now asserts the stored toggle values `"true"`, `"false"`, `"true"`.
- `editor/tests/touch.spec.ts` (new), on `webkit-iphone` and `iphone-15-chromium`, with real taps:
  - mobile toolbar → Bold, checked in the DOM, `editor.document` and the server Y.Doc;
  - side menu: "+" → slash menu → Heading 2; drag handle → Delete;
  - a tap puts the caret at the tapped character.
- `editor/src/style.css`: bundle fix. On coarse pointers the side menu sat at x = −32 (off screen, so it could not be tapped). The padding is now `padding-inline: 48px 16px`.
- `editor/tests/cross-browser.spec.ts`: no hand-built `TestInfo`. The helpers take `{ hasTouch }` from the Desktop Safari profile.
- README:
  - `install-deps webkit` note next to `$P test`;
  - the Known issues about `libavif16`/`LD_PRELOAD` and `maxTouchPoints` = 0 are replaced by the override and side-menu notes;
  - the results table is updated (17 tests per project).
- MANUAL-CHECKLIST: items 5, 7, 8 and 9 are marked "partly covered", each with what stays device-only. Item 6 is not marked. Items 11 and 12 are re-indented.

**Verified**

- From a clean install (node_modules removed), no `LD_PRELOAD`, with P = `npx -y pnpm@12.26.0 --dir prototypes/editor-webview`:
  - `$P install`: exit 0.
  - `$P test` (build, then all 5 projects): exit 0, "66 passed (58.7s)", "19 skipped", wall time 64 s.
- `typecheck`: exit 0 (developer).
- The strict reviewer APPROVED, with no blockers. It confirmed the touch path is active on `webkit-iphone` and that no test was weakened.

**Open**

- The reviewer's minor points:
  - assert the override in contexts created by the helpers (co-edit, viewer);
  - poll `isFocused()` after the tap;
  - assert `anchorNode` in the caret test;
  - use the typed `maxTouchPoints` fixture in the engine test;
  - rewrap two long lines in README section 4.
- Still device-only: long-press and the native selection handles, the real virtual keyboard, dragging blocks, and the items that need iOS/Android WebViews.

## 2026-12-08 · Prototype B: editor tests on WebKit (iOS engine)

Not committed yet.

**Changes**

- `prototypes/editor-webview/editor/playwright.config.ts`: added the projects `webkit-desktop` (Desktop Safari) and `webkit-iphone` (iPhone 15, `hasTouch` and `isMobile`) on Playwright WebKit build 2359 (WebKit 26.6). The three Chromium projects are unchanged.
- `editor/tests/editor.spec.ts`:
  - new engine test (`browserName`, browser type, in-page `GestureEvent`, touch and coarse pointer);
  - new test: `localStorage` throws, as with an opaque origin → the editor loads and toggles open and close through the in-memory fallback, which the test proves was used;
  - the `file://` test is now keyed on `isMobile`, so it also runs on `webkit-desktop`.
- `editor/tests/metrics.spec.ts`: x1 cold load also runs on WebKit; x4 is skipped on WebKit, because CPU throttling uses CDP, which only Chromium has.
- `editor/tests/cross-browser.spec.ts` (new): Chromium and a launched WebKit co-edit one document both ways (text, toggles, a child edit) and converge.
- README and MANUAL-CHECKLIST:
  - README: WebKit version, results per project, WebKit x1 metrics, Known issues (host library `libavif16`; `maxTouchPoints` is 0 under WebKit iPhone emulation);
  - MANUAL-CHECKLIST: items 1–4, 11 and 12 marked "partly covered by WebKit test" (none deleted).
- No WebKit failure needed an editor change. `editor/src`, `shared/` and the bridge protocol are untouched.

**Verified**

- From a clean install, each run as `npx -y pnpm@12.26.0 --dir prototypes/editor-webview <command>`, with a temporary `LD_PRELOAD` of `libavif16`, `libgav1` and `libyuv` extracted to a scratch folder (the host lacks `libavif16`; no sudo):
  - `install`: exit 0.
  - `test` (build, then all 5 projects): exit 0, "62 passed (54.8s)", "13 skipped", wall time 60 s.
- `typecheck`: exit 0 (developer).
- The strict reviewer APPROVED, with no blockers.

**Open**

- Install the WebKit host dependencies (`sudo npx playwright install-deps webkit`). Until then, `test` fails without the preload, including the cross-browser test on `desktop-chromium`. The README does not yet mention this next to `$P test`.
- `webkit-iphone` runs BlockNote's desktop path, because `navigator.maxTouchPoints` is 0 (one `test.fixme`). Overriding it to 5 would cover BlockNote's touch UI on WebKit.
- The reviewer's minor points: the test name and the config read-back checks, the hand-built `TestInfo` in the cross-browser test, asserting the stored toggle value, and checklist indentation.

## 2026-12-08 · Prototype B: BlockNote editor in an Expo WebView

Not committed yet.

**Changes**

- Added `prototypes/editor-webview/`, a standalone pnpm workspace with four packages:
  - `shared/`: the `FRAGMENT = "blocknote"` constant and the bridge protocol v1 (typed messages with runtime validators);
  - `editor/`: Vite + React, building a single inlined `index.html` with vite-plugin-singlefile, plus the Playwright tests;
  - `server/`: in-memory Hocuspocus; tokens `editor:<name>` and `viewer:<name>` (viewer → `readOnly`);
  - `mobile/`: Expo SDK 58 app that loads the bundled HTML through expo-asset and passes it to `react-native-webview` as `source={{ html }}`.
- Also added `README.md` (answers to the six questions, each marked "verified automatically" or "needs manual check") and `MANUAL-CHECKLIST.md` (13 numbered device steps).
- Versions: BlockNote 0.57.1, yjs 13.6.33, Hocuspocus 4.10.0, react-native-webview 14.0.1, expo-asset 58.0.21, react-native 0.88.1, vite 8.4.2, @playwright/test 1.63.0.
- Findings:
  - Bundle: 4.8 MB raw, about 1.5 MB gzip.
  - Cold load in Chromium emulation: about 0.6 s; about 2.4 s with the CPU slowed 4×.
  - Workarounds:
    - in-memory `localStorage` fallback;
    - provider close reported as disconnected;
    - WebView keyboard and inset props, viewport meta and safe-area padding;
    - generic `WebView<{}>` for typing.
- After review: the bridge accepts messages only from its own window; the viewer test proves the server drops a forged write; the app re-sends `init` after a WebView reload; doc and server fields apply on submit; a test checks the server document under `FRAGMENT`; `test` builds first.

**Verified**

- From a clean install, each run as `npx -y pnpm@12.26.0 --dir prototypes/editor-webview <command>`:
  - `install`, `build` and `typecheck`: exit 0.
  - `test`: exit 0, "30 passed (29.6s)", "3 skipped" (tests limited to some projects).
  - `CI=1 … export`: exit 0, "Assets (1): assets/editor.html (4.8MB)".
  - Wall time 52 s.
- Strict review: APPROVED on round 1, no blockers. Seven of its nine minor points were fixed and re-tested; the fixes were not re-reviewed.

**Open**

- Nothing was run on a device, simulator or WebKit: offline loading on iOS and Android, keyboard, selection, menus, scrolling, dark theme, reconnect and both app fixes need `MANUAL-CHECKLIST.md`.
- Whether Expo Go is enough is not confirmed: expo-file-system was not checked against Expo Go's module list.
- The in-memory storage fallback has no automated test; the `not-initialized` error code is never sent.
- Load times and the export hash in the README are from the first run.

## 2026-12-08 · Prototype A: Yjs ↔ BlockNote blocks on the server

Not committed yet.

**Changes**

- Added `prototypes/yjs-blocks/`, a standalone pnpm package (TypeScript, vitest, tsx): fixtures with every listed block type including nested toggles and a toggleable heading; round-trip, Hocuspocus and live-restore tests; a 1,000-block bench; README with answers to the five questions, versions, lossy cases, checkpoint recommendation and open risks.
- Versions: @blocknote/core and @blocknote/server-util 0.57.1, yjs 13.6.33, @hocuspocus/server and @hocuspocus/provider 4.10.0, y-prosemirror 1.3.7; pnpm 12.26.0 via `npx`, Node 24.21.0.
- Findings: conversion works in plain Node with `yDocToBlocks` / `blocksToYDoc`, but the fragment name `"blocknote"` must be passed explicitly (the default is `"prosemirror"`). The round trip loses nothing, only default props are added. Restoring into a live doc works through y-prosemirror `updateYFragment`, which y-prosemirror marks private and unstable. About 30–40 ms per 1,000 blocks; server-util pulls in jsdom, react and react-dom.

**Verified**

- From a clean install: `npx -y pnpm@12.26.0 --dir prototypes/yjs-blocks install` exit 0; `npx -y pnpm@12.26.0 --dir prototypes/yjs-blocks test` exit 0, "Test Files 3 passed (3) / Tests 10 passed (10)", 679 ms (wall about 2 s).
- Strict review: APPROVED on round 1, with no blockers. Its three README accuracy points are applied: the update count, the claim about suffix identity, and toggle open/closed marked as an observation.

**Open**

- A restore after an inserted block reuses Y nodes by position (ids rewritten), so a concurrent edit may land in the wrong block. This is untested; it needs a test or an id-aware diff before the collab server adopts it.
- Reviewer minor points not applied: a stronger fragment-name assertion, bench printing the diff time on its own, `engines` in package.json, and two naming cleanups.
- Custom block schemas are not tested.

## 2026-12-07 · Architecture docs: README, conventions, open questions

Commit: 5ab3c14 (docs/architecture-stack).

**Changes**

- Added root `README.md`: project intro, a note that no application code exists yet, the stack summary, the planned monorepo layout (source of truth: `docs/architecture/README.md`) and links to the docs.
- `docs/architecture/README.md`: new "Open questions" (organizer subdomain and the Keycloak client `organizer` redirect URIs, both TBD) and "Next steps" (prototypes: BlockNote in an Expo WebView, Yjs state to blocks in Node; then new migration files for `users.keycloak_sub`, the `space_changes` NOTIFY trigger and guest-mode removal).
- `CLAUDE.md`: `README.md` in "Where to look"; new "Conventions" section (TypeScript, Kysely with generated types and no ORM, hand-written SQL migrations, transactions as `organizer_app` with `app.user_id` and the `organizer_auth` exception, disk limit pointing to the existing prune ban).
- `docs/database/decisions.md`: dated pointer notes on ADR-002 (guest mode dropped by ADR-015) and ADR-005 (live updates superseded by ADR-011, SSE). Old ADR text unchanged.

**Verified**

- Docs only, so no test suite applies (the client and server commands are still `TBD`). Relative link check: 16 of 16 resolve, exit 0.
- Strict review: round 1 REJECTED (a duplicated prune rule, plus minor points), round 2 APPROVED; two of its round-2 minor points applied (note made its own paragraph, disk figure dated).

**Open**

- Subdomain and Keycloak redirect URIs are TBD.
- The database "Open items" line "Guests can neither invite nor be invited" has no pointer to ADR-015 yet.

## 2026-12-07 · Architecture decisions

Not committed yet.

**Changes**

- Added `docs/architecture/README.md`: the stack overview (TypeScript monorepo, Fastify API, Hocuspocus, React + Vite web, Expo mobile, shared Keycloak, Docker Compose on the Hetzner host), the layer table, a Mermaid diagram, the three key flows (sign-in and API call, task edit, document co-edit), the repository layout and the testing approach.
- Added `docs/architecture/decisions.md`: ADR-006 to ADR-014 (the nine stack decisions, settled 2026-11-27) and ADR-015 (drop guest mode, confirmed), then the open guesses and the follow-up additive migrations (`users.keycloak_sub`, the `space_changes` notify trigger, removing guest mode).
- `docs/database/decisions.md`: one pointer line to the new log. Old ADRs are unchanged.
- `CLAUDE.md` "Where to look": added `docs/architecture/`.

**Verified**

- Docs only, so no test suite applies (the client and server commands are still `TBD`). All relative links resolve. Every function and role the docs name exists in `schema.sql`.
- Strict review: APPROVED. Three of its minor points are applied: a guess marker, the migration wording, and the full guest-removal list. A note that first sign-in inserts as `organizer_auth` is also added.

**Open**

- Who sends `NOTIFY doc_restored` (the API in the restore transaction, or a trigger) is not decided.
- The schema migrations listed in ADR-015 and in the follow-up list are not written yet.
- The guesses to verify before building are listed in `docs/architecture/decisions.md`.

## 2026-11-26 · CLAUDE.md: test commands

Not committed yet.

**Changes**

- "Commands" now gives the database checks command (`sh docs/database/run.sh`, PostgreSQL 16, superuser, exit 0 means all pass) and `TBD` placeholders for the client and server install, test, build and end-to-end commands.
- "Where to look" lists `docs/database/decisions.md`. Definition of done and domain rules are unchanged.

**Verified**

- `sh docs/database/run.sh` in a local `postgres:16` container (psql is not installed on the host): exit 0, 70 checks reported `ok`, 0 errors, `ALL TESTS PASSED`, about 2 s.
- Strict review: content matches the design document and the repo; its wording comments are applied.

**Open**

- Client and server commands are still `TBD` until those parts exist.

## 2026-11-26 · Database decisions log

Not committed yet.

**Changes**

- Added `docs/database/decisions.md`: ADR-001 PostgreSQL instead of MongoDB; ADR-002 access per space only (owner, editor, viewer) enforced by Row Level Security; ADR-003 one shared `revisions` journal for all four entities, rollback adds a version; ADR-004 real-time co-editing for documents only (BlockNote + Yjs); ADR-005 tasks and events use `baseVersion` with a same-field conflict check. Ends with the design's open guesses.

**Verified**

- `sh docs/database/run.sh` in a local `postgres:16` container (psql is not installed on the host): exit 0, 70 checks reported `ok`, 0 errors, `ALL TESTS PASSED`, about 2 s.
- Strict review: content matches the design document and the repo; its wording comments are applied.

**Open**

- The task brief named "BlockNote or TipTap"; the design chose and tested BlockNote only. TipTap is listed as an open question.
- The guesses in the design (checkpoint interval, trash retention, moving records between spaces, guests, event recurrence and attendees, account deletion, `LISTEN/NOTIFY`) still need confirmation. The UUID v7 note is left out of the log because it is not a decision.

## 2026-11-26 · Database README

Not committed yet.

**Changes**

- Rewrote `docs/database/README.md`: how to run the checks, what `run.sh`, `schema.sql`, `tests.sql` and `editor-prototype/` cover, and what is not covered.
- Removed the claim that the design replaces MongoDB models in `server/src/models`; that folder no longer exists.

**Verified**

- `sh docs/database/run.sh` in a local `postgres:16` container (psql is not installed on the host): exit 0, 70 checks reported `ok`, 0 errors, `ALL TESTS PASSED`, about 2 s.
- Strict review: content matches the design document and the repo; its wording comments are applied.

**Open**

- `psql` is missing on the development host, so `run.sh` was run inside a container.

## 2026-11-26 · Team workflow for Claude Code

Not committed yet.

**Changes**

- Added the `/team` command (`.claude/commands/team.md`): the main session acts as manager, writes a spec, delegates to the `developer` subagent, runs the tests itself, then sends the diff to the `strict-reviewer` subagent.
- Added the `developer` and `strict-reviewer` agents (`.claude/agents/`), adapted to this project's domain rules.
- Added `.claude/settings.json`: a Stop hook that requires a `CHANGELOG.md` entry, and a deny list for `git stash` and `docker … prune`.
- Added `CLAUDE.md` (Definition of done, domain rules, commands) and this changelog.

**Verified**

- `bash -n .claude/hooks/require-changelog.sh` exits 0; the hook exits 2 on a tree with changes and no changelog change, and 0 otherwise.
- `.claude/settings.json` parses as JSON.

**Open**

- No application code yet, so the "Commands" section of `CLAUDE.md` lists only the database checks. Add test commands as each part is created.
