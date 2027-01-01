import { z } from 'zod';
import { BaseVersion, ListQuery, page } from './content.js';

/** A member's role in a space, weakest to strongest: viewer, editor, owner. */
export const SpaceRole = z.enum(['owner', 'editor', 'viewer']);
export type SpaceRole = z.infer<typeof SpaceRole>;

/** The theme preference (ST-03): `system` follows the OS. */
export const Theme = z.enum(['system', 'light', 'dark']);
export type Theme = z.infer<typeof Theme>;

/** The first day of the week (ST-04). */
export const WeekStart = z.enum(['monday', 'sunday', 'saturday']);
export type WeekStart = z.infer<typeof WeekStart>;

/** The visual style preference: `calm` (default) or `vivid`. */
export const Style = z.enum(['calm', 'vivid']);
export type Style = z.infer<typeof Style>;

/** The date format preference: `dmy` (default, e.g. 18 Dec), `mdy` (Dec 18), or `iso` (2026-12-18). */
export const DateFormat = z.enum(['dmy', 'mdy', 'iso']);
export type DateFormat = z.infer<typeof DateFormat>;

/** The time format preference: `24h` (default, 14:05) or `12h` (2:05 PM). */
export const TimeFormat = z.enum(['24h', '12h']);
export type TimeFormat = z.infer<typeof TimeFormat>;

/** The preferences of `GET /api/me` (stored per account in `users.settings`), defaults filled in. */
export const Preferences = z.object({
  theme: Theme,
  weekStart: WeekStart,
  style: Style,
  dateFormat: DateFormat.default('dmy'),
  timeFormat: TimeFormat.default('24h'),
});
export type Preferences = z.infer<typeof Preferences>;

/**
 * The stored `users.settings`, read leniently: a missing or unknown value gives the default
 * (`system`, `monday`, `calm`, `dmy`, `24h`), so an old or partial object never breaks `GET /api/me`.
 */
export const StoredPreferences = z.object({
  theme: Theme.catch('system').default('system'),
  weekStart: WeekStart.catch('monday').default('monday'),
  style: Style.catch('calm').default('calm'),
  dateFormat: DateFormat.catch('dmy').default('dmy'),
  timeFormat: TimeFormat.catch('24h').default('24h'),
});

/** A display name set in Organizer (ST-02): trimmed, 1–100 code points. */
export const DisplayName = z
  .string()
  .trim()
  .refine((v) => {
    const n = [...v].length;
    return n >= 1 && n <= 100;
  }, 'display name must be 1-100 characters');

/** `GET /api/me` and `PATCH /api/me`: the signed-in user and their personal space. */
export const MeResponse = z.object({
  id: z.uuid(),
  /** The shown name (same as `displayName`; kept for older clients). */
  name: z.string().min(1).max(100),
  /** The shown name: the name set in Organizer, else the name from the sign-in provider. */
  displayName: z.string().min(1).max(100),
  /** The name set in Organizer, or null when none is set (then the provider's name is shown). */
  customName: z.string().min(1).max(100).nullable(),
  email: z.string().min(1),
  /** The token's `email_verified` claim at the last sign-in (missing = false); invites need it. */
  emailVerified: z.boolean(),
  avatarUrl: z.string().nullable(),
  preferences: Preferences,
  personalSpaceId: z.uuid(),
});
export type MeResponse = z.infer<typeof MeResponse>;

/**
 * `PATCH /api/me` body (last write wins, no `baseVersion`): `displayName` null clears the name set in
 * Organizer; `preferences` is merged into the stored ones (only the given keys change).
 */
export const PatchMeBody = z.strictObject({
  displayName: DisplayName.nullable().optional(),
  preferences: z
    .strictObject({
      theme: Theme.optional(),
      weekStart: WeekStart.optional(),
      style: Style.optional(),
      dateFormat: DateFormat.optional(),
      timeFormat: TimeFormat.optional(),
    })
    .optional(),
});
export type PatchMeBody = z.infer<typeof PatchMeBody>;

/** A space that blocks account deletion: a live shared space where I am the only owner. */
export const BlockingSpace = z.object({ id: z.uuid(), name: z.string() });
export type BlockingSpace = z.infer<typeof BlockingSpace>;

/** `GET /api/me/deletion-check`: empty `blockedBy` means the account can be deleted. */
export const DeletionCheckResponse = z.object({ blockedBy: z.array(BlockingSpace) });
export type DeletionCheckResponse = z.infer<typeof DeletionCheckResponse>;

/** `DELETE /api/me` body: my email, compared case-insensitively (400 `email_mismatch` if it differs). */
export const DeleteMeBody = z.strictObject({ confirmEmail: z.string().min(1).max(320) });
export type DeleteMeBody = z.infer<typeof DeleteMeBody>;

/** 409 of `DELETE /api/me`: still the only owner of these live shared spaces (ST-06 c2). */
export const SoleOwnerResponse = z.strictObject({
  error: z.literal('sole_owner'),
  spaces: z.array(BlockingSpace).min(1),
});
export type SoleOwnerResponse = z.infer<typeof SoleOwnerResponse>;

