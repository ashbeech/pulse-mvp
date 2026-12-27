// Concept: data lifecycle. 1,000 machines produce 28.8 million rows a day. Raw history is dropped a partition at a time
// after two hours, and one-minute rollups are kept for a day.
import { sql } from 'drizzle-orm';
import { dropExpiredPartitions, ensurePartitions, type Database } from '@pulse/database';
import { TUNING } from '@pulse/platform';

export type RetentionResult = { created: number; dropped: string[]; deleted: number };

export async function sweepRetention(db: Database, now = Date.now()): Promise<RetentionResult> {
  const created = await ensurePartitions(db, new Date(now), new Date(now + TUNING.partitions.aheadMs));
  const dropped = await dropExpiredPartitions(db, new Date(now - TUNING.retention.rawMs));
  const deleted =
    // The default partition holds samples with an unusual time. It cannot be dropped, so its rows are deleted.
    (await deleteInBatches(db, 'telemetry_samples_default', 'received_at', TUNING.retention.rawMs)) +
    (await deleteInBatches(db, 'telemetry_rollups', 'bucket_at', TUNING.retention.rollupMs));
  return { created, dropped, deleted };
}

/** Small batches keep each transaction short, so ingest never waits for a clean-up. */
export async function deleteInBatches(
  db: Database,
  table: 'telemetry_samples_default' | 'telemetry_rollups',
  column: 'received_at' | 'bucket_at',
  keepMs: number,
  batch = 10_000,
): Promise<number> {
  let deleted = 0;
  for (;;) {
    const result = await db.execute(sql`
      delete from ${sql.identifier(table)} where ctid = any(array(
        select ctid from ${sql.identifier(table)}
        where ${sql.identifier(column)} < now() - make_interval(secs => ${keepMs / 1_000})
        limit ${batch}
      ))`);
    deleted += result.rowCount ?? 0;
    if ((result.rowCount ?? 0) < batch) return deleted;
  }
}
