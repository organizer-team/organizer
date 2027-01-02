import type { DB, EntityLinks } from '@organizer/db';
import {
  BatchLinksBody,
  BatchLinksResponse,
  CreateLinkBody,
  EntityLink,
  EntityLinksResponse,
  PatchLinkBody,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely, Selectable } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { crossSpace, invalidPosition, invalidRequest, notFound } from '../errors.js';
import { isValidPosition, positionAfter } from '../content/position.js';
import { isoRequired } from '../content/registry.js';

const IdParams = z.object({ id: z.uuid() });

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) throw invalidRequest();
  return res.data;
}

function toEntityLink(r: Selectable<EntityLinks>): EntityLink {
  return EntityLink.parse({
    id: r.id,
    spaceId: r.space_id,
    sourceId: r.source_id,
    targetId: r.target_id,
    position: r.position,
    createdBy: r.created_by,
    createdAt: isoRequired(r.created_at),
  });
}

export function registerLinkRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  // GET /api/entities/:id/links
  app.get('/api/entities/:id/links', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    return withUserTx(db, request.user!.id, async (trx) => {
      const entity = await trx
        .selectFrom('registry')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!entity) throw notFound();

      const rows = await trx
        .selectFrom('entity_links')
        .selectAll()
        .where((eb) => eb.or([eb('source_id', '=', id), eb('target_id', '=', id)]))
        .orderBy('position', 'asc')
        .orderBy('id', 'asc')
        .execute();

      return EntityLinksResponse.parse({ links: rows.map(toEntityLink) });
    });
  });

  // POST /api/links
  app.post('/api/links', async (request, reply) => {
    const body = parseOrThrow(CreateLinkBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    const link = await withUserTx(db, request.user!.id, async (trx) => {
      const ends = await trx
        .selectFrom('registry')
        .select(['id', 'space_id'])
        .where('id', 'in', [body.sourceId, body.targetId])
        .where('deleted_at', 'is', null)
        .execute();
      if (ends.length < 2) throw notFound();
      const spaceId = ends[0]!.space_id;
      if (ends[1]!.space_id !== spaceId) throw crossSpace();

      let position = body.position;
      if (position === undefined) {
        const last = await trx
          .selectFrom('entity_links')
          .select('position')
          .where('source_id', '=', body.sourceId)
          .orderBy('position', 'desc')
          .limit(1)
          .executeTakeFirst();
        position = positionAfter(last?.position ?? null);
      }

      const row = await trx
        .insertInto('entity_links')
        .values({
          space_id: spaceId,
          source_id: body.sourceId,
          target_id: body.targetId,
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toEntityLink(row);
    });

    return reply.code(201).send(link);
  });

  // POST /api/links/batch
  app.post('/api/links/batch', async (request, reply) => {
    const body = parseOrThrow(BatchLinksBody, request.body);
    for (const l of body.links) {
      if (l.position !== undefined && !isValidPosition(l.position)) {
        throw invalidPosition();
      }
    }

    const links = await withUserTx(db, request.user!.id, async (trx) => {
      const ids = [...new Set(body.links.flatMap((l) => [l.sourceId, l.targetId]))];
      const entities = await trx
        .selectFrom('registry')
        .select(['id', 'space_id'])
        .where('id', 'in', ids)
        .where('deleted_at', 'is', null)
        .execute();
      const spaceById = new Map(entities.map((e) => [e.id, e.space_id]));

      const created: EntityLink[] = [];
      let lastPos: string | null = null;
      for (const l of body.links) {
        const sSpace = spaceById.get(l.sourceId);
        const tSpace = spaceById.get(l.targetId);
        if (!sSpace || !tSpace) throw notFound();
        if (sSpace !== tSpace) throw crossSpace();
        const pos: string = l.position ?? positionAfter(lastPos);
        lastPos = pos;

        const row = await trx
          .insertInto('entity_links')
          .values({
            space_id: sSpace,
            source_id: l.sourceId,
            target_id: l.targetId,
            position: pos,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        created.push(toEntityLink(row));
      }
      return created;
    });

    return reply.code(201).send(BatchLinksResponse.parse({ links }));
  });

  // PATCH /api/links/:id
  app.patch('/api/links/:id', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const body = parseOrThrow(PatchLinkBody, request.body);
    if (!isValidPosition(body.position)) throw invalidPosition();

    return withUserTx(db, request.user!.id, async (trx) => {
      const updated = await trx
        .updateTable('entity_links')
        .set({ position: body.position })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!updated) throw notFound();
      return toEntityLink(updated);
    });
  });

  // DELETE /api/links/:id
  app.delete('/api/links/:id', async (request, reply) => {
    const { id } = parseOrThrow(IdParams, request.params);
    await withUserTx(db, request.user!.id, async (trx) => {
      const deleted = await trx
        .deleteFrom('entity_links')
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) throw notFound();
    });
    return reply.code(204).send();
  });
}
