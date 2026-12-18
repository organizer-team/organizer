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
- *2026-12-12:* Exception: links between entities are versioned in `link_log` (ADR-020 in
  `docs/architecture/decisions.md`); version restore never touches links.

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
- Versions come from checkpoints: `create_document_checkpoint(doc, authors)` (now `collab_create_checkpoint`,
  ADR-018), called by the sync server when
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

## ADR-018: Co-editing with Hocuspocus

- Status: Accepted
- Date: 2026-12-11

Context: ADR-004 and ADR-010 chose BlockNote on Yjs with a separate Hocuspocus process. The server side was
not built: no database identity for it, no way to read or store content without impersonating a user, no
attribution of content versions, and the API's revision restore could not restore text.

Decision:

- Process: `apps/collab` runs `@hocuspocus/server` 4.10.0 (pinned), single instance, no Redis extension.
- Names: a document is `document:<uuid>` (`documentName`, `parseDocumentName` in `@organizer/shared`); any
  other name is rejected in `onAuthenticate` (`invalid_document_name`).
- Fragment: the Yjs XML fragment is `"blocknote"`, the constant `BLOCKNOTE_FRAGMENT` of `@organizer/editor`,
  which also owns the block schema and the server-side conversions `yDocToBlocks` and
  `blocksToYXmlFragment` (`@blocknote/server-util` 0.57.1). Nothing else hard-codes the name.
- Authentication: `onAuthenticate` verifies the token with `@organizer/auth` (issuer, JWKS, `aud`
  `organizer`, `azp`), resolves the `sub` with `collab_resolve_user` (collab never creates users: an unknown
  user is rejected, `unknown_user`) and gets the role with `collab_check_access(user, doc)` (NULL: not a
  member, the document or its area chain or space in the trash: `forbidden`). Viewers get
  `connection.readOnly` (their updates are dropped by Hocuspocus). The token is checked only at connect
  time; clients reconnect with a fresh token. Rejection reasons sent to the client: `missing_token`,
  `token_expired`, `invalid_token`, `unknown_user`, `forbidden`, `invalid_document_name`, `shutting_down`
  (the token itself is never logged).
- Revocation: collab LISTENs on `organizer_changes` (one connection per process). `member.deleted` and
  `member.updated` re-check that user's connections; `document.deleted` closes every connection of the
  document; `space.deleted` and `area.deleted` (and a LISTEN reconnect) re-check every connection. A
  connection without access, or downgraded to viewer while read-write, is closed (reason `access_revoked`);
  the client reconnects and goes through `onAuthenticate` again.
- Database identity: role `organizer_collab` with no table privileges; it executes only these security
  definer functions (pinned `search_path`, validated input, never `app.user_id`):
  `collab_resolve_user(sub)`, `collab_check_access(user_id, doc_id)`, `collab_load_document(doc_id)`,
  `collab_store_document(doc_id, ydoc, content, plain_text)`, `collab_create_checkpoint(doc_id, created_by,
  contributor_ids, restored_from_version default null)` and `collab_load_content_at(doc_id, version)`
  (needed by restore, since the role cannot read `revisions`: `document_content_at`, P0002 for a version
  below 1 or above the current one, or with no content revision at or before it). No function in schema `public` is executable
  by PUBLIC (`revoke execute on all functions … from public` plus the matching default privilege);
  `organizer_app` and `organizer_auth` get every function back explicitly except `purge_trash` and the
  `collab_*` functions, so `organizer_collab` cannot call the functions that trust `app.user_id`
  (`create_invite`, `accept_invite`, `has_role`, …) even after setting it. `organizer_app` has no UPDATE on
  `documents.content`, `ydoc`, `plain_text` and `has_unversioned_changes`. The checkpoint marker
  (`app.checkpoint`, read by `is_checkpoint`) counts only when `current_user` is the owner of the tables,
  i.e. inside `collab_create_checkpoint`; `app.author_ids` and `app.revision_source` are read only then.
  `collab_store_document` clears the marker at entry. `collab_create_checkpoint` raises 22023 unless
  `created_by` (if given) and every contributor is a member of the document's space (collab leaves out
  contributors who lost access), and 55000 for a restore when there is nothing stored to checkpoint.
