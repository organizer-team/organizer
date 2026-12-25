import type { DB } from '@organizer/db';
import {
  CompleteTaskBody,
  CompleteTaskResult,
  CompletionParams,
  EntityParams,
  ListQuery,
  Task,
  TaskCompletionsPage,
  UndoCompletionBody,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import {
  completeTask,
  listCompletions,
  toCompletion,
  undoCompletion,
} from '../content/routines.js';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { toTask } from './content.js';
import { currentUser } from './me.js';

/**
 * Routines (para-model e.3, e.4, i.5; TK-09 to TK-11): complete a task, its completion log, undo a
 * completion. Helpers in `content/routines.ts`; access through RLS and the security definer
 * `complete_task` / `undo_task_completion`. Live: both change the task through the normal triggers, so
 * members get `task.updated`.
 */
/** `now`: the server's clock for the `completedOn` check (default `Date.now`). */
export function registerRoutineRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
  app.post('/api/tasks/:id/complete', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(CompleteTaskBody, request.body);
    const { row, completion } = await withUserTx(db, me.id, (trx) =>
      completeTask(trx, id, body, toTask, now()),
    );
    return CompleteTaskResult.parse({
      task: toTask(row),
      completion: completion === null ? null : toCompletion(completion),
    });
  });

  app.get('/api/tasks/:id/completions', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const q = parse(ListQuery, request.query);
    return TaskCompletionsPage.parse(
      await withUserTx(db, me.id, (trx) => listCompletions(trx, id, q)),
    );
  });

  app.post('/api/tasks/:id/completions/:cid/undo', async (request) => {
    const me = currentUser(request);
    const { id, cid } = parse(CompletionParams, request.params);
    const { baseVersion } = parse(UndoCompletionBody, request.body);
    const row = await withUserTx(db, me.id, (trx) =>
      undoCompletion(trx, id, cid, baseVersion, toTask),
    );
    return Task.parse(toTask(row));
  });
}
