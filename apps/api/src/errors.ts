import {
  AlreadyMemberResponse,
  BlockingSpace,
  InviteEmailMismatchResponse,
  SoleOwnerResponse,
} from '@organizer/shared';
import { z } from 'zod';

const ConflictResponse = z.object({
  error: z.literal('conflict'),
  current: z.unknown(),
  conflictingFields: z.array(z.string()),
});

const ParentTrashedResponse = z.object({
  error: z.literal('parent_trashed'),
  folderId: z.uuid().optional(),
  folderTitle: z.string().optional(),
});

/** An error the API answers with `status` and body `{"error": code, ...extra}`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra body fields (e.g. `current` and `conflictingFields` of a 409 conflict). */
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const invalidRequest = () => new ApiError(400, 'invalid_request');
export const invalidPosition = () => new ApiError(400, 'invalid_position');
export const notFound = () => new ApiError(404, 'not_found');
export const forbidden = () => new ApiError(403, 'forbidden');
/** The target area/parent is not an area of the object's space (or not visible). */
export const crossSpace = () => new ApiError(422, 'cross_space');
/**
 * Restore or move under a folder (or space) that is itself in the trash. A restore names the topmost
 * trashed folder of the chain (`folderId`, `folderTitle`; para-model d.2).
 */
export function parentTrashed(folder?: { id: string; title: string }): ApiError {
  const body = ParentTrashedResponse.parse({
    error: 'parent_trashed',
    ...(folder ? { folderId: folder.id, folderTitle: folder.title } : {}),
  });
  const { error, ...extra } = body;
  return new ApiError(409, error, extra);
}
/** Delete forever of an entry that is not (or no longer) in the trash (restored meanwhile). */
export const notInTrash = () => new ApiError(409, 'not_in_trash');
/** The object (or a folder above it, or a link end) is archived: read only (ADR-021). */
export const archived = () => new ApiError(409, 'archived');
/** PATCH `status: done` (or a create with it) on a repeating task: use the complete route (e.3). */
export const useComplete = () => new ApiError(422, 'use_complete');
/** The calendar range or its expansion is too large (366 days; 1000 occurrences per series, 5000 per request). */
export const rangeTooLarge = () => new ApiError(422, 'range_too_large');
/** Send (capture-classify.md 5.3): the item is not in the Inbox / an inbox entry has no kind yet. */
export const notInInbox = () => new ApiError(409, 'not_in_inbox');
export const notClassified = () => new ApiError(422, 'not_classified');
/** Event CHECKs (para-model f.2): the API validates first; these are a backstop. */
const EVENT_CHECKS = new Set([
  'events_shape_check',
  'events_rrule_check',
  'events_exceptions_check',
  'events_description_check',
  'events_location_check',
  'events_rrule_until_check',
  'tasks_rrule_until_check',
]);
/** The pair is already linked (t5_link_check or the links' unique index / constraint). */
export const alreadyLinked = () => new ApiError(409, 'already_linked');
const LINK_UNIQUE = new Set([
  'already_linked',
  'item_links_pair_idx',
  'project_areas_project_id_area_id_key',
]);
/** PATCH: a requested field was changed by someone else since `baseVersion`. */
export function editConflict(current: unknown, conflictingFields: string[]): ApiError {
  const body = ConflictResponse.parse({ error: 'conflict', current, conflictingFields });
  return new ApiError(409, body.error, {
    current: body.current,
    conflictingFields: body.conflictingFields,
  });
}

/** The invite states that end an invite link (inspect_invite, accept_invite; para-model i.10): 410. */
const INVITE_GONE = new Set(['invite_revoked', 'invite_used', 'invite_expired', 'space_deleted']);

/** invite_email_mismatch: the DETAIL is the masked invite email (mask_email), never the full one. */
function inviteEmailMismatch(detail: unknown): ApiError {
  const body = InviteEmailMismatchResponse.parse({
    error: 'invite_email_mismatch',
    maskedEmail: typeof detail === 'string' ? detail : '***',
  });
  return new ApiError(403, body.error, { maskedEmail: body.maskedEmail });
}

const AlreadyMemberDetail = z.object({ spaceId: z.uuid(), spaceName: z.string() });

/** already_member: the DETAIL is `{"spaceId", "spaceName"}` (only after every invite check passed). */
function alreadyMember(detail: unknown): ApiError {
  let parsed: unknown;
  try {
    parsed = typeof detail === 'string' ? JSON.parse(detail) : undefined;
  } catch {
    parsed = undefined;
  }
  const d = AlreadyMemberDetail.safeParse(parsed);
  if (!d.success) return new ApiError(409, 'already_member');
  const body = AlreadyMemberResponse.parse({ error: 'already_member', ...d.data });
  return new ApiError(409, body.error, { spaceId: body.spaceId, spaceName: body.spaceName });
}

/** sole_owner (delete_account): the DETAIL is the JSON array of the blocking spaces `[{ id, name }]`. */
function soleOwner(detail: unknown): ApiError | null {
  let parsed: unknown;
  try {
    parsed = typeof detail === 'string' ? JSON.parse(detail) : undefined;
  } catch {
    parsed = undefined;
  }
  const d = z.array(BlockingSpace).min(1).safeParse(parsed);
  // a DETAIL that does not parse is a server fault (500 internal_error), never a 409 without spaces
  if (!d.success) return null;
  const body = SoleOwnerResponse.parse({ error: 'sole_owner', spaces: d.data });
  return new ApiError(409, body.error, { spaces: body.spaces });
}

