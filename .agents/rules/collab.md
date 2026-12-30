---
trigger: model_decision
description: Real-time collaboration (Yjs / Hocuspocus) rules and invariants.
---

## Collab

- `apps/collab` (ADR-018 in `docs/database/decisions.md`): Hocuspocus 4.10.0, single instance; documents are
  `document:<uuid>` (`parseDocumentName` in `@organizer/shared`); the Yjs fragment name comes only from
  `BLOCKNOTE_FRAGMENT` in `@organizer/editor`.
- Database: connects as a login granted `organizer_collab` (no table privileges), only through the
  `collab_*` security definer functions; never `withUserTx`, never `app.user_id`.
- Token checked at connect only (`@organizer/auth`); collab remembers its `exp` per connection and closes
  the connection when it passes (close code 4401, reason `token_expired`; a token without `exp` stays
  open until disconnect; a token whose `exp` has already passed at connect, accepted only through the clock
  tolerance, is rejected at connect with `token_expired`); clients refresh the token and reconnect shortly before `exp` (about 60 s) to
  avoid the close, and reconnect with a fresh token after a `token_expired` close; when the signing keys
  cannot be fetched (Keycloak down, `createKeySet`: a cached key still verifies) the connect is rejected
  with `auth_unavailable` (logged; retry later), not `invalid_token`; viewers are read-only; access loss (member removed or
  downgraded, document, a folder above it or the space trashed, or the document or a folder above it moved
  under a trashed folder) closes the connection (LISTEN `organizer_changes`; `document.updated` rechecks
  that document's connections; `folder.deleted`, `folder.updated` and `space.deleted` recheck every
  connection). An archived document (itself or a folder above it) is read only for everyone:
  `collab_check_access` gives at most viewer, `collab_store_document` refuses it unless its `p_edited_at`
  (the time of the last pending edit, collab's clock) is not later than the archive time (the earliest
  `archived_at` of the document and the folders above it, chain locked `for key share`): that final store is
  written (content only, no revision, no new version), so no edit made before an archive is lost. Clock
  assumption: `p_edited_at` (collab's clock) is compared with `archived_at` (the database's `now()`), so the
  collab and database hosts must be clock-synced (NTP); skew shifts the cut-off by as much.
  `collab_create_checkpoint` silently drops null and non-member contributors (once, before the archived
  branch; none left: the checkpoint is still written with empty `contributor_ids`) and refuses only a
  non-member initiator (`created_by`, 22023, `NotMemberError`) (2026-12-17); collab also filters the
  contributors first (`checkAccess`).
  `collab_create_checkpoint` writes nothing for an archived document (same version, the flag stays set, so
  the checkpoint happens after the unarchive; its contributors are kept in `unversioned_contributor_ids` and
  merged into that checkpoint's authors) and refuses a content restore of one. On `document.archived`
  (that document) and `folder.archived` (the loaded documents of that space; `collab_load_document` returns
  the space) collab stores the pending edits first; then on `document.archived` / `document.unarchived`
  (that document) and `folder.archived` / `folder.unarchived` (every connection) open connections become
  read-only (not closed) or writable again.
- Type change (capture-classify.md 9, 0010): `collab_check_access` gives no access to a dormant document
  and `collab_load_document` refuses it (P0002). On `entity.kind_changed` for a loaded document collab
  stores the pending edits first, then rechecks its connections, which close (4403 `access_revoked`).
  `collab_store_document` writes a dormant document only when `p_edited_at` is not later than the time
  it went dormant (the `created_at` of the first revision of another kind after its last document
  revision, so a later type change does not move the cut-off; the archive cut-off pattern, same clock
  assumption; no notification);
  `collab_create_checkpoint` writes nothing for it and keeps the contributors in
  `unversioned_contributor_ids`; `collab_lock_document_version` answers its version. Seed: a document
  never stored by collab (`ydoc` null, e.g. created by a type change) is loaded with its `content`
  (`collab_load_document` returns it only then); collab builds the Yjs state from the blocks
  (`blocksToYXmlFragment`, fragment `BLOCKNOTE_FRAGMENT`) and writes it with `collab_seed_document`
  (security definer, `organizer_collab` only: `ydoc` only, while still null under a row lock; content,
  `plain_text` and `has_unversioned_changes` untouched (`is_seeding`, honoured only for the table
  owner); no version, revision or notification; archived documents too), so opening a converted
  document (a viewer too) makes no version and a later load never seeds again.
- Store (debounced) writes `ydoc`, `content`, `plain_text` (`blocksToPlainText`; the searched text),
  `has_unversioned_changes`, `content_updated_at` only and
  notifies `document.content` (forwarded by `GET /api/stream`); revisions come only from checkpoints (last
  client leaves, interval, stateless `{type:"checkpoint"}`, shutdown) and restores (stateless
  `{type:"restore", version}`: the content as of that version; `not_found` for a version < 1, above the
  current one or before any content; refused with `others_connected` while another user is connected). The API's
  document revision restore is metadata only. A `{type:"checkpoint"}` answers `{ type: "checkpoint_done",
version, created }` (`created` false: no changes, no revision); collab reads the version first with
  `collab_lock_document_version` (security definer, `organizer_collab` only, row locked `for no key update`,
  P0002 for a missing or trashed document) in the checkpoint's transaction.
- Env (`dev:collab` and `start:collab` read the root `.env.collab` if it exists): `DATABASE_URL`,
  `KEYCLOAK_ISSUER` (required), `KEYCLOAK_AUDIENCE`, `KEYCLOAK_CLIENT_ID` (default `organizer`),
  `JWT_CLOCK_TOLERANCE_SEC` (30), `COLLAB_PORT` (1234), `STORE_DEBOUNCE_MS` (2000), `STORE_MAX_DEBOUNCE_MS`
  (10000), `CHECKPOINT_INTERVAL_MS` (600000). `GET /health`, `GET /health/ready` like the API.

