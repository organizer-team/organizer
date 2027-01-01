# Task log: one journal for time, status and completions

Status: accepted, 2027-01-01 ([ADR-041](decisions.md#adr-041-task-journal-replaces-completions-and-time-logs)). Replaces `task_completions` (0015) and `task_time_logs`
(0014, 0015) with one table `task_log`. Existing rows in both tables are discarded (no production data
worth keeping, decided by Sergey on 2027-01-01).

## 1. Requirements (answers of 2027-01-01)

| # | Decision |
| --- | --- |
| R1 | One table `task_log`; every row is one entry of a task's journal, typed by `kind`. |
| R2 | Time comes from four sources: manual entry (also after the fact), a start/stop timer, a calendar event (created only when the user confirms "count this event's time"), and the existing "show a time entry as an event" link. |
| R3 | A status change is an entry with zero duration. Status gives no time: being `in_progress` is not counted as time spent. |
| R4 | "How many times" = the number of completions. |
| R5 | A routine can be completed several times within one due period. Completions do not move the due date. |
| R6 | The due date of a routine moves only by an explicit "close period" action. It is logged, it can close a period with zero completions, and it can be undone. |
| R7 | A one-off task counts only its latest completion. Reopening it voids the previous completion; the time attached to it is not lost but moves to the next completion, so the totals add up. |
| R8 | Time entries attach automatically to the task's next completion; the user can re-attach or detach them. |
| R9 | Every member logs their own time (`user_id` on each entry). Several timers may run at once. |
| R10 | Overlapping intervals of one person are allowed and simply added up. |
| R11 | Users edit and delete their own time entries. Status, completion and period entries are written by the system only and never edited. |
| R12 | Any entry can carry a note. Journal edits make no revisions. |

## 2. Table

```sql
-- sketch, not applied
create type task_log_kind as enum ('time', 'status', 'completion', 'period_closed');
create type task_time_source as enum ('manual', 'timer', 'event');

create table task_log (
  id             uuid primary key default gen_random_uuid(),
  space_id       uuid not null references spaces (id) on delete cascade,
  task_id        uuid not null,
  kind           task_log_kind not null,
  user_id        uuid references users (id) on delete set null,   -- who did it / whose time
  occurred_at    timestamptz not null default now(),   -- the moment; for time = started_at

  -- time
  source         task_time_source,
  started_at     timestamptz,
  ended_at       timestamptz,                           -- null = timer running
  duration_seconds int generated always as
                   (extract(epoch from ended_at - started_at)::int) stored,
  event_id       uuid,                                  -- 1-to-1 with a calendar event
  completion_id  uuid,                                  -- the completion this time counts toward

  -- status (also filled on a completion that changed the status)
  from_status    task_status,
  to_status      task_status,

  -- completion / period_closed
  due_date       date,            -- completion: the period it belongs to; period_closed: the closed due date
  next_due_date  date,            -- period_closed: the new due date (null = routine ended)
  before_state   jsonb,           -- period_closed: task fields to restore on undo
  task_version   int,             -- the task version this entry produced
  voided_at      timestamptz,     -- completion voided by a reopen, or period close undone
  voided_by      uuid references users (id) on delete set null,

  note           text not null default '' check (char_length(note) <= 2000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  unique (space_id, task_id, id),
  foreign key (space_id, task_id) references tasks (space_id, id) on delete cascade,
  foreign key (space_id, event_id) references events (space_id, id) on delete set null,
  foreign key (space_id, task_id, completion_id)
    references task_log (space_id, task_id, id) on delete set null (completion_id),

  constraint task_log_time_shape check (kind <> 'time' or (
    source is not null and started_at is not null and occurred_at = started_at
    and (ended_at is null or ended_at > started_at)
    and from_status is null and voided_at is null)),
  constraint task_log_point_shape check (kind = 'time' or (
    source is null and started_at is null and ended_at is null
    and event_id is null and completion_id is null)),
  constraint task_log_status_shape check (kind <> 'status' or
    (from_status is not null and to_status is not null and from_status <> to_status)),
  constraint task_log_period_shape check (kind <> 'period_closed' or
    (due_date is not null and before_state is not null)),
  constraint task_log_event_source check (event_id is null or source = 'event' or source = 'manual')
);

create unique index task_log_event_idx on task_log (event_id) where event_id is not null;
create unique index task_log_running_idx on task_log (task_id, user_id)
  where kind = 'time' and ended_at is null;          -- one running timer per person per task
create index task_log_task_idx on task_log (space_id, task_id, occurred_at desc, id desc);
create index task_log_completion_idx on task_log (completion_id) where completion_id is not null;
create index task_log_unlinked_idx on task_log (task_id)
  where kind = 'time' and completion_id is null;
create index task_log_user_time_idx on task_log (user_id, started_at desc) where kind = 'time';
```

- `completion_id` may point only at a `completion` entry of the same task that is not voided: checked by
  a trigger (`t5_task_log_link`, 22023 `invalid_completion`), since a FK cannot test `kind`.
- Duration 0 = every non-`time` entry. A running timer has `duration_seconds` null.

## 3. How each action writes the journal

| Action | Task row | Journal |
| --- | --- | --- |
| Status change by PATCH (not to `done`) | `status` | `status` entry (`from_status`, `to_status`), trigger `t9_task_log_status` |
| Complete a one-off task (PATCH `status: done` or `complete_task`) | `status = done`, `completed_*` | one `completion` entry with `from_status` / `to_status`, no separate `status` entry; unlinked time of the task is attached to it |
| Reopen a one-off task (`done` → other) | `status`, `completed_*` cleared | `status` entry; the latest completion gets `voided_at`; its time gets `completion_id = null` and joins the next completion (R7) |
| Complete a routine | unchanged (status stays `todo`, due date stays) | `completion` entry with `due_date` = the current due date; unlinked time attached |
| Close a routine's period | `due_date = next`, or routine ended (`repeat_rule = null`, `status = done`) | `period_closed` entry with `due_date`, `next_due_date`, `before_state`, `task_version` |
| Undo a period close | fields from `before_state` | the entry gets `voided_at`; allowed only while the task version is still `task_version` (as the undo of completions today) |
| Undo a routine completion | unchanged | the completion gets `voided_at`, its time is detached |
| Start timer | — | `time` entry, `source = timer`, `ended_at` null |
| Stop timer | — | sets `ended_at` |
| Manual time | — | `time` entry, `source = manual`, both ends given |
| Count an event's time | — | `time` entry, `source = event`, `event_id`, interval = the event occurrence |

Voided entries stay for history; every count and sum ignores them.

## 4. Questions the design answers with one query each

- **When was it done**: `completion` entries, `voided_at is null`, `occurred_at`.
- **How many times**: their count; per period of a routine: `group by due_date`; skipped periods:
  `period_closed` entries with no completion of that `due_date`.
- **How long it took**: `sum(duration_seconds)` of `time` entries; per completion `group by completion_id`;
  per person `group by user_id`; not yet attached: `completion_id is null`.
- **Status timeline**: `status` and `completion` entries ordered by `occurred_at`.

A view `task_log_stats (task_id, completions, last_completed_at, total_seconds, unlinked_seconds)`
serves task cards and the detail panel; `task_completion_stats (completion_id, seconds, entries)` serves
the history list.

## 5. Changes to `tasks`

- Drop `repeat_count` (derived: count of non-voided completions). Keep `status`, `completed_at`,
  `completed_by` as the current state.
- `repeat_mode`: `from_completion` now means "the next due date is computed from the close date".
  `ask` and `by_schedule` stay.

## 6. Functions, triggers, permissions

- `complete_task(p_task, p_base_version)`: one-off → `done` + completion; routine → completion only.
- `close_task_period(p_task, p_base_version, p_next_due, p_ended)` and
  `undo_task_period_close(p_entry, p_base_version)`; `undo_task_completion(p_entry)` for routines.
- `t9_task_log_status` (after update of `status` on `tasks`, `not new.dormant`): writes the `status`
  entry, or the completion / void for a one-off; skipped inside the functions above (the
  `app.completing` setting of 0015).
- `start_task_timer(p_task)`, `stop_task_timer(p_entry, p_at)`, `log_event_time(p_event, p_task)`.
- RLS: members read. Editors and owners insert `time` entries with `user_id = app_user_id()` and update or
  delete only their own `time` entries (`ended_at`, `started_at`, `note`, `completion_id`). Every other
  kind is written only by the security definer functions and triggers. `note` of system entries: editable
  by the entry's `user_id` through `PATCH /api/task-log/:id` (the only change allowed on them).
- Dormant tasks: the journal stays (it belongs to the id); RLS joins `tasks` with `not dormant`, so a
  task that became a document hides its journal until it is a task again.
- Live updates: `task_log.created|updated|deleted { taskId, entryId }`.
- Replaces `undo_marks` / `revisions.undid_version` for completions: the journal records the undo itself.
  The period close and its undo still write normal task revisions (the due date changes).

## 7. API (sketch)

- `GET /api/tasks/:id/log?kinds=&cursor=` – the journal, newest first, with totals.
- `POST /api/tasks/:id/log/time { startedAt, endedAt, note?, completionId? }`
- `POST /api/tasks/:id/timer/start`, `POST /api/task-log/:id/stop { endedAt? }`
- `POST /api/events/:id/log-time { taskId }`
- `PATCH|DELETE /api/task-log/:id` (own time entries; note only on system entries)
- `POST /api/tasks/:id/complete { baseVersion }`, `POST /api/tasks/:id/close-period { baseVersion,
  nextDue?, ended? }`, `POST /api/task-log/:id/undo { baseVersion }`

## 8. Migration 0016

1. Create `task_log_kind`, `task_time_source` (own file first, the enum rule of ADR-034).
2. Drop `task_time_logs`, `task_completions`, `undo_marks`, `revisions.undid_version` and their
   functions and triggers (`task_log_one_off_completion`, the 0015 `complete_task`).
3. Create `task_log`, indexes, RLS, triggers, functions; drop `tasks.repeat_count`.
4. Backfill: none (data discarded).
5. `db/tests.sql`: one block per row of the table in section 3, the R7 case (complete → reopen →
   complete: one counted completion, time of both rounds summed on it), parallel and overlapping
   timers, an event logged twice (refused), dormant task hides its journal, viewer refused.

## 9. Open items

- Which due date a routine completion belongs to when it is done after the due date but before the
  period is closed: proposed the task's current `due_date` (the open period).
- Whether unlinked time of other members attaches to a completion made by someone else: proposed yes
  (time counts toward the task's completion, whoever completes it).
- Whether a running timer should stop automatically when its task is completed: proposed yes, at the
  completion time.
