import type { DB } from '@organizer/db';
import {
  DeleteMeBody,
  DeletionCheckResponse,
  MeResponse,
  PatchMeBody,
  SpacesResponse,
  StoredPreferences,
} from '@organizer/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { ApiError } from '../errors.js';
import type { CurrentUser } from '../plugins/auth.js';

export function currentUser(request: FastifyRequest): CurrentUser {
  // The auth hook guarantees a user on non-public routes.
  if (!request.user) throw new Error('auth hook did not set request.user');
  return request.user;
}

/** The Me response of the caller (`GET` and `PATCH /api/me`), read under RLS. */
async function readMe(trx: Transaction<DB>, userId: string): Promise<MeResponse> {
  const user = await trx
    .selectFrom('users')
    .select([
      'id',
      'shown_name',
      'display_name',
      'email',
      'email_verified',
      'avatar_url',
      'settings',
      'deleted_at',
    ])
    .where('id', '=', userId)
    .executeTakeFirst();
  // My personal space is the one I created (the schema allows no other member in it).
  // The ordering is defensive only (sign-up creates exactly one).
  const space = await trx
    .selectFrom('spaces')
    .select('id')
    .where('created_by', '=', userId)
    .where('is_personal', '=', true)
    .orderBy('created_at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  // A request that raced the deletion of its own account (resolved before the commit): 403.
  if (!user || user.deleted_at !== null) throw new ApiError(403, 'account_deleted');
  // Every user has a personal space (trigger on insert); a miss is a server fault.
  if (!space) throw new Error('current user or personal space not found');
  return MeResponse.parse({
    id: user.id,
    name: user.shown_name,
    displayName: user.shown_name,
    customName: user.display_name,
    email: user.email,
    emailVerified: user.email_verified,
    avatarUrl: user.avatar_url,
    preferences: StoredPreferences.parse(
      typeof user.settings === 'object' && user.settings !== null ? user.settings : {},
    ),
    personalSpaceId: space.id,
  });
}

/**
 * `GET|PATCH|DELETE /api/me`, `GET /api/me/deletion-check` and `GET /api/spaces`; all go through
 * `withUserTx`, so RLS applies (a user reads and writes only their own row: `users_update`, column
 * grants on `display_name` and `settings` only).
 */
export function registerMeRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/me', async (request) => {
    const me = currentUser(request);
    return withUserTx(db, me.id, (trx) => readMe(trx, me.id));
  });

  // Last write wins, no baseVersion (para-model i.8); notifies nothing (other members refetch).
  app.patch('/api/me', async (request) => {
    const me = currentUser(request);
    const body = parse(PatchMeBody, request.body);
    return withUserTx(db, me.id, async (trx) => {
      if (body.displayName !== undefined || body.preferences !== undefined) {
        const patch = Object.fromEntries(
          Object.entries(body.preferences ?? {}).filter(([, v]) => v !== undefined),
        );
        await trx
          .updateTable('users')
          .set({
            ...(body.displayName !== undefined ? { display_name: body.displayName } : {}),
            // merged in the statement, so a concurrent change of another key is kept
            ...(body.preferences !== undefined
              ? { settings: sql`settings || ${JSON.stringify(patch)}::jsonb` }
              : {}),
          })
          .where('id', '=', me.id)
          .execute();
      }
      return readMe(trx, me.id);
    });
  });

  app.get('/api/me/deletion-check', async (request) => {
    const me = currentUser(request);
    const rows = await withUserTx(db, me.id, (trx) =>
      sql<{ id: string; name: string }>`select id, name from account_deletion_blockers()`.execute(
        trx,
      ),
    );
    return DeletionCheckResponse.parse({ blockedBy: rows.rows });
  });

  // ADR-025: the Organizer data goes in one transaction (delete_account); the client then drops its
  // own tokens and starts kc_action=delete_account for the Keycloak user.
  app.delete('/api/me', async (request, reply) => {
    const me = currentUser(request);
    const { confirmEmail } = parse(DeleteMeBody, request.body);
    await withUserTx(db, me.id, async (trx) => {
      // case-insensitive, like the citext column; no trimming
      const { rows } = await sql<{ same: boolean; deleted: boolean }>`
        select email = ${confirmEmail}::citext as same, deleted_at is not null as deleted
          from users where id = ${me.id}`.execute(trx);
      // a request that raced its own deletion (or a missing row): 403 before the email compare
      if (!rows[0] || rows[0].deleted) throw new ApiError(403, 'account_deleted');
      if (rows[0].same !== true) throw new ApiError(400, 'email_mismatch');
      await sql`select delete_account()`.execute(trx);
    });
    return reply.code(204).send();
  });

  app.get('/api/spaces', async (request) => {
    const me = currentUser(request);
    // A personal space has only its creator as member (enforced in the schema), so a
    // personal space I am a member of is my own.
    const isMine = sql<boolean>`spaces.is_personal`;
    const rows = await withUserTx(db, me.id, (trx) =>
      trx
        .selectFrom('spaces')
        .innerJoin('space_members', (j) =>
          j
            .onRef('space_members.space_id', '=', 'spaces.id')
            .on('space_members.user_id', '=', me.id),
        )
        .select([
          'spaces.id as id',
          'spaces.title as name',
          'space_members.role as role',
          isMine.as('isPersonal'),
          'spaces.version as version',
          // under RLS: a member reads every member row of their spaces
          (eb) =>
            eb
              .selectFrom('space_members as m')
              .select(sql<number>`count(*)::int`.as('n'))
              .whereRef('m.space_id', '=', 'spaces.id')
              .as('memberCount'),
        ])
        .where('spaces.deleted_at', 'is', null)
        .orderBy(isMine, 'desc')
        .orderBy('spaces.title')
        .orderBy('spaces.id')
        .execute(),
    );
    return SpacesResponse.parse({ spaces: rows });
  });
}
