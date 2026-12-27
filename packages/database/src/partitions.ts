// Concept: time partitioning. Each partition holds 15 minutes of history. New ones are created ahead of time and
// expired ones are dropped whole, so deleting a million rows costs the same as deleting one.
import { sql } from 'drizzle-orm';
import { TUNING } from '@pulse/platform';
import type { Database } from './client.ts';

const STEP_MS = TUNING.partitions.minutes * 60_000;
const NAME = /^telemetry_samples_p(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})$/;
/** Postgres code for "the default partition already holds rows that belong in this one". */
const DEFAULT_HAS_ROWS = '23514';

type Executor = Pick<Database, 'execute'>;

export function partitionName(start: Date): string {
  return `telemetry_samples_p${start.toISOString().slice(0, 16).replaceAll('-', '').replace('T', '_').replace(':', '')}`;
}

export function partitionStart(name: string): Date | null {
  const [, year, month, day, hour, minute] = NAME.exec(name) ?? [];
  return year ? new Date(`${year}-${month}-${day}T${hour}:${minute}:00.000Z`) : null;
}

/** Creates every missing partition that overlaps the range. Returns how many it created. */
export async function ensurePartitions(db: Database, from: Date, to: Date): Promise<number> {
  const existing = new Set(await listPartitions(db));
  let created = 0;
  for (let at = Math.floor(from.getTime() / STEP_MS) * STEP_MS; at < to.getTime(); at += STEP_MS) {
    const start = new Date(at);
    const name = partitionName(start);
    if (existing.has(name)) continue;
    // Names and bounds come from a Date, never from input, so building this text is safe.
    const statement = `create table if not exists ${name} partition of telemetry_samples
      for values from ('${start.toISOString()}') to ('${new Date(at + STEP_MS).toISOString()}')`;
    try {
      await db.transaction(async (tx) => {
        // Creating a partition briefly locks the table. Giving up is better than making ingest wait.
        await tx.execute(sql`set local lock_timeout = '2s'`);
        await tx.execute(sql.raw(statement));
      });
      created += 1;
    } catch (error) {
      // Samples arrived before the partition existed. They are safe in the default partition, and expire there.
      if ((error as { cause?: { code?: string } }).cause?.code !== DEFAULT_HAS_ROWS) throw error;
    }
  }
  return created;
}

/** Drops partitions that ended before the cutoff. Returns their names. */
export async function dropExpiredPartitions(db: Database, cutoff: Date): Promise<string[]> {
  const expired = (await listPartitions(db)).filter((name) => {
    const start = partitionStart(name);
    return start !== null && start.getTime() + STEP_MS <= cutoff.getTime();
  });
  for (const name of expired) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '2s'`);
      await tx.execute(sql.raw(`drop table if exists ${name}`));
    });
  }
  return expired;
}

export async function listPartitions(db: Executor): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(sql`
    select child.relname as name from pg_inherits
    join pg_class child on child.oid = pg_inherits.inhrelid
    where pg_inherits.inhparent = 'telemetry_samples'::regclass
    order by 1`);
  return rows.map((row) => row.name).filter((name) => NAME.test(name));
}
