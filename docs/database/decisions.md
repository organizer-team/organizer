# Decisions (ADR log)

Decisions behind the database design in [`schema.sql`](../../db/schema.sql). Each entry follows the same form. All
were accepted on 2026-11-26. Items marked "guess" are assumptions that still need confirmation; they are
collected in "Open items" at the end.

Stack and application architecture decisions continue in [`../architecture/decisions.md`](../architecture/decisions.md) (ADR-006 onwards).

## ADR-001: PostgreSQL instead of MongoDB

- Status: Accepted
- Date: 2026-11-26 (date this log was written; the design document gives no decision dates)

Context: the app keeps notes and tasks, and spaces can be shared between users. With shared editing, a
mistake in access checks is expensive.

Decision: use PostgreSQL 16. The database enforces access, links between records and history itself. The
design assumes a fresh start.

Consequences:

- Access, same-space links and history are checked by the database (see ADR-002 and ADR-003), not only by
  application code.
- No data migration is planned. Not done: a migration plan, if any existing MongoDB data must be kept.

Rejected alternatives:

- MongoDB (keeping it): access mistakes cost too much with shared editing, and it cannot enforce access,
  links and history the way the database can.

## ADR-002: Access control per space only, enforced by Row Level Security

- Status: Accepted
- Date: 2026-11-26 (date this log was written; the design document gives no decision dates)

Context: items are shared between people. A space is a top-level area (no parent); everything else lives
inside a space and every row carries a `space_id`, so one lookup in `space_members` decides access without
walking the area tree.

Decision: access is granted per space by role; everything inside inherits it. No per-document sharing.

| Role | Read | Edit | Roll back versions | Manage members | Hard-delete |
| --- | --- | --- | --- | --- | --- |
| `owner` | yes | yes | yes | yes | yes |
| `editor` | yes | yes | yes | no | no |
| `viewer` | yes | no | no | no | no |

Enforcement:

- Row Level Security on every table. The server starts each transaction with
  `select set_config('app.user_id', '<uuid>', true)`, and policies compare it against `space_members`.
- Composite foreign keys `(space_id, area_id)`, `(space_id, parent_task_id)`, `(space_id, assignee_id)` keep
  references inside one space. The assignee must be a member; when the member leaves, `assignee_id` is
  cleared (`ON DELETE SET NULL (assignee_id)`).
- At least one owner always remains (deferred constraint trigger).
- `space_id` is immutable (guess: moving records between spaces is not supported in the first version;
  copy then delete).
- Invites store only the SHA-256 hash of the token; `create_invite` and `accept_invite` are the only way in;
  an invite can be bound to an email.
- Each user gets a personal space on sign-up that cannot be moved, archived or deleted.
- Users are identified by Keycloak's `sub` (`users.keycloak_sub`); the app stores no passwords. The sub
  lookup and the first-sign-in insert use a separate `organizer_auth` role; the app role cannot read
  `keycloak_sub`.

  Note (2026-12-10): `users.email` is no longer unique (a plain index remains for lookup). Email is owned by
  Keycloak; the identity key is `keycloak_sub`.

  Note (2026-12-10): guest mode (ADR-015 in [`../architecture/decisions.md`](../architecture/decisions.md))
  and `password_hash` were removed by editing the initial schema in place, since there is no production
  data yet.

Consequences:

- A missing filter in application code cannot leak another user's rows.
- No sharing of a single document with someone outside its space.
- Records cannot move between spaces in the first version (guess).

Rejected alternatives: none named in the design (per-document sharing is excluded by the decision itself).

## ADR-003: One shared `revisions` journal with full snapshots for all four entities

- Status: Accepted
- Date: 2026-11-26 (date this log was written; the design document gives no decision dates)

Context: every area, document, task and event needs a version history.

Decision:

- Every change is stored as a full snapshot in one `revisions` table (columns include `entity_type`,
  `entity_id`, `version`, `op`, `snapshot`, `ydoc_snapshot`, `changed_fields`, `author_ids`, `source`,
  `restored_from`), with `unique (entity_id, version)`. The snapshot holds all fields after the change,
  without `ydoc` and `search`. A version is read with one query; a diff between two versions is computed
  when shown.
- Triggers are the only writer. The application role cannot insert into `revisions`; bypassing the
  triggers requires owner rights.
- Rollback: `restore_revision(type, id, version)` never rewrites history. The old snapshot becomes a new
  version with `op = restore` and `restored_from` set. Editors and owners can roll back, and a rollback can
  be rolled back the same way. For documents the sync server must reload `ydoc` and push it to open clients.
  *Update 2026-12-11 (history API, H3):* a rollback of a document restores only its metadata (title, area,
  position) and never touches `ydoc`, `content` or `plain_text`; restoring document content belongs to the
  co-editing step and is allowed only when no other clients are connected.
