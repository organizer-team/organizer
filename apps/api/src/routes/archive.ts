import type { DB } from '@organizer/db';
import { ArchiveQuery, ArchiveResponse } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest } from '../errors.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { isoRequired, requireLiveSpace, toRegistryEntity } from '../content/registry.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });
const ArchiveCursor = z.tuple([z.string(), z.uuid()]);

export function registerArchiveRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/spaces/:spaceId/archive', async (request) => {
    const params = SpaceIdParams.safeParse(request.params);
    if (!params.success) throw invalidRequest();
    const parsedQuery = ArchiveQuery.safeParse(request.query);
    if (!parsedQuery.success) throw invalidRequest();

    const { spaceId } = params.data;
    const query = parsedQuery.data;
    const cursor = query.cursor ? decodeCursor(query.cursor, ArchiveCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      let q = trx
        .selectFrom('registry')
        .selectAll()
        .where('space_id', '=', spaceId)
        .where('deleted_at', 'is', null)
        .where('archived_at', 'is not', null);

      if (query.paraRole) q = q.where('para_role', '=', query.paraRole);

      if (cursor) {
        const [archivedAt, id] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('archived_at', '<', new Date(archivedAt)),
            eb.and([eb('archived_at', '=', new Date(archivedAt)), eb('id', '<', id)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('archived_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return ArchiveResponse.parse(
        toPage(rows, query.limit, toRegistryEntity, (r) => [isoRequired(r.archived_at!), r.id]),
      );
    });
  });
}
