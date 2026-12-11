import type { DB } from '@organizer/db';
import { MeResponse, SpacesResponse } from '@organizer/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { withUserTx } from '../db/with-user-tx.js';
import type { CurrentUser } from '../plugins/auth.js';

function currentUser(request: FastifyRequest): CurrentUser {
  // The auth hook guarantees a user on non-public routes.
  if (!request.user) throw new Error('auth hook did not set request.user');
  return request.user;
}

/** `GET /api/me` and `GET /api/spaces`; all reads go through `withUserTx`, so RLS applies. */
export function registerMeRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/me', async (request) => {
    const me = currentUser(request);
    const row = await withUserTx(db, me.id, async (trx) => {
      const user = await trx
        .selectFrom('users')
        .select(['id', 'display_name as name', 'email'])
        .where('id', '=', me.id)
        .executeTakeFirst();
      // My personal space is the one I created: membership alone is not unique (another
      // owner may add me as owner of theirs). Oldest first if there were ever two.
      const space = await trx
        .selectFrom('areas')
        .select('id')
        .where('created_by', '=', me.id)
        .where('is_personal', '=', true)
        .where('parent_id', 'is', null)
        .orderBy('created_at')
        .orderBy('id')
        .limit(1)
        .executeTakeFirst();
      return user && space ? { ...user, personalSpaceId: space.id } : undefined;
    });
    // Every user has a personal space (trigger on insert); a miss is a server fault.
    if (!row) throw new Error('current user or personal space not found');
    return MeResponse.parse(row);
  });

  app.get('/api/spaces', async (request) => {
    const me = currentUser(request);
    // Only my own personal space counts as personal. `is not distinct from` keeps it
    // boolean when created_by is null (creator deleted: on delete set null).
    const isMine = sql<boolean>`areas.is_personal and areas.created_by is not distinct from ${me.id}`;
    const rows = await withUserTx(db, me.id, (trx) =>
      trx
        .selectFrom('areas')
        .innerJoin('space_members', (j) =>
          j
            .onRef('space_members.space_id', '=', 'areas.id')
            .on('space_members.user_id', '=', me.id),
        )
        .select([
          'areas.id as id',
          'areas.title as name',
          'space_members.role as role',
          isMine.as('isPersonal'),
        ])
        .where('areas.parent_id', 'is', null)
        .where('areas.deleted_at', 'is', null)
        .orderBy(isMine, 'desc')
        .orderBy('areas.title')
        .orderBy('areas.id')
        .execute(),
    );
    return SpacesResponse.parse({ spaces: rows });
  });
}
