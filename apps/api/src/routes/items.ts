import type { DB } from '@organizer/db';
import { ResolveItemsBody, ResolveItemsResponse, ResolvedItem } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest } from '../errors.js';
import { iso } from '../content/registry.js';

export function registerItemRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.post('/api/items/resolve', async (request) => {
    const parsed = ResolveItemsBody.safeParse(request.body);
    if (!parsed.success) throw invalidRequest();
    const { ids } = parsed.data;

    return withUserTx(db, request.user!.id, async (trx) => {
      const rows = await trx
        .selectFrom('registry')
        .select([
          'id',
          'space_id',
          'parent_id',
          'para_role',
          'title',
          'is_task',
          'calendar_id',
          'has_doc',
          'archived_at',
          'deleted_at',
        ])
        .where('id', 'in', ids)
        .execute();

      return ResolveItemsResponse.parse({
        items: rows.map((r) =>
          ResolvedItem.parse({
            id: r.id,
            spaceId: r.space_id,
            parentId: r.parent_id,
            paraRole: r.para_role,
            title: r.title,
            isTask: r.is_task,
            hasEvent: r.calendar_id !== null,
            hasDoc: Boolean(r.has_doc),
            archivedAt: iso(r.archived_at),
            deletedAt: iso(r.deleted_at),
          }),
        ),
      });
    });
  });
}