- Persistence: custom `onLoadDocument` (`collab_load_document` → `Y.applyUpdate`; NULL is an empty
  document) and `onStoreDocument` (`Y.encodeStateAsUpdate`, `yDocToBlocks` on the server,
  `collab_store_document`), debounce 2000 ms, max 10000 ms (`STORE_DEBOUNCE_MS`, `STORE_MAX_DEBOUNCE_MS`).
  A store writes `ydoc`, `content`, `plain_text` (`blocksToPlainText` of `@organizer/editor` on the same
  blocks, the only plain-text implementation), `has_unversioned_changes = true` and `content_updated_at`
  only: no revision, no new version. `documents.search` is a generated `tsvector` column
  (`to_tsvector('russian', title || ' ' || plain_text)`, GIN index), so a store keeps search current
  (note 2026-12-16: replaced by ADR-026 in `docs/architecture/decisions.md`: `documents.search` is gone,
  search is a trigram `ILIKE` on `title` and `plain_text`; a store still keeps it current through
  `plain_text`). A state identical to the last loaded or stored one is not stored again. A
  stored state over 5 MB is logged as a warning; WebSocket `maxPayload` is 2 MB.
- Attribution: `revisions.contributor_ids` and `revisions.created_by`. A checkpoint lists the users whose
  updates were applied since the last checkpoint (tracked in memory per document in `onChange`; viewers
  never qualify; reset after each checkpoint); `created_by` is the requester of a manual checkpoint or a
  restore and NULL for an automatic checkpoint. Revisions written for API changes have `created_by` = the
  user and `contributor_ids = {created_by}`.
- Checkpoints (the contributor set taken first, then a forced store and `collab_create_checkpoint`, all
  under a per-document lock; the set is put back on failure): when the last client leaves (before unload),
  every `CHECKPOINT_INTERVAL_MS` (default 600000) per loaded document, on the stateless message
  `{type:"checkpoint"}` (editor or owner) and on graceful shutdown. A revision is created only when
  `has_unversioned_changes` is true; it stores the block tree in `revisions.content` (never a Yjs copy).
  No empty revisions.
- Content vs metadata: `has_unversioned_changes` is owned by the content (set by a store, cleared by a
  checkpoint); API metadata changes keep it. Metadata revisions store `content` NULL; the content at version
  N is that of the latest revision at or below N with content (`document_content_at`). `version` grows only
  when a revision is created (metadata change, checkpoint, restore).
- Restore: stateless `{type:"restore", version}` (a positive integer: a version of this document), editor
  or owner. The content restored is the content as of that version (`collab_load_content_at`: the latest
  content revision at or before it; a metadata-only version restores the content valid then). A version
  below 1 or above 2^31-1 (the schema rejects it; the server answers `not_found`), above the current one, or before any
  content checkpoint gives `not_found`. If a
  connection of another user is open (or authenticated and being set up) the reply is
  `others_connected`; other tabs of the same user do not block. The check and taking a per-document restore
  lock happen in one synchronous step, and `onAuthenticate` waits for that lock before it registers a new
  connection, so no connection can join between the check and the replace. Steps: checkpoint (created_by =
  requester); in one Yjs transaction clear the fragment and insert that content with
  `blocksToYXmlFragment`; store; checkpoint with `restored_from_version` = the requested version (`op =
  restore`); reply `{type:"restore_done", version}`. The steps after the content is loaded hold the
  per-document checkpoint lock, so no timer, manual or unload checkpoint can consume the stored change in
  between. The replace always creates new Yjs items, so the restore revision is written even when the
  restored content equals the current one; if the database still finds nothing to checkpoint (55000) the
  client gets `{type:"error", code:"internal"}`, never `restore_done`. A pending (authenticated, not yet
  attached) connection stops counting after 10 s or when the document load fails. The API's `POST /api/documents/:id/revisions/:version/restore`
  restores metadata only.
