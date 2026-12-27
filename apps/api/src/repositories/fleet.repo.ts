// Concept: read the read model. The fleet page needs one row per machine, so this query never touches history.
// Every query starts with the organisation id.
import { and, eq, sql } from 'drizzle-orm';
import type { HistoryPoint, MachineState } from '@pulse/contracts';
import { machineLatest, machines, type Database } from '@pulse/database';

export async function listMachineStates(db: Database, organisationId: string, machineId?: string): Promise<MachineState[]> {
  const rows = await db
    .select({ machine: machines, latest: machineLatest })
    .from(machines)
    .leftJoin(machineLatest, eq(machineLatest.machineId, machines.id))
    .where(and(eq(machines.organisationId, organisationId), machineId ? eq(machines.id, machineId) : undefined))
    .orderBy(machines.hostname);
  return rows.map(({ machine: { organisationId: _tenant, ...machine }, latest }) => ({
    machine,
    status: latest?.status ?? 'offline',
    latest: latest && {
      machineId: latest.machineId,
      sequence: latest.sequence,
      measuredAt: latest.measuredAt.toISOString(),
      cpuPercent: latest.cpuPercent,
      memoryPercent: latest.memoryPercent,
      diskPercent: latest.diskPercent,
      networkLatencyMs: latest.networkLatencyMs,
      packetLossPercent: latest.packetLossPercent,
      uptimeSeconds: latest.uptimeSeconds,
    },
  }));
}

export type HistoryQuery = {
  organisationId: string;
  machineId?: string;
  rangeSeconds: number;
  bucketSeconds: number;
  source: 'samples' | 'rollups';
};

/** Groups samples into time buckets. Keeps the maximum as well, because an average hides a short spike. */
export async function readHistory(db: Database, query: HistoryQuery): Promise<HistoryPoint[]> {
  const { rows } = await db.execute<Omit<HistoryPoint, 'at'> & { at: Date | string }>(
    query.source === 'samples' ? fromSamples(query) : fromRollups(query),
  );
  return rows.map((row) => ({ ...row, at: new Date(row.at).toISOString() }));
}

const fromSamples = (query: HistoryQuery) => sql`
    select
      date_bin(make_interval(secs => ${query.bucketSeconds}), measured_at, 'epoch'::timestamptz) as at,
      round(avg(cpu_percent)::numeric, 1)::float8 as "cpuAvg",
      round(max(cpu_percent)::numeric, 1)::float8 as "cpuMax",
      round(avg(memory_percent)::numeric, 1)::float8 as "memoryAvg",
      round(max(memory_percent)::numeric, 1)::float8 as "memoryMax",
      round(avg(network_latency_ms)::numeric, 1)::float8 as "latencyAvg",
      count(*)::int as samples
    from telemetry_samples
    where organisation_id = ${query.organisationId}
      ${query.machineId ? sql`and machine_id = ${query.machineId}` : sql``}
      and measured_at > now() - make_interval(secs => ${query.rangeSeconds})
    group by 1
    order by 1`;

/** Averages are weighted by sample count, because an average of averages is wrong when the counts differ. */
const fromRollups = (query: HistoryQuery) => sql`
    select
      date_bin(make_interval(secs => ${query.bucketSeconds}), bucket_at, 'epoch'::timestamptz) as at,
      round((sum(cpu_avg * samples) / sum(samples))::numeric, 1)::float8 as "cpuAvg",
      round(max(cpu_max)::numeric, 1)::float8 as "cpuMax",
      round((sum(memory_avg * samples) / sum(samples))::numeric, 1)::float8 as "memoryAvg",
      round(max(memory_max)::numeric, 1)::float8 as "memoryMax",
      round((sum(latency_avg * samples) / sum(samples))::numeric, 1)::float8 as "latencyAvg",
      sum(samples)::int as samples
    from telemetry_rollups
    where organisation_id = ${query.organisationId}
      ${query.machineId ? sql`and machine_id = ${query.machineId}` : sql``}
      and bucket_at > now() - make_interval(secs => ${query.rangeSeconds})
    group by 1
    order by 1`;
