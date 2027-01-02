import type { DB } from '@organizer/db';
import type { Kysely } from 'kysely';
import { derivedColumns, seriesOf } from '../content/events.js';

/**
 * Maintenance (docs/deploy/recompute-events.md): recomputes the derived instants of every event
 * (`start_at`, `end_at`, `recurrence_end_at`) from its local fields with the API's own code
 * (`derivedColumns`, `@organizer/rules` `seriesBounds`), e.g. after a fix of that code or a tzdata
 * update. Every row is checked, trashed and archived ones included; only rows whose values differ are
 * updated. That update touches only the derived columns, which make no version, no revision, no
 * notification and keep `updated_at` / `updated_by` (`meta_changed_fields` excludes them, so
 * `bump_version`, `write_revision`, `notify_change` and `archive_guard` let it through).
 *
 * It needs a role that bypasses Row Level Security and may update those columns (a superuser or the
 * table owner), never the API's `organizer_app` login.
 */

export interface Instants {
  startAt: string;
  endAt: string;
  recurrenceEndAt: string | null;
}

export interface RecomputeChange {
  id: string;
  before: Instants;
  after: Instants;
}

export interface RecomputeResult {
  dryRun: boolean;
  /** Rows read. */
  checked: number;
  /** Rows whose stored values differ (updated unless `dryRun`). */
  changed: RecomputeChange[];
  /** Rows whose local fields cannot be computed (left unchanged). */
  failed: { id: string; error: string }[];
}

export interface RecomputeOptions {
  dryRun?: boolean;
  /** Rows per transaction (default 500). */
  batchSize?: number;
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

/**
 * Walks `events` by id in batches; each batch is one transaction that locks its rows
 * (`for no key update`), so a concurrent API edit of a row waits or is seen.
 */
export async function recomputeEvents(
  db: Kysely<DB>,
  opts: RecomputeOptions = {},
): Promise<RecomputeResult> {
  const dryRun = opts.dryRun ?? false;
  const batchSize = opts.batchSize ?? 500;
  const result: RecomputeResult = { dryRun, checked: 0, changed: [], failed: [] };
  let after: string | null = null;
  for (;;) {
    const last: string | null = await db.transaction().execute(async (trx) => {
      let q = trx
        .selectFrom('registry')
        .select([
          'id',
          'all_day',
          'start_local',
          'end_local',
          'start_date',
          'end_date',
          'timezone',
          'rrule',
          'start_at',
          'end_at',
          'recurrence_end_at',
        ])
        .where('calendar_id', 'is not', null)
        .orderBy('id')
        .limit(batchSize)
        .forNoKeyUpdate();
      if (after !== null) q = q.where('id', '>', after);
      const rows = await q.execute();
      for (const row of rows) {
        result.checked += 1;
        let next: { start_at: Date; end_at: Date; recurrence_end_at: Date | null };
        try {
          next = derivedColumns(seriesOf(row));
        } catch (err) {
          result.failed.push({
            id: row.id,
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        const before: Instants = {
          startAt: iso(row.start_at)!,
          endAt: iso(row.end_at)!,
          recurrenceEndAt: iso(row.recurrence_end_at),
        };
        const now: Instants = {
          startAt: iso(next.start_at)!,
          endAt: iso(next.end_at)!,
          recurrenceEndAt: iso(next.recurrence_end_at),
        };
        if (
          before.startAt === now.startAt &&
          before.endAt === now.endAt &&
          before.recurrenceEndAt === now.recurrenceEndAt
        )
          continue;
        result.changed.push({ id: row.id, before, after: now });
        if (!dryRun) {
          await trx
            .updateTable('registry')
            .set({
              start_at: next.start_at,
              end_at: next.end_at,
              recurrence_end_at: next.recurrence_end_at,
            })
            .where('id', '=', row.id)
            .execute();
        }
      }
      return rows.length < batchSize ? null : rows[rows.length - 1]!.id;
    });
    if (last === null) break;
    after = last;
  }
  return result;
}

/** The report printed by the command: one line per changed or failed row, then the totals. */
export function formatReport(r: RecomputeResult): string {
  const lines = r.changed.map((c) => {
    const parts = (['startAt', 'endAt', 'recurrenceEndAt'] as const)
      .filter((k) => c.before[k] !== c.after[k])
      .map((k) => `${k} ${c.before[k] ?? 'null'} -> ${c.after[k] ?? 'null'}`);
    return `${r.dryRun ? 'would update' : 'updated'} ${c.id}: ${parts.join(', ')}`;
  });
  for (const f of r.failed) lines.push(`failed ${f.id}: ${f.error}`);
  lines.push(
    `${r.dryRun ? 'dry run: ' : ''}checked ${r.checked}, ${r.dryRun ? 'would update' : 'updated'} ${r.changed.length}, failed ${r.failed.length}`,
  );
  return lines.join('\n');
}

/** The command's arguments (`[--dry-run]`, a `--` separator ignored), or the usage error. */
export function parseArgs(argv: readonly string[]): { dryRun: boolean } | { error: string } {
  const args = argv.filter((a) => a !== '--');
  const unknown = args.filter((a) => a !== '--dry-run');
  if (unknown.length > 0)
    return {
      error: `Unknown argument(s): ${unknown.join(' ')}. Usage: recompute-events [--dry-run]`,
    };
  return { dryRun: args.includes('--dry-run') };
}

/** Exit status: 0 every row computed, 1 some rows could not be computed. */
export const exitCodeOf = (r: RecomputeResult): number => (r.failed.length > 0 ? 1 : 0);
