import type { DB } from '@organizer/db';
import { CalendarQuery, CalendarResponse, SpaceParams } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { checkCalendarRange, loadCalendar } from '../content/calendar.js';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { toTask } from './content.js';
import { currentUser } from './me.js';

/**
 * The calendar (para-model i.5, f.5; EV-07): `GET /api/spaces/:id/calendar?from&to&tz&types` →
 * `{ events: [Occurrence], tasks: [Task], projects: [ProjectDeadline] }` (a type left out of `types`:
 * an empty array). 400 bad query (unknown zone, `to <= from`), 422 `range_too_large` (more than 366
 * days, or the expansion limits), 404 not a member. Helpers in `content/calendar.ts`.
 */
export function registerCalendarRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/spaces/:id/calendar', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(CalendarQuery, request.query);
    checkCalendarRange(q);
    const out = await withUserTx(db, me.id, (trx) =>
      loadCalendar(trx, id, q, (obj, msg) => request.log.warn(obj, msg)),
    );
    return CalendarResponse.parse({ ...out, tasks: out.tasks.map(toTask) });
  });
}