- Stateless contract (`CollabRequest`, `CollabReply` in `@organizer/shared`): requests `{type:"checkpoint"}`,
  `{type:"restore", version}`; replies `{type:"checkpoint_done", version}` (the current version if nothing
  changed), `{type:"restore_done", version}`, `{type:"error", code}` with `forbidden`, `not_found`,
  `others_connected`, `unknown_message` (not JSON, unknown type or malformed) and `internal` (a server
  failure, retryable). Replies go only to the requesting connection. The role is checked before the message is parsed: a read-only (viewer) connection gets
  `forbidden` for any stateless message. A requester or contributor who loses membership during a
  checkpoint or restore also gets `forbidden`.
- Live notifications: `collab_store_document` sends `{type:"document.content", id, spaceId, contentUpdatedAt}`
  on `organizer_changes` (no throttling); the API's SSE stream forwards it with the usual per-space filter
  (viewers included). Checkpoints and restores send the normal `document.updated` with the new version.
  Client contract: on `document.content` mark the document stale and refetch at most every ~5 s, only while
  it is visible.
- Operations: Zod config (`COLLAB_PORT` 1234, `DATABASE_URL`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`,
  `KEYCLOAK_CLIENT_ID`, `JWT_CLOCK_TOLERANCE_SEC`, `STORE_DEBOUNCE_MS`, `STORE_MAX_DEBOUNCE_MS`,
  `CHECKPOINT_INTERVAL_MS`), fail fast; `GET /health` and `GET /health/ready` (database reachable and signing
  keys loaded); graceful shutdown on SIGTERM/SIGINT: stop accepting connections, store and checkpoint every
  loaded document, close connections, the LISTEN connection and the pool (no timeout yet); pino logs for
  connect/disconnect, store, checkpoint and auth rejections.

TODO (section 7, out of scope here): the deploy-time login role of collab (a login granted
`organizer_collab`, its password and connection limits), Caddy/WebSocket routing and the production
configuration. `organizer_app` can set `app.revision_op` / `app.restored_from` and forge restore
markers; harden before deploy.

Consequences:

- collab can only do what the six functions allow; a bug in it cannot read or write other tables.
- Content versions are attributable to everyone who edited, also when nobody pressed "Save version".
- A restore needs the other users to leave first; clients must show `others_connected`.
- A content restore is addressed by version, which the history API already exposes.
- Known v1 limitation: a contributor who lost membership of the space before the checkpoint is left out of
  that revision's `contributor_ids` (the function accepts members only), so their edits are not attributed.

Rejected alternatives: the Hocuspocus Database extension (no control over checkpoints and validation);
connecting collab as `organizer_app` with `app.user_id` (impersonation); storing a Yjs copy per revision
(size; the block tree is enough to restore); restoring content through the API (the live Yjs state would
diverge from the database).

Note (2026-12-17): `collab_create_checkpoint` no longer raises 22023 for a non-member contributor. It
drops null and non-member contributors (a member removed between collab's `checkAccess` filter and the
call, a deleted account) once, before anything is written, so neither the revision nor the archived
branch's `unversioned_contributor_ids` can hold a former member or a deleted user; with none left the
checkpoint is still written with empty `contributor_ids`. Only a non-member `created_by` (the initiator)
is still refused with 22023 (collab's `NotMemberError`: `forbidden`). collab keeps its own filter. A
checkpoint or restore no longer fails because a contributor was removed meanwhile.

## Open items (guesses to confirm)

- Document checkpoint interval of 10 minutes of active editing, and trash retention of 30 days.
- Records cannot move between spaces in the first version.
- `recurrence` (RRULE) and `attendee_ids` on events are in scope now.
- A user who is the only owner of a space deletes the space when deleting the account.
