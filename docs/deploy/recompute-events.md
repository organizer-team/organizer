# Recompute the derived event instants

`events.start_at`, `end_at` and `recurrence_end_at` are derived by the API from each event's local
fields (`start_local`/`end_local` + `timezone`, or `start_date`/`end_date`, and `rrule`) with the one
zone code in `@organizer/rules` (`seriesBounds`, `localToInstant`; CLAUDE.md, Events). The calendar
and the events list select candidate rows by these columns, so stored values computed by old code or
old time-zone rules can hide or misplace events.

## When to run it

- After a fix of the instant computation (`@organizer/rules` `seriesBounds` / `localToInstant`, or
  `apps/api/src/content/events.ts` `derivedColumns`) is deployed.
- After a tzdata update (a new Node.js / ICU version, or a zone whose rules changed), since the
  instants of future events in that zone can move.

Run it after the new API version is deployed, so new writes already use the same code.

## How

From a checkout of the deployed version, with dependencies installed (`pnpm install`; the command
runs through `tsx`, a dev dependency of `apps/api`):

```sh
# 1. See what would change (writes nothing):
MAINTENANCE_DATABASE_URL='postgresql://<owner-or-superuser>@<host>/<db>' \
  pnpm --filter @organizer/api recompute-events --dry-run

# 2. Apply:
MAINTENANCE_DATABASE_URL='postgresql://<owner-or-superuser>@<host>/<db>' \
  pnpm --filter @organizer/api recompute-events
```

- `MAINTENANCE_DATABASE_URL` must be a privileged maintenance role: a superuser or the owner of the
  tables (it reads every event, bypassing Row Level Security). Never the API's login (`organizer_app`
  cannot update these columns of other users' events and is subject to RLS). `DATABASE_URL` is not
  read.
- Output: one line per row that differs (`updated <id>: startAt <old> -> <new>, …`; `would update`
  with `--dry-run`), a `failed <id>: …` line per row whose local fields cannot be computed (left
  unchanged), then `checked N, updated M, failed K`.
- Exit status: 0 when every row could be computed, 1 when some could not or on an error, 2 on bad
  usage (unknown argument, no `MAINTENANCE_DATABASE_URL`).

## What it does

- Reads every event, trashed and archived ones included, in batches of 500 by id; each batch is one
  transaction that locks its rows (`for no key update`), so a concurrent API edit of a row waits.
- Computes the instants with the API's `derivedColumns(seriesOf(row))` and updates only rows whose
  stored values differ.
- The update touches only the three derived columns, which `meta_changed_fields` excludes: no new
  version, no revision, no `updated_at` / `updated_by` change, no live notification, and archived rows
  are not refused. Clients see the corrected instants on their next fetch.
- Safe to run again: a second run finds nothing to change.
