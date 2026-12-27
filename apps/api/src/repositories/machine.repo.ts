// Concept: a guarded upsert. Current state moves forward only, so a late sample can never replace a newer one.
// Every function takes the organisation id first, so a query without a tenant is hard to write.
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { TelemetrySample } from '@pulse/contracts';
import { machineLatest, machines, type Transaction } from '@pulse/database';

export async function countOwnedMachines(tx: Transaction, organisationId: string, machineIds: string[]): Promise<number> {
  return tx.$count(machines, and(eq(machines.organisationId, organisationId), inArray(machines.id, machineIds)));
}

/** Expects at most one sample per machine: Postgres rejects an upsert that touches the same row twice. */
export async function updateLatestIfNewer(
  tx: Transaction,
  organisationId: string,
  samples: TelemetrySample[],
): Promise<Set<string>> {
  const rows = await tx
    .insert(machineLatest)
    .values(samples.map((sample) => ({ ...sample, organisationId, measuredAt: new Date(sample.measuredAt) })))
    .onConflictDoUpdate({
      target: machineLatest.machineId,
      set: {
        status: 'online',
        sequence: sql`excluded.sequence`,
        measuredAt: sql`excluded.measured_at`,
        receivedAt: sql`excluded.received_at`,
        cpuPercent: sql`excluded.cpu_percent`,
        memoryPercent: sql`excluded.memory_percent`,
        diskPercent: sql`excluded.disk_percent`,
        networkLatencyMs: sql`excluded.network_latency_ms`,
        packetLossPercent: sql`excluded.packet_loss_percent`,
        uptimeSeconds: sql`excluded.uptime_seconds`,
      },
      setWhere: lt(machineLatest.sequence, sql`excluded.sequence`),
    })
    .returning({ machineId: machineLatest.machineId });
  return new Set(rows.map((row) => row.machineId));
}
