import { z } from 'zod';
import { ListQuery, page } from './content.js';

/** A member's role in a space, weakest to strongest: viewer, editor, owner. */
export const SpaceRole = z.enum(['owner', 'editor', 'viewer']);
export type SpaceRole = z.infer<typeof SpaceRole>;

/** `GET /api/me`: the signed-in user and their personal space. */
export const MeResponse = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(80),
  email: z.string().min(1),
  /** The token's `email_verified` claim at the last sign-in (missing = false); invites need it. */
  emailVerified: z.boolean(),
  personalSpaceId: z.uuid(),
});
export type MeResponse = z.infer<typeof MeResponse>;

/** One space (top-level area) the user is a member of. */
export const SpaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  role: SpaceRole,
  isPersonal: z.boolean(),
});
export type SpaceSummary = z.infer<typeof SpaceSummary>;

/** `GET /api/spaces`: personal space first, then by name. */
export const SpacesResponse = z.object({ spaces: z.array(SpaceSummary) });
export type SpacesResponse = z.infer<typeof SpacesResponse>;

/** A space name: trimmed, 1–200 characters. */
const SpaceName = z.string().trim().min(1).max(200);

/** `POST /api/spaces` and `PATCH /api/spaces/:id` body. */
export const SpaceNameBody = z.object({ name: SpaceName });
export type SpaceNameBody = z.infer<typeof SpaceNameBody>;

/** Path `:id` of a space route. */
export const SpaceParams = z.object({ id: z.uuid() });
export type SpaceParams = z.infer<typeof SpaceParams>;

/** Path of a member route. */
export const MemberParams = z.object({ id: z.uuid(), userId: z.uuid() });
export type MemberParams = z.infer<typeof MemberParams>;

/** Path of an invite route. */
export const InviteParams = z.object({ id: z.uuid(), inviteId: z.uuid() });
export type InviteParams = z.infer<typeof InviteParams>;

/** One member of a space. */
export const Member = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: SpaceRole,
});
export type Member = z.infer<typeof Member>;

/** `GET /api/spaces/:id/members`: owners first, then by name. */
export const MembersResponse = z.object({ members: z.array(Member) });
export type MembersResponse = z.infer<typeof MembersResponse>;

/** `GET /api/spaces/:id/members` query: `former=true` lists the former members instead. */
export const MembersQuery = z.object({
  former: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type MembersQuery = z.infer<typeof MembersQuery>;

/** A former member of a space (left or was removed; para-model i.9). */
export const FormerMember = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  leftAt: z.iso.datetime({ offset: true }),
});
export type FormerMember = z.infer<typeof FormerMember>;

/** `GET /api/spaces/:id/members?former=true`: most recently left first. */
export const FormerMembersResponse = z.object({ members: z.array(FormerMember) });
export type FormerMembersResponse = z.infer<typeof FormerMembersResponse>;

/** 422: a task's new assignee is not a member of the space (TK-04 c6). */
export const NotAMemberResponse = z.object({ error: z.literal('not_a_member') });
export type NotAMemberResponse = z.infer<typeof NotAMemberResponse>;

/** `PATCH /api/spaces/:id/members/:userId` body. */
export const MemberRoleBody = z.object({ role: SpaceRole });
export type MemberRoleBody = z.infer<typeof MemberRoleBody>;

/** Role an invite can grant: owner only through a role change by an owner. */
export const InviteRole = z.enum(['editor', 'viewer']);
export type InviteRole = z.infer<typeof InviteRole>;

/** `POST /api/spaces/:id/invites` body. */
export const CreateInviteBody = z.object({ email: z.email(), role: InviteRole });
export type CreateInviteBody = z.infer<typeof CreateInviteBody>;

/** `POST /api/spaces/:id/invites` (201): the link is returned once and never stored. */
export const CreateInviteResponse = z.object({
  id: z.uuid(),
  email: z.string(),
  role: InviteRole,
  expiresAt: z.iso.datetime({ offset: true }),
  url: z.url(),
});
export type CreateInviteResponse = z.infer<typeof CreateInviteResponse>;

/**
 * Invite status (para-model i.10), derived in the database (`invite_status`): `revoked` (revokedAt set)
 * > `used` (acceptedAt set) > `expired` (expiresAt passed) > `pending`.
 */
export const InviteStatus = z.enum(['pending', 'used', 'expired', 'revoked']);
export type InviteStatus = z.infer<typeof InviteStatus>;