/** 400 of `DELETE /api/me`: `confirmEmail` is not my email (case-insensitive, not trimmed). */
export const EmailMismatchResponse = z.strictObject({ error: z.literal('email_mismatch') });
export type EmailMismatchResponse = z.infer<typeof EmailMismatchResponse>;

/** 403: the token has no email claim (ON-02 c2). */
export const MissingEmailResponse = z.strictObject({ error: z.literal('missing_email') });
export type MissingEmailResponse = z.infer<typeof MissingEmailResponse>;

/** 403: the token's `sub` belongs to a deleted account (ON-02 c6). */
export const AccountDeletedResponse = z.strictObject({ error: z.literal('account_deleted') });
export type AccountDeletedResponse = z.infer<typeof AccountDeletedResponse>;

/** A client version `x.y.z` (digits, no leading zeros). */
export const ClientVersion = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/, {
    error: 'must be a version x.y.z',
  });

/** `GET /api/client-config` (public; CE-07): the minimum supported and latest mobile versions. */
export const ClientConfigResponse = z.object({
  minVersion: z.object({ ios: ClientVersion, android: ClientVersion }),
  latestVersion: z.object({ ios: ClientVersion, android: ClientVersion }),
});
export type ClientConfigResponse = z.infer<typeof ClientConfigResponse>;

/**
 * `POST /api/client-errors` (public; a token, if valid, records the user): one client error report.
 * Only these fields; never document content. Extra keys are rejected.
 */
export const ClientErrorReport = z.strictObject({
  route: z.string().max(500),
  message: z.string().max(2000),
  stack: z.string().max(8192).optional(),
  version: z.string().max(64),
  userAgent: z.string().max(500),
});
export type ClientErrorReport = z.infer<typeof ClientErrorReport>;

/**
 * Replaces invite tokens in free text (a route, an error message or stack): `/invite/<token>` and
 * `/api/invites/<token>` (not `/api/invites/accept`) become `…/[redacted]`. The token ends at `/`,
 * `?`, `#`, whitespace or a quote.
 */
export function redactInviteTokens(text: string): string {
  return text.replace(
    /(\/api\/invites\/|\/invite\/)(?!accept(?=[/?#\s"'`)]|$))[^/?#\s"'`)]+/g,
    '$1[redacted]',
  );
}

/** Health bodies of the API and collab: status plus the build's version (git SHA, `dev` locally). */
export const HealthResponse = z.object({
  status: z.enum(['ok', 'unavailable']),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

/** One space (top-level area) the user is a member of. */
export const SpaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  role: SpaceRole,
  isPersonal: z.boolean(),
  /** The space's version: `PATCH /api/spaces/:id` sends it as `baseVersion` (E2). */
  version: z.number().int().min(1),
});
export type SpaceSummary = z.infer<typeof SpaceSummary>;

/** One entry of `GET /api/spaces`: the SpaceSummary plus the number of current members. */
export const SpaceListEntry = SpaceSummary.extend({ memberCount: z.number().int().min(1) });
export type SpaceListEntry = z.infer<typeof SpaceListEntry>;

/** `GET /api/spaces`: personal space first, then by name. */
export const SpacesResponse = z.object({ spaces: z.array(SpaceListEntry) });
export type SpacesResponse = z.infer<typeof SpacesResponse>;

/** A space name: trimmed, 1–200 characters. */
const SpaceName = z.string().trim().min(1).max(200);

/** `POST /api/spaces` body. */
export const SpaceNameBody = z.object({ name: SpaceName });
export type SpaceNameBody = z.infer<typeof SpaceNameBody>;

/**
 * `PATCH /api/spaces/:id` body (E2): the new name and the version it was based on. A name changed
 * since `baseVersion` is 409 `conflict` (`current`: the SpaceSummary); above the current version 422.
 */
export const SpacePatchBody = z.object({ name: SpaceName, baseVersion: BaseVersion });
export type SpacePatchBody = z.infer<typeof SpacePatchBody>;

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
  /** The token's picture (an https URL), null if none. */
  avatarUrl: z.string().nullable(),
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
  /** The shown name; "Deleted user" for a deleted account. */
  name: z.string(),
  /** Null for a deleted account (a tombstone keeps no email). */
  email: z.string().nullable(),
  /** The token's picture; null if none or for a deleted account. */
  avatarUrl: z.string().nullable(),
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
 * `revokedAt` only when revoked; `createdBy` null if the inviter's account is gone; `email` null only
 * for a used invite whose acceptor deleted the account (no address of a deleted person is kept).
 */
export const Invite = z.strictObject({
  id: z.uuid(),
  email: z.string().nullable(),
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
 * `inviterName` and `inviterAvatarUrl` are null if the inviter's account is gone.
 */
export const InviteInfo = z.strictObject({
  spaceId: z.uuid(),
  spaceName: z.string(),
  inviterName: z.string().nullable(),
  inviterAvatarUrl: z.string().nullable(),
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