/**
 * Maps a PostgreSQL error to an `ApiError` by its SQLSTATE and constraint name (set by the
 * schema's RAISE ... CONSTRAINT), never by message text. Returns null for anything else
 * (answered as 500 internal_error). Deferred checks (last_owner) fail at COMMIT, inside
 * `withUserTx`, and reach this mapper the same way.
 */
export function mapDbError(err: unknown): ApiError | null {
  if (typeof err !== 'object' || err === null) return null;
  const { code, constraint, detail } = err as {
    code?: unknown;
    constraint?: unknown;
    detail?: unknown;
  };
  if (typeof code !== 'string') return null;
  switch (code) {
    case '42501':
      // the invite routes (inspect_invite, accept_invite): 403 with their own codes (i.12)
      if (constraint === 'email_not_verified') return new ApiError(403, 'email_not_verified');
      if (constraint === 'invite_email_mismatch') return inviteEmailMismatch(detail);
      // t8_owner (a space created while its creator's account is deleted) and delete_account (no
      // current user, also a second concurrent deletion): the account is gone (ADR-025)
      if (constraint === 'account_deleted') return new ApiError(403, 'account_deleted');
      return forbidden();
    case '23514':
      if (constraint === 'last_owner') return new ApiError(422, 'last_owner');
      if (constraint === 'personal_space') return new ApiError(422, 'personal_space');
      if (constraint === 'cycle') return new ApiError(422, 'cycle');
      if (constraint === 'folder_too_deep') return new ApiError(422, 'folder_too_deep');
      if (constraint === 'cross_space') return crossSpace();
      // a task's new assignee is not a member of the space (t1_assignee)
      if (constraint === 'not_a_member') return new ApiError(422, 'not_a_member');
      // a repeating task is completed with POST /api/tasks/:id/complete, never set done (t1_routine)
      if (constraint === 'use_complete') return useComplete();
      // a folder links only items in Resources that do not live in that folder (t5_link_check)
      if (constraint === 'link_folder_target') return new ApiError(422, 'invalid_request');
      if (EVENT_CHECKS.has(constraint as string)) return invalidRequest();
      return null;
    // A link end that is not visible or not active (t5_link_check).
    case 'P0002':
      if (constraint === 'not_found') return notFound();
      // an unknown invite token (also one of a purged space)
      if (constraint === 'invite_not_found') return new ApiError(404, 'invite_not_found');
      // change_item_kind (0010): a cross-kind restore of a version that does not exist
      if (constraint === 'revision_not_found') return notFound();
      return null;
    // An archived object is read only (t1_archived, t5_link_check, restore_revision, archive_container).
    // delete_forever, empty_trash, delete_space_forever: the entry is not in the trash (any more).
    case '55000':
      if (constraint === 'archived') return archived();
      if (constraint === 'not_in_trash') return notInTrash();
      // delete_account: still the only owner of a live shared space (ADR-025)
      if (constraint === 'sole_owner') return soleOwner(detail);
      // revoke_invite: the invite was used, or is already revoked
      if (constraint === 'invite_used' || constraint === 'invite_revoked')
        return new ApiError(409, constraint);
      return null;
    case '22023':
      // archive_container: baseVersion above the current version
      if (constraint === 'base_version_ahead') return new ApiError(422, 'invalid_request');
      // archive_container: changed since baseVersion (the API answers the PATCH-shaped 409 first)
      if (constraint === 'base_version_stale') return new ApiError(409, 'conflict');
      // complete_task on a task without a rule (the API completes those itself)
      if (constraint === 'not_a_routine') return invalidRequest();
      if (INVITE_GONE.has(constraint as string)) return new ApiError(410, constraint as string);
      // delete_space_forever: the typed name is not exactly the space's name
      if (constraint === 'name_mismatch') return new ApiError(422, 'name_mismatch');
      // events (t0_event_check): a time zone PostgreSQL does not know, derived instants missing
      if (constraint === 'unknown_timezone' || constraint === 'event_fields')
        return invalidRequest();
      // search_candidates: the text pass without a run of 3 letters or digits (the API never asks)
      if (constraint === 'search_text_too_short') return invalidRequest();
      // change_item_kind (0010): not an item kind, or a project, area or folder id (the API checks first)
      if (constraint === 'invalid_kind' || constraint === 'not_an_item') return invalidRequest();
      return null;
    // Serialization failure or deadlock (concurrent writes; a backstop, e.g. for moves): retry.
    case '40001':
    case '40P01':
      return new ApiError(409, 'conflict');
    case '23505':
      if (constraint === 'already_member') return alreadyMember(detail);
      // t5_link_check, or the unique index / constraint under concurrent adds
      if (LINK_UNIQUE.has(constraint as string)) return alreadyLinked();
      return new ApiError(409, 'conflict');
    default:
      return null;
  }
}

/**
 * Fastify's own request errors (body parsing, content type, size, other 4xx) as our codes; null for
 * anything else (a 5xx or an error without a 4xx `statusCode`: 500 `internal_error`).
 */
export function fastifyErrorBody(err: unknown): { status: number; code: string } | null {
  const e = err as { code?: unknown; statusCode?: unknown };
  switch (e.code) {
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return { status: 400, code: 'invalid_json' };
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return { status: 415, code: 'unsupported_media_type' };
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return { status: 413, code: 'payload_too_large' };
  }
  if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500)
    return { status: 400, code: 'bad_request' };
  return null;
}
