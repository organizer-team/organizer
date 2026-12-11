import type { DB } from '@organizer/db';
import type { Kysely } from 'kysely';
import { withUserTx } from '../db/with-user-tx.js';
import type { LiveSpace } from './registry.js';

/** The live spaces the user is a member of, with the role (the same set as `GET /api/spaces`), under RLS. */
export async function loadLiveSpaces(db: Kysely<DB>, userId: string): Promise<LiveSpace[]> {
  return withUserTx(db, userId, (trx) =>
    trx
      .selectFrom('areas')
      .innerJoin('space_members', (j) =>
        j.onRef('space_members.space_id', '=', 'areas.id').on('space_members.user_id', '=', userId),
      )
      .select(['areas.id as id', 'space_members.role as role'])
      .where('areas.parent_id', 'is', null)
      .where('areas.deleted_at', 'is', null)
      .execute(),
  );
}
