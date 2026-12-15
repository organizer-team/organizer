import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DB } from '@organizer/db';
import {
  AcceptInviteBody,
  CreateInviteBody,
  CreateInviteResponse,
  FormerMembersResponse,
  InviteParams,
  InvitesResponse,
  Member,
  MemberParams,
  MemberRoleBody,
  MembersQuery,
  MembersResponse,
  SpaceNameBody,
  SpaceParams,
  SpaceSummary,
  TrashedSpacesResponse,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { Config } from '../config.js';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest, notFound, forbidden } from '../errors.js';
import { currentUser } from './me.js';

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
 * Spaces, members and invites. Permissions are decided by the database (RLS, functions,
 * triggers); the handlers only turn results and errors into status codes.
 */
export function registerSpaceRoutes(app: FastifyInstance, db: Kysely<DB>, config: Config): void {
  app.post('/api/spaces', async (request, reply) => {
    const me = currentUser(request);
    const { name } = parse(SpaceNameBody, request.body);
    // The id is chosen here so the new space can be read back (spaces_select creation branch).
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

  app.patch('/api/spaces/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const { name } = parse(SpaceNameBody, request.body);
    const row = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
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
            'users.display_name as name',
            'users.email as email',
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
          'users.display_name as name',
          'users.email as email',
          'space_members.role as role',
        ])
        .where('space_members.space_id', '=', id)
        .orderBy(sql`space_members.role = 'owner'`, 'desc')
        .orderBy('users.display_name')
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
          'users.display_name as name',
          'users.email as email',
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

  app.get('/api/spaces/:id/invites', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const rows = await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      const res = await sql<{
        id: string;
        email: string;
        role: 'editor' | 'viewer';
        expires_at: Date;
        created_at: Date;
      }>`select id, email, role, expires_at, created_at from list_invites(${id})`.execute(trx);
      return res.rows;
    });
    return InvitesResponse.parse({
      invites: rows.map((r) => ({
        id: r.id,
        email: r.email,
        role: r.role,
        expiresAt: iso(r.expires_at),
        createdAt: iso(r.created_at),
      })),
    });
  });

  app.delete('/api/spaces/:id/invites/:inviteId', async (request, reply) => {
    const me = currentUser(request);
    const { id, inviteId } = parse(InviteParams, request.params);
    await withUserTx(db, me.id, async (trx) => {
      await requireSpace(trx, id);
      const { rows } = await sql<{ deleted: boolean }>`
        select revoke_invite(${id}, ${inviteId}) as deleted`.execute(trx);
      if (!rows[0]?.deleted) throw notFound();
    });
    return reply.code(204).send();
  });

  app.post('/api/invites/accept', async (request) => {
    const me = currentUser(request);
    const { token } = parse(AcceptInviteBody, request.body);
    const row = await withUserTx(db, me.id, async (trx) => {
      const { rows } = await sql<{ space: string }>`
        select accept_invite(${hashToken(token)}) as space`.execute(trx);
      return selectSpace(trx, rows[0]!.space, me.id);
    });
    if (!row) throw new Error('joined space not visible');
    return SpaceSummary.parse(row);
  });
}
