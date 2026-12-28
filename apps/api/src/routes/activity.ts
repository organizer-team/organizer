import type { DB } from '@organizer/db';
import { ActivityPage, ActivityQuery } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { loadActivity } from '../content/activity.js';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { currentUser } from './me.js';

/**
 * The Activity feed (ADR-028): `GET /api/activity?spaceId&allSpaces&who&types&from&to&tz&limit&cursor`
 * → `{ items: [ActivityEntry], nextCursor }`, newest first. `spaceId`: that space (404 if I am not a
 * member); `allSpaces=true`: every live space I am a member of. Helpers in `content/activity.ts`.
 */
export function registerActivityRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/activity', async (request) => {
    const me = currentUser(request);
    const q = parse(ActivityQuery, request.query);
    return ActivityPage.parse(await withUserTx(db, me.id, (trx) => loadActivity(trx, me.id, q)));
  });
}
