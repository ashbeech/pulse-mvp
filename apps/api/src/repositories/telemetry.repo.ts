// Concept: idempotent writes. The primary key on machine and sequence drops repeats,
// and RETURNING tells the service which rows were new.
import type { TelemetrySample } from '@pulse/contracts';
import { telemetrySamples, type Transaction } from '@pulse/database';

export async function insertNewSamples(
  tx: Transaction,
  organisationId: string,
  samples: TelemetrySample[],
): Promise<Set<string>> {
  const rows = await tx
    .insert(telemetrySamples)
    .values(samples.map((sample) => ({ ...sample, organisationId, measuredAt: new Date(sample.measuredAt) })))
    .onConflictDoNothing()
    .returning({ machineId: telemetrySamples.machineId, sequence: telemetrySamples.sequence });
  return new Set(rows.map(sampleKey));
}

export const sampleKey = (sample: { machineId: string; sequence: number }) => `${sample.machineId}:${sample.sequence}`;
