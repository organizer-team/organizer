import type { DB } from '@organizer/db';
import { EmptyTrashResponse, TrashQuery, TrashResponse } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest } from '../errors.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { isoRequired, requireLiveSpace, toRegistryEntity } from '../content/registry.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });
const IdParams = z.object({ id: z.uuid() });
const DeleteSpaceForeverBody = z.strictObject({ confirmName: z.string().min(1).max(300) });
const TrashCursor = z.tuple([z.string(), z.uuid()]);

export function registerTrashRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  // GET /api/spaces/:spaceId/trash
  app.get('/api/spaces/:spaceId/trash', async (request) => {
    const params = SpaceIdParams.safeParse(request.params);
    if (!params.success) throw invalidRequest();
    const parsedQuery = TrashQuery.safeParse(request.query);
    if (!parsedQuery.success) throw invalidRequest();

    const { spaceId } = params.data;
    const query = parsedQuery.data;
    const cursor = query.cursor ? decodeCursor(query.cursor, TrashCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      let q = trx
        .selectFrom('registry')
        .selectAll()
        .where('space_id', '=', spaceId)
        .where('deleted_at', 'is not', null);

      if (query.paraRole) q = q.where('para_role', '=', query.paraRole);

      if (cursor) {
        const [deletedAt, id] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('deleted_at', '<', new Date(deletedAt)),
            eb.and([eb('deleted_at', '=', new Date(deletedAt)), eb('id', '<', id)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('deleted_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return TrashResponse.parse(
        toPage(rows, query.limit, toRegistryEntity, (r) => [isoRequired(r.deleted_at!), r.id]),
      );
    });
  });

  // POST /api/spaces/:spaceId/trash/empty
  app.post('/api/spaces/:spaceId/trash/empty', async (request) => {
    const params = SpaceIdParams.safeParse(request.params);
    if (!params.success) throw invalidRequest();
    const { spaceId } = params.data;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      const res = await sql<{ count: number }>`
        select empty_trash(${spaceId}::uuid) as count
      `.execute(trx);
      return EmptyTrashResponse.parse({ deletedCount: res.rows[0]?.count ?? 0 });
    });
  });

  // POST /api/spaces/:id/delete-forever
  app.post('/api/spaces/:id/delete-forever', async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) throw invalidRequest();
    const body = DeleteSpaceForeverBody.safeParse(request.body);
    if (!body.success) throw invalidRequest();

    await withUserTx(db, request.user!.id, async (trx) => {
      await sql`
        select delete_space_forever(${params.data.id}::uuid, ${body.data.confirmName}::text)
      `.execute(trx);
    });
    return reply.code(204).send();
  });
}