- Deleting sets `deleted_at` and writes `op = delete`; clearing `deleted_at` writes `op = restore`.

Consequences:

- Rollback never deletes history.
- `purge_trash(age)` removes records trashed longer than the age (30 days, guess) together with their
  versions. Deleting an account removes every space they solely own, including the log.
  So history is lost for purged and deleted records.
- Size: a 50 KB document with 200 versions is roughly 10-20 MB with Yjs snapshots (an estimate, not a
  measurement). If `revisions` grows large it can be partitioned by month, or old snapshots replaced by
  diffs, without changing the table's shape. Load testing and the partitioning decision are not done.

Rejected alternatives: none named in the design.

## ADR-004: Real-time co-editing only for documents, with a block editor on Yjs

- Status: Accepted
- Date: 2026-11-26 (date this log was written; the design document gives no decision dates)

Context: documents are edited by several people at once. Documents use a block editor (lists, toggles,
checklists, headings).

Decision: documents are co-edited through a CRDT (Yjs); each client holds a copy, edits merge without
conflicts, and the server only relays and stores them. The editor is BlockNote, verified by a prototype in
`editor-prototype/` (BlockNote 0.57, Yjs, Hocuspocus 4.9, React 19) whose end-to-end test drives two real
browsers and passes: toggles with nested children, toggleable headings, checklists and bullet lists sync;
a toggle created through the slash menu syncs; concurrent edits to different blocks both survive and
cursors are shown; collapsing a toggle is view state only; a client that joins later loads the stored
document.

Note: TipTap: not evaluated in the design (open question).

Data flow:

- The client connects over WebSocket; the server checks the token and the user's role in the document's
  space. A `viewer` gets the document read-only.
- The server loads `documents.ydoc` and keeps the document in memory while anyone is editing.
- Edits travel as Yjs updates; cursors and presence use awareness and are not stored.
- Every few seconds (debounced) the server saves `ydoc` and the derived `content` and `plain_text`. These
  saves do not create versions; they only set `has_unversioned_changes`.
- Versions come from checkpoints: `create_document_checkpoint(doc, authors)`, called by the sync server when
  everyone has left the document, every 10 minutes of active editing (guess), and on a "Save version"
  button. Checkpoints record all co-authors in `author_ids`. Changing document metadata (title, area,
  labels) creates a version immediately.

Consequences (prototype findings that affect the server):

- BlockNote 0.57 enables collaboration only through `withCollaboration(...)` from `@blocknote/core/yjs` and
  needs the optional peers `y-prosemirror` and `y-protocols`; without them the editor looks fine but never
  syncs.
- Mantine 9 needs React 19 with this BlockNote version.
- The prototype keeps Yjs state in files; the production server must write it to PostgreSQL and enforce
  roles per connection.
- The block tree serialises to JSON, which is what goes into `documents.content`.
- The Hocuspocus server writing to PostgreSQL with per-connection role checks is not done yet.

Rejected alternatives: none named in the design.

## ADR-005: Tasks, events and areas are not co-edited

- Status: Accepted
- Date: 2026-11-26 (date this log was written; the design document gives no decision dates)

Context: fields of tasks, events and areas are short. Task and event descriptions use the same block JSON
as documents but are edited by one person at a time.

Decision: the client sends `PATCH { baseVersion, changes }`. The server runs
`UPDATE ... WHERE id = $1 AND version = $base`. If that touches no rows, it calls
`changed_fields_since(id, base)` and answers 409 only when the same fields were changed; otherwise it
re-applies the edit on the new version. Other members receive the change over the same WebSocket after
commit, using PostgreSQL `LISTEN/NOTIFY` (guess).

Note (2026-12-07): the live-update transport is superseded by ADR-011 in
[`../architecture/decisions.md`](../architecture/decisions.md): NOTIFY → API → Server-Sent Events, not WebSocket.

Consequences:

- Concurrent edits to different fields merge; edits to the same field give a 409.
- Live propagation: trigger `t9_notify` sends `{space_id, entity, id, op, version}` on channel
  `organizer_changes` (2026-12-10; see the README). Delivery through the API is not built yet.
  Note (2026-12-11): superseded by ADR-017 (payload `{type, id, spaceId, version}`, member and invite
  notifications, delivery over SSE).
- The REST/WebSocket API and the code that sets `app.user_id` are not done yet.

Rejected alternatives: none named in the design (real-time co-editing for these entities is not chosen).

## ADR-016: Revisions are kept forever in v1

- Status: Accepted
- Date: 2026-12-11

Context: the history API (list, read and restore revisions of areas, documents, tasks and events) makes
`revisions` user-visible. `revisions` grows with every change; ADR-003 already notes its size risk.

Decision:

