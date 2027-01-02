import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DB } from '@organizer/db';
import {
  CreateInviteBody,
  CreateInviteResponse,
  FormerMembersResponse,
  Invite,
  InviteInfo,
  InviteParams,
  InvitesPage,
  InvitesQuery,
  InviteToken,
  InviteTokenParams,
  Member,
  MemberParams,
  MemberRoleBody,
  MembersQuery,
  MembersResponse,
  SpaceNameBody,
  SpacePatchBody,
  SpaceParams,
  SpaceSummary,
  TrashedSpacesResponse,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Config } from '../config.js';
import { withUserTx } from '../db/with-user-tx.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { conflictingFields } from '../content/conflict.js';
import { ApiError, editConflict, invalidRequest, notFound, forbidden } from '../errors.js';
import { currentUser } from './me.js';

/** The columns each API field of a space PATCH writes (conflict check). */
const SPACE_FIELD_COLUMNS = { name: ['title'] } as const;

/** Validates a request part; any failure is 400 invalid_request. */
function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest();
  return result.data;
}

/** sha256 of the token's UTF-8 bytes: the only form of the token the database sees. */
export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** A token that is not an `InviteToken` is answered like an unknown one (para-model i.10, step 1). */
function inviteHash(token: string): Buffer {
  if (!InviteToken.safeParse(token).success) throw new ApiError(404, 'invite_not_found');
  return hashToken(token);
}

/** A row of `list_invites` (no token hash), with the created_at text for the cursor. */
interface InviteRow {
  id: string;
  email: string | null;
  role: 'editor' | 'viewer';
  status: Invite['status'];
  created_at: Date;
  created_by: string | null;
  expires_at: Date;
  accepted_at: Date | null;
  accepted_by: string | null;
  revoked_at: Date | null;
  at_text: string;
}

/** Invites cursor: created_at (UTC, microseconds, fixed width) and id of the last entry. */
const InviteCursor = z.tuple([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  z.uuid(),
]);

function toInvite(r: InviteRow): Invite {
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    status: r.status,
    createdAt: iso(r.created_at),
    createdBy: r.created_by,
    expiresAt: iso(r.expires_at),
    ...(r.accepted_at === null ? {} : { acceptedAt: iso(r.accepted_at) }),
    ...(r.accepted_by === null ? {} : { acceptedBy: r.accepted_by }),
    ...(r.revoked_at === null ? {} : { revokedAt: iso(r.revoked_at) }),
  };
}

/**
 * Invites of a space from `list_invites` (owner only: 42501 -> 403 otherwise), filtered by status and
 * an optional id, newest first (created_at desc, id desc), at most `limit` rows after the cursor.
 */
async function selectInvites(
  trx: Transaction<DB>,
  spaceId: string,
  opts: { statuses?: string[]; id?: string; after?: [string, string]; limit: number },
): Promise<InviteRow[]> {
  const { rows } = await sql<InviteRow>`
    select x.id, x.email, x.role, x.status, x.created_at, x.created_by, x.expires_at, x.accepted_at,
           x.accepted_by, x.revoked_at,
           to_char(x.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at_text
      from list_invites(${spaceId}) x
     where true
       ${opts.statuses ? sql`and x.status = any(${opts.statuses}::text[])` : sql``}
       ${opts.id ? sql`and x.id = ${opts.id}::uuid` : sql``}
       ${
         opts.after
           ? sql`and (x.created_at < ${opts.after[0]}::timestamptz
                  or (x.created_at = ${opts.after[0]}::timestamptz and x.id < ${opts.after[1]}::uuid))`
           : sql``
       }
     order by x.created_at desc, x.id desc
     limit ${opts.limit}`.execute(trx);
  return rows;
}

/** The space as I see it under RLS (my role, isPersonal), or undefined if not visible. */
function selectSpace(trx: Transaction<DB>, spaceId: string, userId: string) {
  return trx
    .selectFrom('spaces')
    .innerJoin('space_members', (j) =>
      j.onRef('space_members.space_id', '=', 'spaces.id').on('space_members.user_id', '=', userId),
    )
    .select([
      'spaces.id as id',
      'spaces.title as name',
      'space_members.role as role',
      'spaces.is_personal as isPersonal',
      'spaces.version as version',
    ])
    .where('spaces.id', '=', spaceId)
    .executeTakeFirst();
}

