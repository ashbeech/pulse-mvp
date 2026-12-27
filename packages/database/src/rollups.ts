// Concept: downsampling. Raw samples become one row per machine and minute, keeping the minimum and maximum as well
// as the average, so a short spike is still visible a day later.
import { sql } from 'drizzle-orm';
import { TUNING } from '@pulse/platform';
import type { Database } from './client.ts';

/**
 * Starts from the newest rollup, so after an outage it fills the whole gap. The last few minutes are calculated
 * again each time, which picks up late readings and makes a repeated run harmless.
 */
export async function rollUpSamples(db: Pick<Database, 'execute'>): Promise<number> {
  const result = await db.execute(sql`
    with bounds as (
      select
        greatest(
          date_trunc('minute', now()) - make_interval(secs => ${TUNING.retention.rawMs / 1_000}),
          coalesce((select max(bucket_at) from telemetry_rollups), '-infinity') - make_interval(mins => ${TUNING.rollup.recalculateMinutes}::integer)
        ) as low,
        date_trunc('minute', now()) as high
    )
    insert into telemetry_rollups
      (machine_id, organisation_id, bucket_at, samples, cpu_min, cpu_avg, cpu_max, memory_min, memory_avg, memory_max, latency_avg, latency_max)
    select
      machine_id, organisation_id, date_trunc('minute', measured_at), count(*),
      min(cpu_percent), avg(cpu_percent), max(cpu_percent),
      min(memory_percent), avg(memory_percent), max(memory_percent),
      avg(network_latency_ms), max(network_latency_ms)
    from telemetry_samples
    where measured_at >= (select low from bounds) and measured_at < (select high from bounds)
    group by 1, 2, 3
    on conflict (machine_id, bucket_at) do update set
      samples = excluded.samples,
      cpu_min = excluded.cpu_min, cpu_avg = excluded.cpu_avg, cpu_max = excluded.cpu_max,
      memory_min = excluded.memory_min, memory_avg = excluded.memory_avg, memory_max = excluded.memory_max,
      latency_avg = excluded.latency_avg, latency_max = excluded.latency_max
    -- Raw samples expire first. A minute that has lost some of them must not replace the full one.
    where excluded.samples >= telemetry_rollups.samples`);
  return result.rowCount ?? 0;
}
