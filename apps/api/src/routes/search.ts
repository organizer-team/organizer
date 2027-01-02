import type { DB } from '@organizer/db';
import { SearchHit, SearchQuery, SearchResponse } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest } from '../errors.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { iso, isoRequired } from '../content/registry.js';

const SearchCursor = z.tuple([z.string(), z.uuid()]);

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function registerSearchRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/search', async (request) => {
    const parsed = SearchQuery.safeParse(request.query);
    if (!parsed.success) throw invalidRequest();
    const query = parsed.data;
    const cursor = query.cursor ? decodeCursor(query.cursor, SearchCursor) : null;
    const pattern = `%${escapeLike(query.q)}%`;

    return withUserTx(db, request.user!.id, async (trx) => {
      let q = trx
        .selectFrom('registry')
        .select([
          'id',
          'space_id',
          'parent_id',
          'para_role',
          'title',
          'content_text',
          'is_task',
          'calendar_id',
          'has_doc',
          'archived_at',
          'updated_at',
        ])
        .where('deleted_at', 'is', null)
        .where((eb) =>
          eb.or([eb('title', 'ilike', pattern), eb('content_text', 'ilike', pattern)]),
        );

      if (!query.includeArchived) {
        q = q.where('archived_at', 'is', null);
      }
      if (query.spaceId) q = q.where('space_id', '=', query.spaceId);
      if (query.paraRole) q = q.where('para_role', '=', query.paraRole);
      if (query.isTask !== undefined) q = q.where('is_task', '=', query.isTask);
      if (query.hasEvent !== undefined) {
        q = query.hasEvent
          ? q.where('calendar_id', 'is not', null)
          : q.where('calendar_id', 'is', null);
      }
      if (query.hasDoc !== undefined) q = q.where('has_doc', '=', query.hasDoc);

      if (cursor) {
        const [updatedAt, id] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('updated_at', '<', new Date(updatedAt)),
            eb.and([eb('updated_at', '=', new Date(updatedAt)), eb('id', '<', id)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('updated_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return SearchResponse.parse(
        toPage(
          rows,
          query.limit,
          (r) =>
            SearchHit.parse({
              id: r.id,
              spaceId: r.space_id,
              parentId: r.parent_id,
              paraRole: r.para_role,
              title: r.title,
              snippet: r.content_text ? r.content_text.slice(0, 200) : null,
              isTask: r.is_task,
              hasEvent: r.calendar_id !== null,
              hasDoc: Boolean(r.has_doc),
              archivedAt: iso(r.archived_at),
              updatedAt: isoRequired(r.updated_at),
            }),
          (r) => [isoRequired(r.updated_at), r.id],
        ),
      );
    });
  });
}