/** M6: a space that is not visible under RLS, or is in the trash, is 404. */
async function requireSpace(trx: Transaction<DB>, spaceId: string): Promise<void> {
  const row = await trx
    .selectFrom('spaces')
    .select('id')
    .where('id', '=', spaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw notFound();
}

/** After 0 affected rows: a visible member means no permission (403), else 404. */
async function memberMissOrForbidden(
  trx: Transaction<DB>,
  spaceId: string,
  userId: string,
): Promise<never> {
  const row = await trx
    .selectFrom('space_members')
    .select('user_id')
    .where('space_id', '=', spaceId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  throw row ? forbidden() : notFound();
}

/**
 * Takes the member's users row and the space before a membership UPDATE or DELETE (`lock_membership`),
 * the lock order of `delete_account`, so a remove, leave or role change racing that member's account
 * deletion waits instead of deadlocking. Called after `requireSpace`; it locks only when `userId` is a
 * member and the caller is that member or an owner (else a no-op, and the UPDATE or DELETE answers).
 */
async function lockMembership(
  trx: Transaction<DB>,
  spaceId: string,
  userId: string,
): Promise<void> {
  await sql`select lock_membership(${spaceId}, ${userId})`.execute(trx);
}

/**
 * Spaces, members and invites. Permissions are decided by the database (RLS, functions,
 * triggers); the handlers only turn results and errors into status codes.
 */
export function registerSpaceRoutes(app: FastifyInstance, db: Kysely<DB>, config: Config): void {
  app.post('/api/spaces', async (request, reply) => {
    const me = currentUser(request);
    const { name } = parse(SpaceNameBody, request.body);
    // The id is chosen here and the space read back in a second statement: INSERT ... RETURNING is
    // refused, the owner membership exists only once the INSERT has ended (spaces_select).
    const spaceId = randomUUID();
    const row = await withUserTx(db, me.id, async (trx) => {
      await trx
        .insertInto('spaces')
        .values({ id: spaceId, title: name, created_by: me.id })
        .execute();
      return selectSpace(trx, spaceId, me.id);
    });
    if (!row) throw new Error('created space not visible');
    return reply.code(201).send(SpaceSummary.parse(row));
  });

  // E2: `baseVersion` and a field-level conflict check, like every other entity's PATCH.
  app.patch('/api/spaces/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const { name, baseVersion } = parse(SpacePatchBody, request.body);
    const row = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      // Locked `for no key update` (E2); the update policy hides the row from a non-owner: 403.
      const locked = await trx
        .selectFrom('spaces')
        .select('version')
        .where('id', '=', id)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (!locked) throw forbidden();
      if (baseVersion > locked.version) throw new ApiError(422, 'invalid_request');
      if (baseVersion < locked.version) {
        const { rows } = await sql<{ changed_fields: string[] }>`
          select changed_fields
            from revisions
           where entity_type = 'space'
             and entity_id = ${id}
             and version > ${baseVersion}
        `.execute(trx);
        const fields = conflictingFields(
          ['name'],
          rows.flatMap((r) => r.changed_fields ?? []),
          SPACE_FIELD_COLUMNS,
        );
        if (fields.length > 0) {
          const current = await selectSpace(trx, id, me.id);
          throw editConflict(SpaceSummary.parse(current), fields);
        }
      }
      const updated = await trx
        .updateTable('spaces')
        .set({ title: name })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (!updated) throw forbidden(); // visible but not updatable under RLS
      return selectSpace(trx, id, me.id);
    });
    if (!row) throw new Error('renamed space not visible');
    return SpaceSummary.parse(row);
  });

  // Soft delete (E1): the space goes to the trash with everything in it (hidden, not marked);
  // only an owner may do it (spaces_update), a personal space never (422 personal_space).
  app.delete('/api/spaces/:id', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      const res = await trx
        .updateTable('spaces')
        .set({ deleted_at: sql<Date>`now()` })
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (res.numUpdatedRows === 0n) throw forbidden();
    });
    return reply.code(204).send();
  });

  // L1: trashed spaces I own, newest first, with purgeAt (deleted_at + 30 days, TR-04). Trashed spaces stay visible under RLS (spaces_select),
  // so a plain query suffices; static, so `/api/spaces/:id` never captures it.
  app.get('/api/spaces/trash', async (request) => {
    const me = currentUser(request);
    const rows = await withUserTx(db, me.id, (trx) =>
      trx
        .selectFrom('spaces')
        .innerJoin('space_members', (j) =>
          j
            .onRef('space_members.space_id', '=', 'spaces.id')
            .on('space_members.user_id', '=', me.id)
            .on('space_members.role', '=', 'owner'),
        )
        .select([
          'spaces.id as id',
          'spaces.title as name',
          'spaces.deleted_at as deletedAt',
          'spaces.deleted_by as deletedBy',
          sql<Date>`spaces.deleted_at + interval '30 days'`.as('purgeAt'),
        ])
        .where('spaces.deleted_at', 'is not', null)
        .orderBy('spaces.deleted_at', 'desc')
        .orderBy('spaces.id', 'desc')
        .execute(),
    );
    return TrashedSpacesResponse.parse({
      spaces: rows.map((r) => ({ ...r, deletedAt: iso(r.deletedAt!), purgeAt: iso(r.purgeAt) })),
    });
  });

  // The one space route that reaches a trashed space: 404 if not visible or not in the trash,
  // 403 for a non-owner.
  app.post('/api/spaces/:id/restore', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const row = await withUserTx(db, me.id, async (trx) => {
      const space = await trx
        .selectFrom('spaces')
        .select('deleted_at')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!space || space.deleted_at === null) throw notFound();
      const res = await trx
        .updateTable('spaces')
        .set({ deleted_at: null })
        .where('id', '=', id)
        .where('deleted_at', 'is not', null)
        .executeTakeFirst();
      if (res.numUpdatedRows === 0n) throw forbidden();
      return selectSpace(trx, id, me.id);
    });
    if (!row) throw new Error('restored space not visible');
    return SpaceSummary.parse(row);
  });

  app.get('/api/spaces/:id/members', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const { former } = parse(MembersQuery, request.query);
    if (former === true) {
      // Former members (para-model i.9): readable by any member (RLS), most recently left first.
      const rows = await withUserTx(db, me.id, async (trx) => {
        await requireSpace(trx, id);
        return trx
          .selectFrom('space_former_members')
          .innerJoin('users', 'users.id', 'space_former_members.user_id')
          .select([
            'space_former_members.user_id as userId',
            'users.shown_name as name',
            'users.email as email',
            'users.avatar_url as avatarUrl',
            'space_former_members.left_at as leftAt',
          ])
          .where('space_former_members.space_id', '=', id)
          .orderBy('space_former_members.left_at', 'desc')
          .orderBy('space_former_members.user_id')
          .execute();
      });
      return FormerMembersResponse.parse({
        members: rows.map((r) => ({ ...r, leftAt: new Date(r.leftAt).toISOString() })),
      });
    }
    const rows = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      return trx
        .selectFrom('space_members')
        .innerJoin('users', 'users.id', 'space_members.user_id')
        .select([
          'space_members.user_id as userId',
          'users.shown_name as name',
          'users.email as email',
          'users.avatar_url as avatarUrl',
          'space_members.role as role',
        ])
        .where('space_members.space_id', '=', id)
        .orderBy(sql`space_members.role = 'owner'`, 'desc')
        .orderBy('users.shown_name')
        .orderBy('space_members.user_id')
        .execute();
    });
    return MembersResponse.parse({ members: rows });
  });

  app.patch('/api/spaces/:id/members/:userId', async (request) => {
    const me = currentUser(request);
    const { id, userId } = parse(MemberParams, request.params);
    const { role } = parse(MemberRoleBody, request.body);
    const row = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      await lockMembership(trx, id, userId);
      const updated = await trx
        .updateTable('space_members')
        .set({ role })
        .where('space_id', '=', id)
        .where('user_id', '=', userId)
        .returning('user_id')
        .executeTakeFirst();
      if (!updated) return memberMissOrForbidden(trx, id, userId);
      return trx
        .selectFrom('space_members')
        .innerJoin('users', 'users.id', 'space_members.user_id')
        .select([
          'space_members.user_id as userId',
          'users.shown_name as name',
          'users.email as email',
          'users.avatar_url as avatarUrl',
          'space_members.role as role',
        ])
        .where('space_members.space_id', '=', id)
        .where('space_members.user_id', '=', userId)
        .executeTakeFirstOrThrow();
    });
    return Member.parse(row);
  });

  app.delete('/api/spaces/:id/members/:userId', async (request, reply) => {
    const me = currentUser(request);
    const { id, userId } = parse(MemberParams, request.params);
    await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      await lockMembership(trx, id, userId);
      const res = await trx
        .deleteFrom('space_members')
        .where('space_id', '=', id)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (res.numDeletedRows === 0n) await memberMissOrForbidden(trx, id, userId);
    });
    return reply.code(204).send();
  });

  app.post('/api/spaces/:id/invites', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const { email, role } = parse(CreateInviteBody, request.body);
    const token = randomBytes(32).toString('base64url');
    const row = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      const { rows } = await sql<{ id: string; expires_at: Date }>`
        select id, expires_at from create_invite(${id}, ${role}::space_role, ${email}::citext, ${hashToken(token)})`.execute(
        trx,
      );
      return rows[0]!;
    });
    return reply.code(201).send(
      CreateInviteResponse.parse({
        id: row.id,
        email,
        role,
        expiresAt: iso(row.expires_at),
        url: `${config.webBaseUrl}/invite/${token}`,
      }),
    );
  });

  // SP-10: every invite with its status (owner only), newest first, paginated; `status` filters.
  app.get('/api/spaces/:id/invites', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(InvitesQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, InviteCursor);
    const rows = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      return selectInvites(trx, id, {
        ...(q.status ? { statuses: q.status } : {}),
        ...(after ? { after } : {}),
        limit: q.limit + 1,
      });
    });
    return InvitesPage.parse(toPage(rows, q.limit, toInvite, (r) => [r.at_text, r.id]));
  });

  // Revoke (owner): the row stays with revoked_at; 200 with the now revoked invite (para-model i.10).
  // A used invite 409 invite_used, an already revoked one 409 invite_revoked (revoke_invite).
  app.delete('/api/spaces/:id/invites/:inviteId', async (request) => {
    const me = currentUser(request);
    const { id, inviteId } = parse(InviteParams, request.params);
    const row = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      const { rows } = await sql<{ revoked: boolean }>`
        select revoke_invite(${id}, ${inviteId}) as revoked`.execute(trx);
      if (!rows[0]?.revoked) throw notFound();
      const [invite] = await selectInvites(trx, id, { id: inviteId, limit: 1 });
      return invite;
    });
    if (!row) throw new Error('revoked invite not visible');
    return Invite.parse(toInvite(row));
  });

  // The invite screen (SP-11, SP-12): inspect_invite checks the invite, then the user, and only then
  // returns the space name, inviter, role and expiry; every refusal is its own code (errors.ts).
  app.get('/api/invites/:token', async (request) => {
    const me = currentUser(request);
    const { token } = parse(InviteTokenParams, request.params);
    const hash = inviteHash(token);
    const row = await withUserTx(db, me.id, async (trx) => {
      const { rows } = await sql<{
        space_id: string;
        space_name: string;
        inviter_name: string | null;
        inviter_avatar_url: string | null;
        role: 'editor' | 'viewer';
        expires_at: Date;
      }>`select space_id, space_name, inviter_name, inviter_avatar_url, role, expires_at from inspect_invite(${hash})`.execute(
        trx,
      );
      return rows[0];
    });
    if (!row) throw new Error('inspected invite returned no row');
    return InviteInfo.parse({
      spaceId: row.space_id,
      spaceName: row.space_name,
      inviterName: row.inviter_name,
      inviterAvatarUrl: row.inviter_avatar_url,
      role: row.role,
      expiresAt: iso(row.expires_at),
    });
  });

  // Accept: the same checks and codes as GET /api/invites/:token, atomically (accept_invite locks the
  // invite row; a concurrent second accept gets 410 invite_used).
  app.post('/api/invites/accept', async (request) => {
    const me = currentUser(request);
    const { token } = parse(InviteTokenParams, request.body);
    const hash = inviteHash(token);
    const row = await withUserTx(db, me.id, async (trx) => {
      const { rows } = await sql<{ space: string }>`
        select accept_invite(${hash}) as space`.execute(trx);
      return selectSpace(trx, rows[0]!.space, me.id);
    });
    if (!row) throw new Error('joined space not visible');
    return SpaceSummary.parse(row);
  });
}
