// Concept: data lifecycle. 1,000 machines produce 28.8 million rows a day, so raw samples are deleted
// after two hours. Small batches keep each transaction short and never block ingest.
import { sql } from 'drizzle-orm';
import type { Database } from '@pulse/database';
import { TUNING } from '@pulse/platform';

export async function sweepRetention(db: Database, keepMs: number = TUNING.retention.rawMs, batch = 10_000): Promise<number> {
  let deleted = 0;
  for (;;) {
    const result = await db.execute(sql`
      delete from telemetry_samples where ctid = any(array(
        select ctid from telemetry_samples
        where received_at < now() - make_interval(secs => ${keepMs / 1_000})
        limit ${batch}
      ))`);
    deleted += result.rowCount ?? 0;
    if ((result.rowCount ?? 0) < batch) return deleted;
  }
}
