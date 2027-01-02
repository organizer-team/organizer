import type { DB } from '@organizer/db';
import { ActivityEntry, ActivityQuery, ActivityResponse } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest } from '../errors.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { isoRequired, requireLiveSpace } from '../content/registry.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });
const ActivityCursor = z.tuple([z.string(), z.string()]);

export function registerActivityRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/spaces/:spaceId/activity', async (request) => {
    const params = SpaceIdParams.safeParse(request.params);
    if (!params.success) throw invalidRequest();
    const parsedQuery = ActivityQuery.safeParse(request.query);
    if (!parsedQuery.success) throw invalidRequest();

    const { spaceId } = params.data;
    const query = parsedQuery.data;
    const cursor = query.cursor ? decodeCursor(query.cursor, ActivityCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      let q = trx
        .selectFrom('revisions as rev')
        .leftJoin('registry as r', (join) =>
          join.onRef('r.id', '=', 'rev.entity_id').on('rev.entity_type', '=', 'registry'),
        )
        .select([
          'rev.id',
          'rev.space_id',
          'rev.entity_type',
          'rev.entity_id',
          'rev.version',
          'rev.op',
          'rev.source',
          'rev.changed_fields',
          'rev.created_by',
          'rev.created_at',
          'rev.restored_from',
          'rev.undid_version',
          'r.title',
          'r.para_role',
        ])
        .where('rev.space_id', '=', spaceId);

      if (query.entityType) q = q.where('rev.entity_type', '=', query.entityType);
      if (query.entityId) q = q.where('rev.entity_id', '=', query.entityId);
      if (query.actorId) q = q.where('rev.created_by', '=', query.actorId);
      if (query.op) q = q.where('rev.op', '=', query.op);

      if (cursor) {
        const [createdAt, id] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('rev.created_at', '<', new Date(createdAt)),
            eb.and([eb('rev.created_at', '=', new Date(createdAt)), eb('rev.id', '<', id)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('rev.created_at', 'desc')
        .orderBy('rev.id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return ActivityResponse.parse(
        toPage(
          rows,
          query.limit,
          (r) =>
            ActivityEntry.parse({
              id: String(r.id),
              spaceId: r.space_id,
              entityType: r.entity_type,
              entityId: r.entity_id,
              version: r.version,
              op: r.op,
              source: r.source,
              changedFields: r.changed_fields ?? [],
              actorId: r.created_by,
              createdAt: isoRequired(r.created_at),
              restoredFrom: r.restored_from,
              undidVersion: r.undid_version,
              title: r.title ?? null,
              paraRole: r.para_role ?? null,
            }),
          (r) => [isoRequired(r.created_at), String(r.id)],
        ),
      );
    });
  });
}