const Instant = z.iso.datetime({ offset: true });

/**
 * One invite of a space (SP-10); strict, so a token or hash can never slip into the list.
 * `acceptedAt` only when used, `acceptedBy` only when used and that account still exists,
 * `revokedAt` only when revoked; `createdBy` null if the inviter's account is gone.
 */
export const Invite = z.strictObject({
  id: z.uuid(),
  email: z.string(),
  role: InviteRole,
  status: InviteStatus,
  createdAt: Instant,
  createdBy: z.uuid().nullable(),
  expiresAt: Instant,
  acceptedAt: Instant.optional(),
  acceptedBy: z.uuid().optional(),
  revokedAt: Instant.optional(),
});
export type Invite = z.infer<typeof Invite>;

/**
 * `GET /api/spaces/:id/invites` (owner): `status` a comma list of `InviteStatus` (absent: every status;
 * an unknown or empty value 400), paginated like every list.
 */
export const InvitesQuery = ListQuery.extend({
  status: z
    .string()
    .transform((v) => v.split(','))
    .pipe(z.array(InviteStatus).min(1))
    .optional(),
});
export type InvitesQuery = z.infer<typeof InvitesQuery>;

/** `GET /api/spaces/:id/invites`: all invites, newest first (`createdAt` desc, id desc). */
export const InvitesPage = page(Invite);
export type InvitesPage = z.infer<typeof InvitesPage>;

/**
 * Path `:token` of `GET /api/invites/:token` and the raw `POST /api/invites/accept` body: any string;
 * one that is not an `InviteToken` (any length) answers 404 `invite_not_found` like an unknown one
 * (para-model i.10). A path segment longer than the API's `maxParamLength` (1000) matches no route.
 */
export const InviteTokenParams = z.object({ token: z.string() });
export type InviteTokenParams = z.infer<typeof InviteTokenParams>;

/**
 * `GET /api/invites/:token` (SP-11 c2): only after every invite and user check passed.
 * `inviterName` is null if the inviter's account is gone.
 */
export const InviteInfo = z.strictObject({
  spaceId: z.uuid(),
  spaceName: z.string(),
  inviterName: z.string().nullable(),
  role: InviteRole,
  expiresAt: Instant,
});
export type InviteInfo = z.infer<typeof InviteInfo>;

/**
 * 403 of the invite routes when the invite is for another email (SP-12 c5): only the masked invite
 * email (first character of the local part, `***`, `@` and the domain, e.g. `s***@gmail.com`).
 */
export const InviteEmailMismatchResponse = z.strictObject({
  error: z.literal('invite_email_mismatch'),
  maskedEmail: z.string(),
});
export type InviteEmailMismatchResponse = z.infer<typeof InviteEmailMismatchResponse>;

/** 409 of the invite routes when I am already a member (SP-12 c7): the space to open. */
export const AlreadyMemberResponse = z.strictObject({
  error: z.literal('already_member'),
  spaceId: z.uuid(),
  spaceName: z.string(),
});
export type AlreadyMemberResponse = z.infer<typeof AlreadyMemberResponse>;

/** An invite token: 32 random bytes, base64url without padding (43 characters). */
export const InviteToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** `POST /api/invites/accept` body; the answer is the joined space's `SpaceSummary`. */
export const AcceptInviteBody = z.object({ token: InviteToken });
export type AcceptInviteBody = z.infer<typeof AcceptInviteBody>;

/**
 * A space in the trash that I own (Deleted spaces, TR-04): `purgeAt` (= `deletedAt` + 30 days) is when
 * the daily purge removes it; `POST /api/spaces/:id/delete-forever` removes it at once.
 */
export const TrashedSpace = z.object({
  id: z.uuid(),
  name: z.string(),
  deletedAt: z.iso.datetime({ offset: true }),
  deletedBy: z.uuid().nullable(),
  purgeAt: z.iso.datetime({ offset: true }),
});
export type TrashedSpace = z.infer<typeof TrashedSpace>;
/** The name para-model.md uses for an entry of Deleted spaces. */
export const DeletedSpace = TrashedSpace;
export type DeletedSpace = TrashedSpace;

/** `GET /api/spaces/trash`: trashed spaces I own, newest `deletedAt` first. */
export const TrashedSpacesResponse = z.object({ spaces: z.array(TrashedSpace) });
export type TrashedSpacesResponse = z.infer<typeof TrashedSpacesResponse>;
