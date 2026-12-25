import type { DB } from '@organizer/db';
import { AgendaQuery, AgendaResponse, SpaceParams } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { loadAgenda } from '../content/agenda.js';
import { localDay } from '../content/agenda-days.js';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { currentUser } from './me.js';

/**
 * The Agenda (NV-13, NV-14; decisions 43, 50): `GET /api/spaces/:id/agenda?tz&types&assignees&links
 * &notLinked&showDone&showPast&showTomorrow` → `{ now, overdue, overdueTotal, today, tomorrow,
 * truncated }`. Every day boundary is local midnight in `tz` at `now()` (default `Date.now`; tests
 * inject a fixed clock through `buildApp({ now })`). 400 bad query (missing or unknown zone, bad filter), 404 not a member. Helpers in
 * `content/agenda.ts`.
 */
export function registerAgendaRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
  app.get('/api/spaces/:id/agenda', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(AgendaQuery, request.query);
    const out = await withUserTx(db, me.id, (trx) =>
      loadAgenda(
        trx,
        id,
        me.id,
        q,
        (obj, msg) => request.log.warn(obj, msg),
        localDay(q.tz, now()),
      ),
    );
    return AgendaResponse.parse(out);
  });
}
