import type { DB } from '@organizer/db';
import { ResolveBody, ResolveResult, SearchPage, SearchQuery } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { resolveItems, search } from '../content/search.js';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { currentUser } from './me.js';

/**
 * Global search and batch resolve (para-model i.6, i.7): every space the user is a member of, any
 * role (RLS decides).
 */
export function registerSearchRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  // `GET /api/search?q=&spaceId=&limit=&cursor=`: literal case-insensitive substring of titles (seven
  // kinds) and the text of documents and inbox entries; trash excluded, archive included with `archived: true`.
  app.get('/api/search', async (request) => {
    const me = currentUser(request);
    const q = parse(SearchQuery, request.query);
    return SearchPage.parse(await withUserTx(db, me.id, (trx) => search(trx, q)));
  });

  // `POST /api/items/resolve { ids }`: status (and for members the type, title, space) per id.
  app.post('/api/items/resolve', async (request) => {
    const me = currentUser(request);
    const { ids } = parse(ResolveBody, request.body);
    const items = await withUserTx(db, me.id, (trx) => resolveItems(trx, ids));
    return ResolveResult.parse({ items });
  });
}