- In v1 revisions are never deleted automatically: there is no retention period and no thinning of old
  versions.
- Revisions are removed only together with their object: when `purge_trash` deletes a record trashed longer
  than its interval (and everything under a purged area or space), and when an account deletion removes the
  spaces the user solely owns.
- The retention policy (age or count limits, thinning, partitioning) is decided later, with measurements.

Consequences:

- Every version of a live object can be listed and restored.
- Storage grows without bound until a retention policy exists (see ADR-003, size).

Rejected alternatives: a fixed retention period now (no data yet to choose one).

## ADR-017: Live updates over SSE, payload shape, and creators set by the database (L4)

- Status: Accepted
- Date: 2026-12-11

Context: ADR-011 chose NOTIFY and Server-Sent Events. The API part was not built, `space_members` and
`space_invites` sent no notification (a client was not told when it gained or lost a space), and an
insert as `organizer_app` could still supply another user's `created_by`.

Decision:

- S1: `GET /api/stream`, one SSE stream per connection, authenticated only by the `Authorization` header
  (never a token in the URL); headers `text/event-stream`, `no-cache`, `keep-alive`, `X-Accel-Buffering: no`;
  the route hijacks the reply and writes to the raw response. Framing: one `data: <json>` line per message,
  no `event:` field.
- S2: messages carry no entity data: `{ type: "<kind>.<op>", id, spaceId, version }`, kind area, document,
  task, event, space (an area without a parent), member, invite; op created, updated, deleted (trash or hard
  delete), restored. The NOTIFY payload has exactly these four keys (`version` null for members and invites)
  and is built by `notify_change` and `notify_member_change` (trigger `t9_notify`).
- S3: each stream keeps an in-memory set of the live spaces the user is a member of, with the role (loaded
  on connect through `withUserTx`), and receives only changes of those spaces; `invite.*` only where the
  role is owner. The initial load, every reload and every notification run in one serial queue, and a
  load always replaces the set (never merges), so a revocation cannot be undone by a stale load. A reload
  that drops a space sends `access_revoked`; a failed reload sends `resync` to that user's streams and ends
  them, and the notification still goes to the other holders. `member.deleted` of the user and
  `space.deleted` send `{type:"access_revoked", spaceId}` and drop the space; `member.created` of the user
  re-loads that user's set from the database and forwards the event; `member.updated` of the user re-loads
  it too (role); `space.restored` re-loads the sets of all connected users. Notifications are routed one at a time, in order.
- S4: no replay (`Last-Event-ID` ignored); the first message is `{type:"ready"}`; heartbeat comment
  `: ping` every 25 s.
- S5: the polling fallback (every 30 s while the stream is down) is client side only.
- S6: one dedicated `pg.Client` per API process (not from the pool) runs `LISTEN organizer_changes`; on an
  error or end it reconnects with exponential backoff (100 ms doubling to 10 s) and then sends
  `{type:"resync"}` to every stream after re-loading every connected user's set (changes missed while it
  was down, such as a removed member, are applied first). The client has `connectionTimeoutMillis` 5 s
  and `keepAlive`. Without a configured listen URL the route still works (ready,
  heartbeat, expiry) but delivers no changes.
- S7: a stream ends at the access token's `exp` with `{type:"token_expired"}` (timer capped at 2^31-1 ms);
  a token without `exp` gets a 1 h lifetime (`maxStreamMs`), ending the same way.
- S8: at most 5 concurrent streams per user (429 `too_many_streams`, before the reply is hijacked). On
  `app.close()` a `preClose` hook ends every stream, clears its timers and closes the LISTEN client, before
  the server waits for open connections and before the `onClose` hook destroys the pool.
- L4: under the API (`app.user_id` set), `bump_version` sets `created_by` (and so `updated_by`) of every
  inserted area, document, task and event to `app_user_id()`, whatever the insert supplied. Without
  `app.user_id` (sign-up trigger, superuser) a supplied `created_by` is kept.

Consequences:

- A client refetches after `ready`, `resync` and each change; lost notifications are covered by `resync`
  and the refetch on reconnect, not by replay.
- One extra database connection per API process; the space sets are per process (several API processes
  each hold their own LISTEN connection).
- A hard delete and a trash both read `<kind>.deleted`; the client refetches and gets 404 either way.

Rejected alternatives: a token in the query string (leaks into logs); replay with `Last-Event-ID` (needs a
stored event log); trusting the `member.created` payload alone to add a space (the set is re-loaded under
RLS instead).

## Open items (guesses to confirm)

- Document checkpoint interval of 10 minutes of active editing, and trash retention of 30 days.
- Records cannot move between spaces in the first version.
- `recurrence` (RRULE) and `attendee_ids` on events are in scope now.
- A user who is the only owner of a space deletes the space when deleting the account.
